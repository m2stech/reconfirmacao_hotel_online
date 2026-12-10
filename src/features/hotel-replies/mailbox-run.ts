import "server-only";

// M15.1 — execução de PRODUÇÃO da leitura centralizada (rotas
// /api/jobs/ler-respostas e /api/audit/verificar-respostas). Só este
// módulo move o cursor; simulação e recuperação usam `processarMensagens`
// diretamente, com destino em memória ou silencioso e SEM cursor (teste
// "isolamento do modo produção" em `mailbox-reader.test.ts` garante que só
// as duas rotas o importam).
//
// Codex A5 (revisão final): LEITURA_BLOQUEADA só é lida por ESTE código —
// nunca presuma que o binário antigo (pré-M15.1, promovido de volta por um
// rollback do Vercel) a respeita, porque ele nunca ouviu falar dela. O
// bloqueio que REALMENTE independe de versão de código é o trigger
// `hotel_replies_exigir_gravacao_pela_leitura`/`respostas_ambiguas_exigir_
// gravacao_pela_leitura` (migration 20261210120100): todo INSERT direto
// (inclusive service_role, inclusive do leitor antigo, que nunca liga a GUC
// `reconfirmacao.gravacao_leitura`) é recusado pelo PRÓPRIO BANCO, qualquer
// que seja o código em execução. A flag abaixo é só uma conveniência para
// pausar o código NOVO sem precisar de outro deploy; o procedimento
// operacional completo (docs/CHANGELOG.md, entrada "A5") não depende dela
// para o código antigo — depende do trigger (escrita) e da pausa externa do
// agendador/cron (desperdício de chamadas ao Graph, não corrupção de dados).
//
// Sequência (plano §4):
// 1. LEITURA_BLOQUEADA → não lê (rollback/manutenção: 503 na rota);
// 2. lease com token (90 s, renovado); ocupado → "em andamento" (409);
// 3. incremental: [cursor − 60 min, agora), ordem crescente, sem teto de
//    páginas; prazo de 45 s; corte de implantação;
// 4. cursor avança até a última mensagem do prefixo contínuo de decididas;
// 5. reconciliação (não move o cursor): curta (72 h) a cada 6 h, longa
//    (7 dias) diária, mesma idempotência, lease e orçamento;
// 6. reprocessamento das falhas reabertas pelo administrador (GET por id,
//    fora do cursor, mesmo lease/idempotência/orçamento);
// 7. outbox (e-mail das notificações);
// 8. estagnação: 5 execuções sem avanço com mensagem retida → notificação única;
// 9. métricas em leitura_execucoes; lease liberado.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import type { MensagemGraph } from "@/lib/graph/correspondencia";
import { caixaAutorizada } from "@/lib/graph/client";
import { buscarMensagemPorId, listarMensagensDesde } from "@/lib/graph/read-mail";
import { enviarNotificacoesPendentes, type ResumoOutbox } from "@/features/notifications/outbox";
import { interpretarResposta } from "./interpret";
import { criarDestinoRpc, criarRepositorioLeitura, dominiosInternosConfigurados } from "./mailbox-data";
import {
  LeasePerdido,
  criarOrcamentoIA,
  listarEProcessarIntercalado,
  metricasVazias,
  processarMensagens,
  type FalhaParaReprocessar,
  type FonteMensagens,
  type Interpretador,
  type MetricasLeitura,
} from "./mailbox-reader";

type TypedClient = SupabaseClient<Database>;

export const SOBREPOSICAO_MS = 60 * 60 * 1000;
export const ORCAMENTO_TEMPO_MS = 45_000;
export const LIMITE_CHAMADAS_IA = 20;
const RECONCILIACAO_CURTA = { janelaMs: 72 * 3600 * 1000, intervaloMs: 6 * 3600 * 1000 };
const RECONCILIACAO_LONGA = { janelaMs: 7 * 24 * 3600 * 1000, intervaloMs: 24 * 3600 * 1000 };
const EXECUCOES_PARA_ESTAGNACAO = 5;
const DURACAO_LEASE_S = 90;
const LIMITE_REPROCESSAMENTO = 10;

export type ResultadoLeituraProducao =
  | { situacao: "bloqueada" }
  | { situacao: "ocupada" }
  | { situacao: "nao_inicializada" }
  | { situacao: "lease_perdido"; metricas: MetricasLeitura }
  | {
      situacao: "concluida";
      metricas: MetricasLeitura;
      reconciliacao: { tipo: "curta" | "longa"; metricas: MetricasLeitura; concluida: boolean } | null;
      reprocessamento: ResumoReprocessamento | null;
      outbox: ResumoOutbox | null;
      cursorAvancou: boolean;
    };

export type ResumoReprocessamento = { solicitadas: number; resolvidas: number; inexistentes: number; retidas: number };

type LeaseConcedido = {
  situacao: "concedido";
  token: string;
  cursor_recebido_em: string;
  cursor_chave: string;
  inicio_processamento_automatico: string;
  ultima_reconciliacao_curta_em: string | null;
  ultima_reconciliacao_longa_em: string | null;
  reconciliacao_curta_pendente_desde: string | null;
  reconciliacao_longa_pendente_desde: string | null;
};

export function leituraBloqueada(): boolean {
  return (process.env.LEITURA_BLOQUEADA ?? "").trim().toLowerCase() === "true";
}

const FONTE_GRAPH: FonteMensagens = {
  listar: ({ desde, ate, prazo, aoPagina }) => listarMensagensDesde({ desde, ate, prazo, aoPagina }),
  buscarPorId: (id) => buscarMensagemPorId(id),
};

const INTERPRETADOR_REAL: Interpretador = (mensagem, reserva, estadoAnterior, opcoes) =>
  interpretarResposta(mensagem, reserva, estadoAnterior, opcoes);

function somar(a: MetricasLeitura, b: MetricasLeitura): MetricasLeitura {
  const r = metricasVazias();
  for (const chave of Object.keys(r) as (keyof MetricasLeitura)[]) {
    if (chave === "listagemCompleta") r.listagemCompleta = a.listagemCompleta && b.listagemCompleta;
    else (r[chave] as number) = (a[chave] as number) + (b[chave] as number);
  }
  return r;
}

export async function executarLeituraProducao(
  supabase: TypedClient,
  params: { origem: "cron" | "manual"; fonte?: FonteMensagens; interpretar?: Interpretador; agora?: () => number }
): Promise<ResultadoLeituraProducao> {
  if (leituraBloqueada()) return { situacao: "bloqueada" };
  const agora = params.agora ?? Date.now;
  const inicio = agora();
  const prazo = inicio + ORCAMENTO_TEMPO_MS;
  const fonte = params.fonte ?? FONTE_GRAPH;
  const interpretar = params.interpretar ?? INTERPRETADOR_REAL;
  const ator = (process.env.CRON_SYSTEM_USER_ID ?? "").trim();
  if (!ator) throw new Error("CRON_SYSTEM_USER_ID não configurado (ator da auditoria da leitura).");
  const rpc = supabase.schema("reconfirmacao");

  const { data: leaseBruto, error: erroLease } = await rpc.rpc("tomar_lease_leitura", { p_origem: params.origem, p_duracao_segundos: DURACAO_LEASE_S });
  if (erroLease) throw erroLease;
  const lease = leaseBruto as { situacao: "concedido" | "ocupado" | "nao_inicializado" } & Partial<Omit<LeaseConcedido, "situacao">>;
  if (lease.situacao === "ocupado") return { situacao: "ocupada" };
  if (lease.situacao !== "concedido") return { situacao: "nao_inicializada" };
  const concedido = lease as unknown as LeaseConcedido;
  const token = concedido.token;

  const repositorio = criarRepositorioLeitura(supabase);
  const destino = criarDestinoRpc(supabase, token, ator, DURACAO_LEASE_S);
  const corte = new Date(concedido.inicio_processamento_automatico);
  const cursorInicial = new Date(concedido.cursor_recebido_em);
  const equipeEmail = process.env.NOTIFICACAO_EQUIPE_EMAIL ?? null;
  const caixa = caixaAutorizada();
  let metricasTotais = metricasVazias();
  let modoRegistro: "incremental" | "reconciliacao_curta" | "reconciliacao_longa" = "incremental";

  try {
    const [indice, conhecidas] = await Promise.all([repositorio.carregarIndice(), repositorio.carregarIdsConhecidos()]);
    const deps = { repositorio, destino, interpretar };
    // Orçamento de IA COMPARTILHADO por toda a execução (incremental +
    // reconciliação + reprocessamento) — nenhuma etapa reinicia a contagem.
    const orcamentoIA = criarOrcamentoIA(LIMITE_CHAMADAS_IA);
    const opcoesBase = { caixa, corte, orcamentoIA, equipeEmail, agora, dominiosInternos: dominiosInternosConfigurados() };

    // ---------------- incremental ----------------
    // Codex C1: lista e processa INTERCALADO, página por página (ver
    // `listarEProcessarIntercalado`) — uma janela grande/lenta que
    // consumisse todo o `prazo` só listando não deixava nenhuma mensagem ser
    // processada (cursor retido indefinidamente, relendo a mesma janela do
    // zero a cada execução).
    const desde = new Date(cursorInicial.getTime() - SOBREPOSICAO_MS);
    const incremental = await listarEProcessarIntercalado(fonte, { desde, prazo }, conhecidas, indice, deps, opcoesBase);
    metricasTotais = incremental.metricas;

    let cursorAvancou = false;
    if (incremental.ultimaDecidida) {
      cursorAvancou = await destino.avancarCursor(incremental.ultimaDecidida.recebidoEm, incremental.ultimaDecidida.chave);
    }

    // ---------------- reconciliação ----------------
    let reconciliacao: Extract<ResultadoLeituraProducao, { situacao: "concluida" }>["reconciliacao"] = null;
    const vencida = (ultima: string | null, intervaloMs: number) => !ultima || agora() - Date.parse(ultima) >= intervaloMs;
    const tipo = vencida(concedido.ultima_reconciliacao_longa_em, RECONCILIACAO_LONGA.intervaloMs)
      ? "longa"
      : vencida(concedido.ultima_reconciliacao_curta_em, RECONCILIACAO_CURTA.intervaloMs)
        ? "curta"
        : null;
    const sobraTempo = prazo - agora() > 15_000;
    if (tipo && sobraTempo && !incremental.interrompida) {
      modoRegistro = tipo === "longa" ? "reconciliacao_longa" : "reconciliacao_curta";
      const janela = tipo === "longa" ? RECONCILIACAO_LONGA.janelaMs : RECONCILIACAO_CURTA.janelaMs;
      // Codex (achado médio): se uma tentativa anterior desta janela ficou
      // pendente (interrompida/com retidas), reusa a MESMA âncora inferior
      // em vez de recalcular `agora() - janela` — senão, numa reconciliação
      // que nunca conclui, o limite inferior avança a cada tentativa e uma
      // mensagem perto da ponta antiga da janela sai dela sem nunca ter
      // sido decidida (perda silenciosa).
      const pendenteDesde = tipo === "longa" ? concedido.reconciliacao_longa_pendente_desde : concedido.reconciliacao_curta_pendente_desde;
      const limiteInferior = pendenteDesde ? new Date(pendenteDesde) : new Date(agora() - janela);
      const r = await listarEProcessarIntercalado(fonte, { desde: limiteInferior, ate: desde, prazo }, conhecidas, indice, deps, opcoesBase);
      // Concluída = listou tudo e decidiu tudo (sem retidas). Senão, repete na próxima.
      const concluida = r.listagemCompleta && !r.interrompida && r.metricas.adiadas === 0 && r.metricas.falhas === r.metricas.falhasEsgotadas;
      if (concluida) {
        await rpc.rpc("registrar_reconciliacao_leitura", { p_token: token, p_tipo: tipo }).then(({ error }) => {
          if (error) throw error;
        });
        if (tipo === "longa") {
          await rpc.rpc("registrar_reconciliacao_leitura", { p_token: token, p_tipo: "curta" }).then(({ error }) => {
            if (error) throw error;
          });
        }
      } else {
        await rpc.rpc("marcar_reconciliacao_pendente", { p_token: token, p_tipo: tipo, p_desde: limiteInferior.toISOString() }).then(({ error }) => {
          if (error) throw error;
        });
      }
      reconciliacao = { tipo, metricas: r.metricas, concluida };
      metricasTotais = somar(metricasTotais, r.metricas);
    }

    // ---------------- reprocessamento de falhas reabertas ----------------
    let reprocessamento: ResumoReprocessamento | null = null;
    if (prazo - agora() > 10_000 && fonte.buscarPorId && repositorio.listarFalhasParaReprocessar) {
      reprocessamento = await reprocessarFalhasReabertas({
        buscarPorId: fonte.buscarPorId.bind(fonte),
        listarFalhas: repositorio.listarFalhasParaReprocessar.bind(repositorio),
        destino,
        processar: (mensagens) => processarMensagens(mensagens, conhecidas, indice, deps, { ...opcoesBase, prazo }),
        prazo,
        agora,
      });
    }

    // ---------------- outbox ----------------
    let outbox: ResumoOutbox | null = null;
    if (prazo - agora() > 5_000) {
      outbox = await enviarNotificacoesPendentes(supabase, token, { prazo });
    }

    // ---------------- estagnação ----------------
    const retida = incremental.metricas.adiadas > 0 || incremental.metricas.falhas > incremental.metricas.falhasEsgotadas || incremental.interrompida;
    if (!cursorAvancou && retida) {
      await verificarEstagnacao(supabase, concedido.cursor_recebido_em, equipeEmail);
    }

    await registrarExecucao(supabase, {
      modo: "incremental",
      origem: params.origem,
      iniciadaEm: new Date(inicio).toISOString(),
      cursorInicial: concedido.cursor_recebido_em,
      cursorFinal: cursorAvancou && incremental.ultimaDecidida ? incremental.ultimaDecidida.recebidoEm : concedido.cursor_recebido_em,
      metricas: {
        ...incremental.metricas,
        retida,
        duracaoMs: agora() - inicio,
        reconciliacao: reconciliacao ? { ...reconciliacao.metricas, tipo: reconciliacao.tipo, concluida: reconciliacao.concluida } : null,
        capturadasPorReconciliacao: reconciliacao?.metricas.registradas ?? 0,
        reprocessamento,
        outbox,
      },
    });

    return { situacao: "concluida", metricas: incremental.metricas, reconciliacao, reprocessamento, outbox, cursorAvancou };
  } catch (erro) {
    if (erro instanceof LeasePerdido) {
      await registrarExecucao(supabase, {
        modo: modoRegistro,
        origem: params.origem,
        iniciadaEm: new Date(inicio).toISOString(),
        cursorInicial: concedido.cursor_recebido_em,
        cursorFinal: null,
        metricas: { ...metricasTotais, leasePerdido: true, duracaoMs: agora() - inicio },
      }).catch(() => undefined);
      return { situacao: "lease_perdido", metricas: metricasTotais };
    }
    throw erro;
  } finally {
    await rpc.rpc("liberar_lease_leitura", { p_token: token }).then(
      () => undefined,
      () => undefined
    );
  }
}

/**
 * Falhas reabertas pelo administrador: busca cada mensagem pelo id imutável
 * (GET) e reprocessa com o mesmo pipeline. Não move o cursor. Gravada →
 * `registrar_resposta` já marca a falha como reprocessada; decidida sem
 * gravação (sem correspondência, ambígua…) ou inexistente no Graph → sai da
 * fila como reprocessada; erro de novo → conta tentativa (3ª esgota).
 */
export async function reprocessarFalhasReabertas(p: {
  buscarPorId: NonNullable<FonteMensagens["buscarPorId"]>;
  listarFalhas: (limite: number) => Promise<FalhaParaReprocessar[]>;
  destino: ReturnType<typeof criarDestinoRpc>;
  processar: (mensagens: MensagemGraph[]) => ReturnType<typeof processarMensagens>;
  prazo: number;
  agora: () => number;
}): Promise<ResumoReprocessamento> {
  const resumo: ResumoReprocessamento = { solicitadas: 0, resolvidas: 0, inexistentes: 0, retidas: 0 };
  const falhas = await p.listarFalhas(LIMITE_REPROCESSAMENTO);
  resumo.solicitadas = falhas.length;
  for (const falha of falhas) {
    if (p.prazo - p.agora() < 5_000) {
      resumo.retidas += 1;
      continue;
    }
    const mensagem = await p.buscarPorId(falha.graphMessageId);
    if (!mensagem) {
      await p.destino.resolverFalha(falha.internetMessageId);
      resumo.inexistentes += 1;
      continue;
    }
    const r = await p.processar([mensagem]);
    const decisao = r.decisoes[0];
    if (!decisao || decisao.tipo === "adiada" || decisao.tipo === "falha_pendente" || decisao.tipo === "falha_esgotada") {
      resumo.retidas += 1;
      continue;
    }
    if (decisao.tipo !== "registrada") await p.destino.resolverFalha(falha.internetMessageId);
    resumo.resolvidas += 1;
  }
  return resumo;
}

async function registrarExecucao(
  supabase: TypedClient,
  e: { modo: string; origem: string; iniciadaEm: string; cursorInicial: string | null; cursorFinal: string | null; metricas: Record<string, unknown> }
): Promise<void> {
  const { error } = await supabase
    .schema("reconfirmacao")
    .from("leitura_execucoes")
    .insert({
      modo: e.modo,
      origem: e.origem,
      iniciada_em: e.iniciadaEm,
      concluida_em: new Date().toISOString(),
      cursor_inicial: e.cursorInicial,
      cursor_final: e.cursorFinal,
      metricas: e.metricas as unknown as Json,
    });
  if (error) throw error;
}

/**
 * 5 execuções incrementais seguidas sem avanço do cursor, todas com mensagem
 * retida → notificação operacional ÚNICA por posição do cursor.
 */
async function verificarEstagnacao(supabase: TypedClient, cursor: string, equipeEmail: string | null): Promise<void> {
  const { data, error } = await supabase
    .schema("reconfirmacao")
    .from("leitura_execucoes")
    .select("cursor_inicial, cursor_final, metricas")
    .eq("modo", "incremental")
    .order("iniciada_em", { ascending: false })
    .limit(EXECUCOES_PARA_ESTAGNACAO - 1);
  if (error) throw error;
  const anteriores = data ?? [];
  if (anteriores.length < EXECUCOES_PARA_ESTAGNACAO - 1) return;
  const mesmaPosicao = anteriores.every(
    (e) =>
      e.cursor_inicial &&
      Date.parse(e.cursor_inicial) === Date.parse(cursor) &&
      e.cursor_final &&
      Date.parse(e.cursor_final) === Date.parse(cursor) &&
      (e.metricas as { retida?: boolean } | null)?.retida === true
  );
  if (!mesmaPosicao) return;
  await supabase.schema("reconfirmacao").rpc("inserir_notificacao_idempotente", {
    p_notificacao: {
      tipo: "falha_leitura",
      mensagem: `A leitura de respostas está retida na mesma posição há ${EXECUCOES_PARA_ESTAGNACAO} execuções (mensagens adiadas ou com falha). Verifique a tela de falhas de leitura.`,
      reservation_id: null,
      chave: `estagnacao:${cursor}`,
      email: equipeEmail
        ? {
            assunto: "[Reconfirmação] Leitura de respostas retida",
            corpo: `<p>A leitura automática de respostas não avança há ${EXECUCOES_PARA_ESTAGNACAO} execuções. Verifique a tela de falhas de leitura (administração).</p>`,
            destinatarios: [equipeEmail],
          }
        : undefined,
    } as unknown as Json,
    p_hotel_reply_id: null,
  });
}
