import "server-only";

// Processamento de lote de leitura de respostas — portado do loop principal
// de respostas.py (`main`), mas como execução curta e idempotente disparada
// por Vercel Cron Job (CLAUDE.md: nada de `while` + `sleep` vivo), não um
// processo de longa duração. Cada chamada processa um lote limitado de
// reservas pendentes e retorna um resumo — o próximo disparo do Cron
// continua de onde este parou.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { buscarMensagensDaConversa } from "@/lib/graph/read-mail";
import { notificar } from "@/features/notifications/notify";
import { listarReservasAguardandoResposta } from "./pending";
import { listarInternetMessageIdsConhecidos } from "./queries";
import { interpretarResposta } from "./interpret";
import { persistirInterpretacao } from "./persist";
import { determinarOrigem } from "./origin";
import { htmlParaTexto } from "./text";
import { candidatasNoIndice, chaveDoEnvio, descreverCandidatas, resolverCandidatas, type Candidata, type EnvioIndexado } from "./correlation";
import { descreverEstadoParaIA } from "./acomodacoes";
import { escapeHtml } from "@/lib/graph/email-template";
import { carregarIndiceDeEnvios, listarRespostasAmbiguasConhecidas, registrarRespostaAmbigua } from "./send-index";

type TypedClient = SupabaseClient<Database>;

function descreverErro(erro: unknown): string {
  if (erro instanceof Error) return erro.message;
  if (typeof erro === "object" && erro !== null) {
    try {
      return JSON.stringify(erro);
    } catch {
      return String(erro);
    }
  }
  return String(erro);
}

export type ResumoProcessamentoLote = {
  reservasVerificadas: number;
  mensagensEncontradas: number;
  respostasProcessadas: number;
  chamadasIA: number;
  circuitBreakerAcionado: boolean;
  /** M15: mensagens que casaram com mais de uma reserva — não associadas, registradas e notificadas uma vez. */
  respostasAmbiguas: number;
  /** M15: mensagens que pertencem a reserva fora deste lote — deixadas para quando ela for lida. */
  mensagensDeOutraReserva: number;
  erros: { reservationId: string; erro: string }[];
};

export type OpcoesProcessamentoLote = {
  /** Máximo de reservas pendentes verificadas nesta execução. */
  limiteReservas: number;
  /** Circuit breaker (PRD §12.5): interrompe o lote após N chamadas de IA, mesmo com reservas restantes. */
  limiteChamadasIA: number;
  /** Restringe a estas reservas — só homologação controlada (scripts manuais), nunca rotas HTTP. */
  somenteReservationIds?: readonly string[];
};

export const OPCOES_PADRAO: OpcoesProcessamentoLote = {
  limiteReservas: 25,
  limiteChamadasIA: 20,
};

type Encontrada = Awaited<ReturnType<typeof buscarMensagensDaConversa>>[number];

/**
 * Processa um lote de reservas aguardando resposta: busca mensagens novas no
 * Graph, correlaciona cada mensagem com TODAS as reservas (M15), interpreta
 * (automática/regex/IA) e persiste em `hotel_replies`. Nunca lança por erro
 * de uma reserva/mensagem individual — cada falha é isolada e reportada no
 * resumo, para não travar o lote inteiro por um problema pontual.
 *
 * Fase 1: busca no Graph pelas conversas de cada reserva do lote (busca
 * inalterada). Fase 2: cada mensagem é resolvida contra o índice de envios
 * de todas as reservas (`correlation.ts`): associada a exatamente uma
 * reserva, ou ambígua (registrada + notificada uma única vez, sem IA).
 */
export async function processarLoteDeRespostas(
  supabase: TypedClient,
  opcoes: OpcoesProcessamentoLote = OPCOES_PADRAO
): Promise<ResumoProcessamentoLote> {
  const resumo: ResumoProcessamentoLote = {
    reservasVerificadas: 0,
    mensagensEncontradas: 0,
    respostasProcessadas: 0,
    chamadasIA: 0,
    circuitBreakerAcionado: false,
    respostasAmbiguas: 0,
    mensagensDeOutraReserva: 0,
    erros: [],
  };

  const pendentes = await listarReservasAguardandoResposta(supabase, opcoes.limiteReservas, {
    somenteReservationIds: opcoes.somenteReservationIds,
  });
  if (pendentes.length === 0) return resumo;

  const internetIdsConhecidos = await listarInternetMessageIdsConhecidos(supabase);
  for (const id of await listarRespostasAmbiguasConhecidas(supabase)) internetIdsConhecidos.add(id);

  // Índice de envios de todas as reservas + os envios do próprio lote
  // (garantia de presença mesmo se o índice falhar parcialmente).
  const indice: EnvioIndexado[] = await carregarIndiceDeEnvios(supabase);
  const pendentesPorId = new Map(pendentes.map((p) => [p.reservationId, p]));

  // ---------------- Fase 1: busca no Graph (por reserva do lote) ----------------
  const mensagensPorId = new Map<string, { mensagem: Encontrada; candidatas: Candidata[]; avaliados: Set<string>; encontradaPor: string }>();
  for (const pendente of pendentes) {
    resumo.reservasVerificadas += 1;
    try {
      for (const envio of pendente.envios) {
        const encontradas = await buscarMensagensDaConversa(envio, internetIdsConhecidos);
        const emailSendId = envio.origem === "hotel" ? pendente.emailSendId : null;
        const chave = chaveDoEnvio({ origem: envio.origem, emailSendId, brokerSendId: envio.brokerSendId ?? null });
        for (const mensagem of encontradas) {
          const id = mensagem.internetMessageId ?? mensagem.id;
          const candidata: Candidata = {
            reservationId: pendente.reservationId,
            localizador: envio.localizador,
            emailSendId,
            brokerSendId: envio.brokerSendId ?? null,
            origem: envio.origem,
            criterio: mensagem.criterioCorrespondencia,
            dataCheckin: pendente.dadosParaIA.dataCheckin || null,
            dataCheckout: pendente.dadosParaIA.dataCheckout || null,
          };
          const existente = mensagensPorId.get(id);
          if (existente) {
            existente.candidatas.push(candidata);
            existente.avaliados.add(chave);
          } else {
            mensagensPorId.set(id, { mensagem, candidatas: [candidata], avaliados: new Set([chave]), encontradaPor: pendente.reservationId });
          }
        }
      }
    } catch (erro) {
      resumo.erros.push({ reservationId: pendente.reservationId, erro: descreverErro(erro) });
    }
  }

  const mensagens = [...mensagensPorId.values()].sort((a, b) =>
    (a.mensagem.receivedDateTime ?? "").localeCompare(b.mensagem.receivedDateTime ?? "")
  );
  resumo.mensagensEncontradas = mensagens.length;

  // ---------------- Fase 2: correlação global e interpretação ----------------
  for (const { mensagem, candidatas, avaliados, encontradaPor } of mensagens) {
    let reservationIdErro = encontradaPor;
    try {
      const todas = [...candidatas, ...candidatasNoIndice(mensagem, indice, avaliados)];
      const resolucao = resolverCandidatas(todas);

      if (resolucao.tipo === "ambigua") {
        if (!mensagem.internetMessageId) continue;
        const registrada = await registrarRespostaAmbigua(supabase, {
          internetMessageId: mensagem.internetMessageId,
          graphMessageId: mensagem.id,
          graphConversationId: mensagem.conversationId,
          remetenteEmail: mensagem.remetente || null,
          assunto: mensagem.subject,
          recebidoEm: mensagem.receivedDateTime,
          candidatas: resolucao.candidatas,
        });
        internetIdsConhecidos.add(mensagem.internetMessageId);
        resumo.respostasAmbiguas += 1;
        if (registrada) {
          const descricao = descreverCandidatas(resolucao.candidatas).join(", ");
          const pendenteNotificado = pendentesPorId.get(encontradaPor);
          await notificar(supabase, {
            reservationId: encontradaPor,
            tipo: "revisao_humana",
            mensagem: `Resposta recebida não associada automaticamente: corresponde a mais de uma reserva (${descricao}). Remetente ${mensagem.remetente || "desconhecido"}, assunto "${mensagem.subject ?? ""}", recebida em ${mensagem.receivedDateTime ?? "data desconhecida"}.`,
            assuntoEmail: `[Reconfirmação] Resposta ambígua — ${descricao}`,
            // Assunto/remetente vêm de fora (e-mail recebido): sempre escapados no HTML.
            corpoEmail: `<p>Uma resposta recebida corresponde a mais de uma reserva e <strong>não foi associada automaticamente</strong> a nenhuma delas: ${escapeHtml(descricao)}.</p><p>Remetente: ${escapeHtml(mensagem.remetente || "desconhecido")}<br>Assunto: ${escapeHtml(mensagem.subject ?? "")}<br>Recebida em: ${escapeHtml(mensagem.receivedDateTime ?? "data desconhecida")}</p><p>Verifique a mensagem na caixa de reconfirmação e registre o retorno na reserva correta.</p>`,
            createdByEnvioOriginal: pendenteNotificado?.createdByEnvioOriginal ?? null,
          });
        }
        continue;
      }

      if (resolucao.tipo === "nenhuma") continue;

      const pendente = pendentesPorId.get(resolucao.reservationId);
      if (!pendente) {
        // Vínculo com reserva fora do lote: nunca associar a outra.
        resumo.mensagensDeOutraReserva += 1;
        continue;
      }
      reservationIdErro = pendente.reservationId;

      // Circuit breaker só antes da interpretação: registrar uma resposta
      // ambígua não consome IA e não pode ficar bloqueado pelo limite. As
      // mensagens não interpretadas ficam para a próxima execução.
      if (resumo.chamadasIA >= opcoes.limiteChamadasIA) {
        resumo.circuitBreakerAcionado = true;
        continue;
      }

      const resultado = await interpretarResposta(
        {
          assunto: mensagem.subject,
          remetente: mensagem.remetente,
          cabecalhoAutoSubmitted: mensagem.cabecalhoAutoSubmitted,
          cabecalhoPrecedence: mensagem.cabecalhoPrecedence,
          corpoHtmlOuPreview: mensagem.bodyContent ?? htmlParaTexto(mensagem.bodyPreview),
        },
        pendente.dadosParaIA,
        pendente.estadoAcomodacoes
      );

      if (resultado.analise._metodoInterpretacao === "OPENAI") {
        resumo.chamadasIA += 1;
      }

      if (!mensagem.internetMessageId) continue;

      const { origem, brokerSendId } = determinarOrigem(resolucao.correspondencias, mensagem.remetente, pendente.contatosParaOrigem);

      await persistirInterpretacao(
        supabase,
        pendente.emailSendId,
        {
          internetMessageId: mensagem.internetMessageId,
          recebidoEm: mensagem.receivedDateTime ?? new Date().toISOString(),
          remetenteEmail: mensagem.remetente || null,
          remetenteNome: mensagem.remetenteNome,
          assunto: mensagem.subject,
          origem,
          brokerSendId,
        },
        resultado
      );
      internetIdsConhecidos.add(mensagem.internetMessageId);
      resumo.respostasProcessadas += 1;

      // Próxima mensagem da mesma reserva parte do estado acumulado atualizado.
      if (resultado.estadoAcomodacoes) {
        pendente.estadoAcomodacoes = resultado.estadoAcomodacoes;
        pendente.dadosParaIA = { ...pendente.dadosParaIA, confirmacoesRegistradas: descreverEstadoParaIA(resultado.estadoAcomodacoes) };
      }

      if (resultado.statusInterpretacao === "REVISAR") {
        await notificar(supabase, {
          reservationId: pendente.reservationId,
          tipo: "revisao_humana",
          mensagem: `Reserva ${pendente.envios[0].localizador}: resposta do hotel precisa de revisão humana.`,
          assuntoEmail: `[Reconfirmação] Revisão humana pendente — ${pendente.envios[0].localizador}`,
          corpoEmail: `<p>Uma resposta do hotel para a reserva <strong>${escapeHtml(pendente.envios[0].localizador)}</strong> foi interpretada, mas precisa de revisão humana antes de ser considerada confirmada.</p>`,
          createdByEnvioOriginal: pendente.createdByEnvioOriginal,
        });
      }
    } catch (erro) {
      resumo.erros.push({ reservationId: reservationIdErro, erro: descreverErro(erro) });
    }
  }

  return resumo;
}
