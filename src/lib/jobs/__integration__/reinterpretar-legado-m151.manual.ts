// M15.1 — reinterpretação de respostas LEGADAS já registradas (PRD M15.1
// RF02 §4.4, plano §5.4/§6, resposta ao item A4 da auditoria Codex).
//
// `recuperar-respostas-ignoradas.manual.ts` só captura mensagens AINDA NÃO
// registradas (internetMessageId fora de `conhecidas`) — uma linha que já
// existe em hotel_replies (classificada "Mensagem automática" pelo sistema
// antigo, mas com classe real "relevante" pelo classificador do M15.1) é
// pulada por ele silenciosamente, nunca reinterpretada. As duas linhas
// aprovadas na migration 20261210120500 (b26de27b, d671c9b6) precisam deste
// caminho dedicado: UPDATE na linha existente (nunca um novo INSERT — é a
// mesma mensagem já recebida), com o mesmo pipeline de interpretação e
// reencadeamento cronológico (chronology.ts) usado pela leitura em produção,
// e o mesmo orçamento de 30 chamadas de IA da recuperação (arquivo de
// progresso compartilhado por --lote).
//
// Uso:
//   npx tsx -r ./scratch-server-only-noop.js \
//     src/lib/jobs/__integration__/reinterpretar-legado-m151.manual.ts \
//     --lista <arquivo.json com ids de hotel_replies> --lote <nome>
//
// Idempotente: uma linha já reinterpretada por este script (existe
// audit_log com action='correcao_interpretacao_resposta_legada' e
// entity_id=essa linha) é pulada e relatada, nunca reprocessada.
// Nunca notifica, nunca envia e-mail, nunca move o cursor da leitura.

import { loadEnvFile } from "node:process";
import fs from "node:fs";
import path from "node:path";

try {
  loadEnvFile(path.join(process.cwd(), ".env"));
} catch {
  // noop
}

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { interpretarResposta } from "@/features/hotel-replies/interpret";
import { criarRepositorioLeitura, dominiosInternosConfigurados } from "@/features/hotel-replies/mailbox-data";
import { criarOrcamentoIA } from "@/features/hotel-replies/mailbox-reader";
import { reencadearEstados, type ConflitoCronologico } from "@/features/hotel-replies/chronology";
import { simNaoParaBooleano } from "@/features/hotel-replies/mapping";
import { arquivoProgressoDoLote, arquivoResultadoDoLote, salvarArquivoAtomico } from "./recuperar-respostas-ignoradas.manual";

const ACAO_AUDITORIA = "correcao_interpretacao_resposta_legada";

function argumento(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function obrigatorio(nome: string): string {
  const v = argumento(nome);
  if (!v) {
    console.error(`Parâmetro --${nome} obrigatório.`);
    process.exit(2);
  }
  return v;
}

const LIMITE_TOTAL_IA = 30;

async function executar() {
  const arquivoLista = obrigatorio("lista");
  const lote = obrigatorio("lote");
  const ids = new Set<string>(JSON.parse(fs.readFileSync(arquivoLista, "utf8")) as string[]);
  if (ids.size === 0) throw new Error("Lista aprovada vazia.");

  // Mesmo contador por LOTE do script de recuperação (orçamento de 30
  // chamadas da recuperação histórica é um único total, não um por script) —
  // mesma função de resolução de caminho, independente do diretório de
  // `--lista` em cada execução (ver arquivoProgressoDoLote).
  const arquivoProgresso = arquivoProgressoDoLote(lote);
  const progresso: { chamadasIA: number; execucoes: { em: string; metricas: unknown }[] } = fs.existsSync(arquivoProgresso)
    ? JSON.parse(fs.readFileSync(arquivoProgresso, "utf8"))
    : { chamadasIA: 0, execucoes: [] };
  const salvarProgresso = () => salvarArquivoAtomico(arquivoProgresso, JSON.stringify(progresso, null, 2));

  const ator = (process.env.CRON_SYSTEM_USER_ID ?? "").trim();
  if (!ator) throw new Error("CRON_SYSTEM_USER_ID não configurado.");
  const supabase = createServiceRoleClient();
  const rpc = supabase.schema("reconfirmacao");

  // Mesma lease da leitura/recuperação: evita reinterpretar uma linha que a
  // leitura em produção ou o script de recuperação estejam tocando na mesma
  // reserva ao mesmo tempo (reencadeamento lido e escrito fora de transação
  // única, porque não há uma RPC para UPDATE — por isso o lease é a única
  // garantia de exclusividade aqui).
  const { data: lease, error: erroLease } = await rpc.rpc("tomar_lease_leitura", { p_origem: "recuperacao", p_duracao_segundos: 300 });
  if (erroLease) throw erroLease;
  const concedido = lease as { situacao: string; token?: string };
  if (concedido.situacao !== "concedido" || !concedido.token) throw new Error(`Lease não concedido (${concedido.situacao}). Rode fora da janela dos jobs.`);

  const resultados: { id: string; situacao: string; conflitos?: ConflitoCronologico[]; motivo?: string }[] = [];

  try {
    const repositorio = criarRepositorioLeitura(supabase);
    for (const id of ids) {
      const { data: jaFeita } = await supabase
        .schema("reconfirmacao")
        .from("audit_log")
        .select("id")
        .eq("action", ACAO_AUDITORIA)
        .eq("entity_id", id)
        .maybeSingle();
      if (jaFeita) {
        resultados.push({ id, situacao: "ja_reinterpretada" });
        continue;
      }

      const { data: linha, error: erroLinha } = await supabase
        .schema("reconfirmacao")
        .from("hotel_replies")
        .select("id, email_send_id, internet_message_id, recebido_em, corpo_texto, remetente_email, remetente_nome, assunto, metodo_interpretacao, pendencias, gerada_automaticamente")
        .eq("id", id)
        .single();
      if (erroLinha) throw erroLinha;
      // Guarda de segurança: só reinterpreta o estado validado no diagnóstico
      // (09/12/2026), nunca uma linha qualquer passada por engano na lista.
      if (linha.metodo_interpretacao !== "ia" || !linha.pendencias?.startsWith("Mensagem automática")) {
        resultados.push({ id, situacao: "fora_do_estado_validado", motivo: `metodo=${linha.metodo_interpretacao} pendencias=${linha.pendencias}` });
        continue;
      }

      const { data: envio, error: erroEnvio } = await supabase.schema("reconfirmacao").from("email_sends").select("reservation_id").eq("id", linha.email_send_id).single();
      if (erroEnvio) throw erroEnvio;

      const contexto = await repositorio.carregarContexto(envio.reservation_id);
      if (!contexto) throw new Error(`Reserva ${envio.reservation_id} sem contexto (hotel_replies.id=${id}).`);
      // Exclui a própria linha: ela já está em contexto.respostas, mas é a
      // mensagem que está sendo reposicionada, não uma posterior/anterior.
      const respostasSemEla = contexto.respostas.filter((r) => r.id !== id);

      const restanteIA = Math.max(0, LIMITE_TOTAL_IA - progresso.chamadasIA);
      const orcamentoIA = criarOrcamentoIA(restanteIA, () => {
        progresso.chamadasIA += 1;
        salvarProgresso();
      });
      void dominiosInternosConfigurados; // mantido para simetria com os outros scripts; classificação usa só assunto/remetente/corpo aqui.

      let resultado;
      try {
        resultado = await interpretarResposta(
          {
            assunto: linha.assunto,
            remetente: linha.remetente_email,
            cabecalhoAutoSubmitted: null,
            cabecalhoPrecedence: null,
            corpoHtmlOuPreview: linha.corpo_texto ?? "",
          },
          contexto.dadosParaIA,
          null,
          {
            permitirIA: orcamentoIA.restantes > 0,
            aoChamarIA: () => {
              orcamentoIA.restantes -= 1;
              orcamentoIA.aoConsumir?.();
            },
          }
        );
      } catch (erro) {
        resultados.push({ id, situacao: "orcamento_ia_esgotado", motivo: erro instanceof Error ? erro.message : String(erro) });
        continue;
      }

      let confirmacoesAcomodacoes = resultado.estadoAcomodacoes;
      let reservaConfirmada = simNaoParaBooleano(resultado.analise.reserva_confirmada);
      let regime = simNaoParaBooleano(resultado.analise.regime_alimentar_confirmado);
      let pendencias = resultado.analise.pendencia;
      let conflitos: ConflitoCronologico[] = [];
      const reencadeamento: { id: string; confirmacoes_acomodacoes: unknown; reserva_confirmada: boolean | null; regime_alimentar_confirmado: boolean | null; pendencias: string | null }[] = [];
      if (resultado.contribuicao) {
        const r = reencadearEstados({ respostas: respostasSemEla, acomodacoes: contexto.acomodacoes, recebidoEm: linha.recebido_em, contribuicao: resultado.contribuicao });
        conflitos = r.conflitos;
        confirmacoesAcomodacoes = r.estadoNovo.estado;
        reservaConfirmada = simNaoParaBooleano(r.estadoNovo.reservaConfirmada);
        regime = simNaoParaBooleano(r.estadoNovo.regimeAlimentarConfirmado);
        pendencias = r.estadoNovo.pendencia;
        reencadeamento.push(...r.atualizacoes);
      }

      const { data: anterior, error: erroAnterior } = await supabase.schema("reconfirmacao").from("hotel_replies").select("*").eq("id", id).single();
      if (erroAnterior) throw erroAnterior;

      const analise = resultado.analise;
      const { error: erroUpdate } = await supabase
        .schema("reconfirmacao")
        .from("hotel_replies")
        .update({
          reserva_confirmada: reservaConfirmada,
          regime_alimentar_confirmado: regime,
          numeros_confirmacao:
            analise.confirmacoes_multiplas.length > 0
              ? analise.confirmacoes_multiplas
              : analise.numero_confirmacao_hotel
                ? [{ hospede: "NAO_INFORMADO", numero_confirmacao: analise.numero_confirmacao_hotel }]
                : [],
          status_pagamento: analise.status_pagamento,
          divergencias: analise.divergencias.length > 0 ? analise.divergencias.join("; ") : null,
          pendencias,
          resumo: analise.resumo_resposta,
          confianca: String(analise.confianca),
          openai_tokens_input: analise._consumo.inputTokens || null,
          openai_tokens_output: analise._consumo.outputTokens || null,
          openai_custo_usd: analise._consumo.custoUsd || null,
          confirmacoes_acomodacoes: confirmacoesAcomodacoes,
          acomodacoes_da_mensagem: resultado.contribuicao,
          criterio_correspondencia: null,
          gerada_automaticamente: resultado.classificacao.geradaAutomaticamente,
          processado_em: new Date().toISOString(),
        })
        .eq("id", id);
      if (erroUpdate) throw erroUpdate;

      await supabase.schema("reconfirmacao").from("audit_log").insert({
        actor_id: ator,
        action: ACAO_AUDITORIA,
        entity_type: "hotel_reply",
        entity_id: id,
        metadata: { lote, anterior, migration: "20261210120500" },
      });

      for (const a of reencadeamento) {
        const { data: antigaPost } = await supabase.schema("reconfirmacao").from("hotel_replies").select("*").eq("id", a.id).single();
        await supabase
          .schema("reconfirmacao")
          .from("hotel_replies")
          .update({
            confirmacoes_acomodacoes: a.confirmacoes_acomodacoes,
            reserva_confirmada: a.reserva_confirmada,
            regime_alimentar_confirmado: a.regime_alimentar_confirmado,
            pendencias: a.pendencias,
          })
          .eq("id", a.id);
        await supabase.schema("reconfirmacao").from("audit_log").insert({
          actor_id: ator,
          action: "reencadeamento_cronologico",
          entity_type: "hotel_reply",
          entity_id: a.id,
          metadata: { motivo_resposta_id: id, anterior: antigaPost },
        });
      }

      resultados.push({ id, situacao: "reinterpretada", conflitos: conflitos.length > 0 ? conflitos : undefined });
    }
  } finally {
    await rpc.rpc("liberar_lease_leitura", { p_token: concedido.token });
  }

  const relatorio = { em: new Date().toISOString(), lote, resultados, chamadasIATotal: progresso.chamadasIA };
  const arquivoResultado = arquivoResultadoDoLote("reinterpretacao-legado", lote);
  salvarArquivoAtomico(arquivoResultado, JSON.stringify(relatorio, null, 2));
  console.log(JSON.stringify({ ...relatorio, arquivoResultado }, null, 2));
}

if (process.argv[1]?.endsWith("reinterpretar-legado-m151.manual.ts")) {
  executar().catch((erro) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
}
