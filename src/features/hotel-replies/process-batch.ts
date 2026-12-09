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
import { determinarOrigem, type CorrespondenciaDeMensagem } from "./origin";
import { htmlParaTexto } from "./text";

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

/**
 * Processa um lote de reservas aguardando resposta: busca mensagens novas no
 * Graph, interpreta (automática/regex/IA) e persiste em `hotel_replies`.
 * Nunca lança por erro de uma reserva individual — cada falha é isolada e
 * reportada no resumo, para não travar o lote inteiro por um problema de
 * Graph/IA pontual numa única conversa.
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
    erros: [],
  };

  const pendentes = await listarReservasAguardandoResposta(supabase, opcoes.limiteReservas, {
    somenteReservationIds: opcoes.somenteReservationIds,
  });
  const internetIdsConhecidos = await listarInternetMessageIdsConhecidos(supabase);

  for (const pendente of pendentes) {
    if (resumo.chamadasIA >= opcoes.limiteChamadasIA) {
      resumo.circuitBreakerAcionado = true;
      break;
    }

    resumo.reservasVerificadas += 1;

    try {
      // Busca em todas as conversas candidatas da reserva (hotel + broker,
      // se houver) — a resposta definitiva pode chegar em qualquer uma
      // delas. Deduplica por internetMessageId: a mesma mensagem pode ser
      // encontrada mais de uma vez se mais de uma busca a corresponder.
      // M14 RF03: além de deduplicar, acumula por mensagem todas as
      // conversas (hotel/broker) e critérios com que ela casou — base da
      // origem da resposta (`origin.ts`), sem IA adicional.
      type Encontrada = Awaited<ReturnType<typeof buscarMensagensDaConversa>>[number];
      const mensagensPorId = new Map<string, { mensagem: Encontrada; correspondencias: CorrespondenciaDeMensagem[] }>();
      for (const envio of pendente.envios) {
        const encontradas = await buscarMensagensDaConversa(envio, internetIdsConhecidos);
        for (const mensagem of encontradas) {
          const chave = mensagem.internetMessageId ?? mensagem.id;
          const correspondencia: CorrespondenciaDeMensagem = {
            origem: envio.origem,
            criterio: mensagem.criterioCorrespondencia,
            brokerSendId: envio.brokerSendId ?? null,
          };
          const existente = mensagensPorId.get(chave);
          if (existente) existente.correspondencias.push(correspondencia);
          else mensagensPorId.set(chave, { mensagem, correspondencias: [correspondencia] });
        }
      }
      const mensagens = [...mensagensPorId.values()].sort((a, b) =>
        (a.mensagem.receivedDateTime ?? "").localeCompare(b.mensagem.receivedDateTime ?? "")
      );
      resumo.mensagensEncontradas += mensagens.length;

      for (const { mensagem, correspondencias } of mensagens) {
        if (resumo.chamadasIA >= opcoes.limiteChamadasIA) {
          resumo.circuitBreakerAcionado = true;
          break;
        }

        const resultado = await interpretarResposta(
          {
            assunto: mensagem.subject,
            remetente: mensagem.remetente,
            cabecalhoAutoSubmitted: mensagem.cabecalhoAutoSubmitted,
            cabecalhoPrecedence: mensagem.cabecalhoPrecedence,
            corpoHtmlOuPreview: mensagem.bodyContent ?? htmlParaTexto(mensagem.bodyPreview),
          },
          pendente.dadosParaIA
        );

        if (resultado.analise._metodoInterpretacao === "OPENAI") {
          resumo.chamadasIA += 1;
        }

        if (!mensagem.internetMessageId) continue;

        const { origem, brokerSendId } = determinarOrigem(correspondencias, mensagem.remetente, pendente.contatosParaOrigem);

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

        if (resultado.statusInterpretacao === "REVISAR") {
          await notificar(supabase, {
            reservationId: pendente.reservationId,
            tipo: "revisao_humana",
            mensagem: `Reserva ${pendente.envios[0].localizador}: resposta do hotel precisa de revisão humana.`,
            assuntoEmail: `[Reconfirmação] Revisão humana pendente — ${pendente.envios[0].localizador}`,
            corpoEmail: `<p>Uma resposta do hotel para a reserva <strong>${pendente.envios[0].localizador}</strong> foi interpretada, mas precisa de revisão humana antes de ser considerada confirmada.</p>`,
            createdByEnvioOriginal: pendente.createdByEnvioOriginal,
          });
        }
      }
    } catch (erro) {
      resumo.erros.push({ reservationId: pendente.reservationId, erro: descreverErro(erro) });
    }
  }

  return resumo;
}
