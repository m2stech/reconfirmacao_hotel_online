import "server-only";

// Cobrança automática ao hotel (Milestone 11): até 3 lembretes com 24h de
// intervalo cada, preservando a thread original (mesmo mecanismo de
// resposta do Milestone 7 — `responderHotel`). Esgotadas as 3 tentativas
// sem resposta, dispara notificação (`sla_esgotado`) em vez de enviar de
// novo — decisão fechada com o usuário: sem escalonamento a broker ainda
// (origem do e-mail do broker não definida).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { responderHotel } from "@/lib/graph/reply";
import { idiomaPorPais, type Idioma } from "@/lib/graph/email-template";
import { registrarEnvio } from "@/features/email-sends/queries";
import { notificar } from "@/features/notifications/notify";
import { reservaTemEnvioBrokerBemSucedido } from "@/features/brokers/cobranca-suspensa";
import { verificarDestinatarioElegivel } from "@/features/hotels/contact-eligibility";
import {
  listarReservasParaCobranca,
  MAX_TENTATIVAS_COBRANCA,
  type OpcoesSelecaoCobranca,
  type ReservaElegivelParaCobranca,
} from "./collection-pending";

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

// Cobrança segue o mesmo idioma do e-mail original (derivado do país do
// hotel, idiomaPorPais) — corrigido em 2026-11-03: antes o texto e o sufixo
// do assunto eram fixos em português mesmo para hotéis que receberam a
// mensagem original em espanhol/inglês (ex. hotel na China → inglês).
const SUFIXO_COBRANCA: Record<Idioma, (numeroTentativa: number) => string> = {
  pt: (n) => `cobrança ${n}/${MAX_TENTATIVAS_COBRANCA}`,
  es: (n) => `reclamo ${n}/${MAX_TENTATIVAS_COBRANCA}`,
  en: (n) => `reminder ${n}/${MAX_TENTATIVAS_COBRANCA}`,
};

// M15: o texto cita o período da reserva — o localizador sozinho não
// identifica a reserva (pode haver mais de uma com o mesmo localizador).
const TEXTO_COBRANCA: Record<Idioma, (numeroTentativa: number, reserva: string) => string> = {
  pt: (n, reserva) =>
    `Olá, ainda não recebemos sua resposta de reconfirmação da reserva ${reserva}. Esta é a cobrança nº ${n} — pedimos a confirmação o quanto antes para seguirmos com o atendimento.`,
  es: (n, reserva) =>
    `Hola, todavía no hemos recibido su respuesta de reconfirmación de la reserva ${reserva}. Este es el reclamo nº ${n} — solicitamos la confirmación cuanto antes para continuar con la atención.`,
  en: (n, reserva) =>
    `Hello, we have not yet received your reconfirmation reply for reservation ${reserva}. This is reminder nº ${n} — please confirm as soon as possible so we can proceed.`,
};

const CONECTOR_PERIODO: Record<Idioma, [string, string]> = {
  pt: ["de", "a"],
  es: ["del", "al"],
  en: ["from", "to"],
};

function dataBr(iso: string): string {
  const [ano, mes, dia] = iso.split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : iso;
}

export function textoCobranca(
  numeroTentativa: number,
  localizador: string,
  idioma: Idioma,
  periodo?: { dataCheckin?: string | null; dataCheckout?: string | null },
): string {
  const [de, ate] = CONECTOR_PERIODO[idioma];
  const identificacao =
    periodo?.dataCheckin && periodo?.dataCheckout
      ? `${localizador} (${de} ${dataBr(periodo.dataCheckin)} ${ate} ${dataBr(periodo.dataCheckout)})`
      : localizador;
  return TEXTO_COBRANCA[idioma](numeroTentativa, identificacao);
}

// Assunto da cobrança = assunto original da reconfirmação (o mesmo enviado
// ao hotel na primeira mensagem), só com o sufixo de cobrança ao final, no
// mesmo idioma — decisão do usuário (2026-11-03): antes era um texto
// genérico próprio, sem relação visual com o e-mail original.
function assuntoCobranca(assuntoOriginal: string, numeroTentativa: number, idioma: Idioma): string {
  const semPrefixoRe = assuntoOriginal.replace(/^RE:\s*/i, "");
  return `RE: ${semPrefixoRe} - ${SUFIXO_COBRANCA[idioma](numeroTentativa)}`;
}

// Marcador estável no texto da notificação de contato obsoleto — usado para
// notificar o consultor uma única vez por reserva + destinatário (M14 RF02),
// sem criar tipo de notificação nem status novo.
const MARCADOR_CONTATO_OBSOLETO = "marcado como obsoleto";

function mensagemContatoObsoleto(reserva: ReservaElegivelParaCobranca): string {
  return `Reserva ${reserva.localizador}: cobrança automática não enviada — o e-mail do hotel ${reserva.destinatario} está ${MARCADOR_CONTATO_OBSOLETO}. Use "Corrigir e-mail e país" para informar outro contato.`;
}

/**
 * Notifica (`erro_envio`, tipo existente) as reservas cuja cobrança foi
 * bloqueada por contato obsoleto — uma única vez por reserva + destinatário:
 * o job roda todo dia e a reserva continua bloqueada até o consultor
 * regularizar o contato. Uma só consulta a `notificacoes` para o lote.
 */
async function notificarContatoObsoletoUmaVez(
  supabase: TypedClient,
  reservas: readonly ReservaElegivelParaCobranca[],
  limiteNovas: number = Number.POSITIVE_INFINITY
): Promise<number> {
  if (reservas.length === 0) return 0;

  const { data: existentes, error } = await supabase
    .schema("reconfirmacao")
    .from("notificacoes")
    .select("reservation_id, mensagem")
    .eq("tipo", "erro_envio")
    .in(
      "reservation_id",
      reservas.map((r) => r.reservationId)
    )
    .ilike("mensagem", `%${MARCADOR_CONTATO_OBSOLETO}%`);
  if (error) throw error;

  let notificadas = 0;
  for (const reserva of reservas) {
    // Comparação pelo trecho exato da mensagem (endereço entre espaços), não
    // por substring solta — `a@hotel.test` não casa com `aa@hotel.test`.
    const trecho = ` ${reserva.destinatario.toLowerCase()} `;
    const jaNotificada = (existentes ?? []).some(
      (n) => n.reservation_id === reserva.reservationId && n.mensagem.toLowerCase().includes(trecho)
    );
    if (jaNotificada) continue;
    // Teto só sobre notificações NOVAS — as já notificadas não ocupam vaga,
    // então bloqueadas além das primeiras também acabam notificadas.
    if (notificadas >= limiteNovas) break;

    await notificar(supabase, {
      reservationId: reserva.reservationId,
      tipo: "erro_envio",
      mensagem: mensagemContatoObsoleto(reserva),
      assuntoEmail: `[Reconfirmação] Cobrança não enviada: contato do hotel obsoleto — ${reserva.localizador}`,
      corpoEmail: `<p>A cobrança automática da reserva <strong>${reserva.localizador}</strong> não foi enviada: o e-mail do hotel usado no último envio está marcado como obsoleto. Use "Corrigir e-mail e país" no detalhe da reserva para informar outro contato.</p>`,
      createdByEnvioOriginal: reserva.createdByEnvioOriginal,
    });
    notificadas += 1;
  }
  return notificadas;
}

type ResultadoCobrancaReserva =
  | "cobrada"
  | "esgotada"
  | "erro"
  | "suspensa_broker"
  | "pulada_contato_obsoleto"
  | "pulada_contato_obsoleto_notificada"
  | "pulada_ja_respondida";

/**
 * Codex A6: entre a seleção (início do lote) e o envio de UMA reserva, uma
 * resposta do hotel pode ter chegado pela leitura centralizada (outra
 * execução, concorrente) — cobrança não é âncora, mas enviá-la mesmo assim
 * seria uma cobrança indevida sobre uma reserva já respondida. Revalida
 * `status = AGUARDANDO_RESPOSTA` imediatamente antes do Graph (mesmo
 * espírito da checagem de suspensão por broker, linha abaixo).
 */
async function reservaAindaAguardandoResposta(supabase: TypedClient, reservationId: string): Promise<boolean> {
  const { data, error } = await supabase.schema("reconfirmacao").from("audit_status").select("status").eq("reservation_id", reservationId).maybeSingle();
  if (error) throw error;
  return data?.status === "AGUARDANDO_RESPOSTA";
}

async function cobrarUmaReserva(supabase: TypedClient, reserva: ReservaElegivelParaCobranca): Promise<ResultadoCobrancaReserva> {
  const proximaTentativa = reserva.tentativas + 1;

  // M14 RF01: reserva enviada ao broker não é cobrada nem gera sla_esgotado.
  // Checagem antes do ramo de esgotamento — a suspensão nunca dispara a
  // notificação de SLA nem grava o sentinela.
  if (await reservaTemEnvioBrokerBemSucedido(supabase, reserva.reservationId)) {
    return "suspensa_broker";
  }

  if (proximaTentativa > MAX_TENTATIVAS_COBRANCA) {
    await notificar(supabase, {
      reservationId: reserva.reservationId,
      tipo: "sla_esgotado",
      mensagem: `Reserva ${reserva.localizador}: 3 cobranças automáticas enviadas ao hotel sem resposta.`,
      assuntoEmail: `[Reconfirmação] Hotel sem resposta após 3 cobranças — ${reserva.localizador}`,
      corpoEmail: `<p>A reserva <strong>${reserva.localizador}</strong> não teve resposta do hotel após 3 cobranças automáticas (24h entre cada). Nenhuma nova cobrança será enviada automaticamente — avalie contato manual.</p>`,
      createdByEnvioOriginal: reserva.createdByEnvioOriginal,
    });

    // Sentinela (MAX + 1): sem isso, esta mesma reserva voltaria a ser
    // "elegível" no próximo disparo do cron (ainda AGUARDANDO_RESPOSTA,
    // janela de 24h já vencida) e notificaria sla_esgotado de novo, todo
    // dia, para sempre. listarReservasParaCobranca exclui tentativas > MAX.
    const { error: erroSentinela } = await supabase
      .schema("reconfirmacao")
      .from("reservations")
      .update({ cobranca_tentativas: MAX_TENTATIVAS_COBRANCA + 1 })
      .eq("id", reserva.reservationId);
    if (erroSentinela) throw erroSentinela;

    return "esgotada";
  }

  // M14 RF02: classificação lida agora (não a da seleção) — cobre e-mail
  // marcado como obsoleto no meio do lote. Nunca troca o destinatário da
  // cobrança (decisão do responsável): só pula, sem incrementar tentativa.
  if ((await verificarDestinatarioElegivel(supabase, reserva.hotelId, reserva.destinatario)) === "obsoleto") {
    const notificadas = await notificarContatoObsoletoUmaVez(supabase, [reserva]);
    return notificadas > 0 ? "pulada_contato_obsoleto_notificada" : "pulada_contato_obsoleto";
  }

  const idioma = idiomaPorPais(reserva.paisHotel);
  const novoAssunto = assuntoCobranca(reserva.assuntoOriginal, proximaTentativa, idioma);
  const novoTexto = textoCobranca(proximaTentativa, reserva.localizador, idioma, reserva);

  // M14 RF01 §3.6 / Codex A6: últimas verificações, imediatamente antes da
  // chamada ao Graph, depois de todas as demais consultas/validações.
  // Janela residual aceita: envio ao broker ou resposta registrados entre
  // esta leitura e o envio real não são visíveis aqui.
  if (await reservaTemEnvioBrokerBemSucedido(supabase, reserva.reservationId)) {
    return "suspensa_broker";
  }
  if (!(await reservaAindaAguardandoResposta(supabase, reserva.reservationId))) {
    return "pulada_ja_respondida";
  }

  const resultado = await responderHotel({
    graphMessageIdOriginal: reserva.graphMessageId,
    internetMessageIdOriginal: reserva.internetMessageId,
    destinatario: reserva.destinatario,
    novoAssunto,
    textoUsuario: novoTexto,
  });

  const agora = new Date().toISOString();

  if (!resultado.sucesso) {
    await registrarEnvio(supabase, {
      reservation_id: reserva.reservationId,
      // M15.1: tipo próprio — cobrança nunca é âncora de status (só o job grava).
      tipo: "cobranca",
      status: "erro",
      destinatario: reserva.destinatario,
      assunto: novoAssunto,
      corpo_html: novoTexto,
      erro_detalhe: resultado.erro,
    });

    await notificar(supabase, {
      reservationId: reserva.reservationId,
      tipo: "erro_envio",
      mensagem: `Reserva ${reserva.localizador}: falha ao enviar cobrança automática nº ${proximaTentativa}.`,
      assuntoEmail: `[Reconfirmação] Falha ao enviar cobrança — ${reserva.localizador}`,
      corpoEmail: `<p>A cobrança automática nº ${proximaTentativa} da reserva <strong>${reserva.localizador}</strong> falhou: ${resultado.erro}</p>`,
      createdByEnvioOriginal: reserva.createdByEnvioOriginal,
    });
    return "erro";
  }

  await registrarEnvio(supabase, {
    reservation_id: reserva.reservationId,
    // M15.1: tipo próprio — cobrança nunca é âncora de status (só o job grava).
    tipo: "cobranca",
    status: "enviado",
    destinatario: reserva.destinatario,
    assunto: novoAssunto,
    corpo_html: resultado.corpoHtml,
    graph_message_id: resultado.graphMessageId,
    graph_conversation_id: resultado.conversationId,
    internet_message_id: resultado.internetMessageId,
  });

  const { error: erroUpdate } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .update({ cobranca_tentativas: proximaTentativa, cobranca_ultima_em: agora })
    .eq("id", reserva.reservationId);
  if (erroUpdate) throw erroUpdate;

  return "cobrada";
}

export type ResumoCobranca = {
  reservasVerificadas: number;
  cobrancasEnviadas: number;
  slaEsgotado: number;
  /** Reservas aguardando resposta com envio bem-sucedido ao broker (M14 RF01). */
  suspensasPorBroker: number;
  /** Reservas sem cobrança por destinatário obsoleto (M14 RF02). */
  puladasPorContatoObsoleto: number;
  notificacoesContatoObsoleto: number;
  /** Codex A6: resposta chegou entre a seleção e o envio — sem cobrança indevida. */
  puladasPorRespostaRecente: number;
  erros: { reservationId: string; erro: string }[];
};

export type OpcoesCobranca = { limiteReservas: number } & OpcoesSelecaoCobranca;
export const OPCOES_COBRANCA_PADRAO: OpcoesCobranca = { limiteReservas: 25 };

/**
 * Processa um lote de reservas elegíveis para cobrança automática —
 * execução curta e idempotente, disparada por Vercel Cron (CLAUDE.md: nada
 * de loop vivo). Isolamento de erro por reserva, mesmo padrão de
 * `process-batch.ts` (Milestone 10).
 */
export async function processarLoteDeCobranca(
  supabase: TypedClient,
  opcoes: OpcoesCobranca = OPCOES_COBRANCA_PADRAO
): Promise<ResumoCobranca> {
  const resumo: ResumoCobranca = {
    reservasVerificadas: 0,
    cobrancasEnviadas: 0,
    slaEsgotado: 0,
    suspensasPorBroker: 0,
    puladasPorContatoObsoleto: 0,
    notificacoesContatoObsoleto: 0,
    puladasPorRespostaRecente: 0,
    erros: [],
  };

  const selecao = await listarReservasParaCobranca(supabase, opcoes.limiteReservas, {
    somenteReservationIds: opcoes.somenteReservationIds,
  });
  resumo.suspensasPorBroker = selecao.suspensasPorBroker;

  for (const reserva of selecao.elegiveis) {
    resumo.reservasVerificadas += 1;
    try {
      const resultado = await cobrarUmaReserva(supabase, reserva);
      if (resultado === "cobrada") resumo.cobrancasEnviadas += 1;
      if (resultado === "esgotada") resumo.slaEsgotado += 1;
      if (resultado === "suspensa_broker") resumo.suspensasPorBroker += 1;
      if (resultado === "pulada_contato_obsoleto" || resultado === "pulada_contato_obsoleto_notificada") {
        resumo.puladasPorContatoObsoleto += 1;
      }
      if (resultado === "pulada_contato_obsoleto_notificada") resumo.notificacoesContatoObsoleto += 1;
      if (resultado === "pulada_ja_respondida") resumo.puladasPorRespostaRecente += 1;
    } catch (erro) {
      resumo.erros.push({ reservationId: reserva.reservationId, erro: descreverErro(erro) });
    }
  }

  // Bloqueadas por contato obsoleto já na seleção: fora do lote (não
  // consomem vaga das elegíveis), só para a notificação única.
  resumo.puladasPorContatoObsoleto += selecao.bloqueadasPorContatoObsoleto.length;
  try {
    resumo.notificacoesContatoObsoleto += await notificarContatoObsoletoUmaVez(
      supabase,
      selecao.bloqueadasPorContatoObsoleto,
      opcoes.limiteReservas
    );
  } catch (erro) {
    resumo.erros.push({ reservationId: "contato-obsoleto", erro: descreverErro(erro) });
  }

  return resumo;
}
