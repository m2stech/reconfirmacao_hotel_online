import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  montarAssunto,
  montarCorpoHtml,
  envolverComAssinatura,
  idiomaPorPais,
  type AcomodacaoEmail,
} from "@/lib/graph/email-template";
import { enviarEmail } from "@/lib/graph/send-mail";
import { notificar } from "@/features/notifications/notify";
import { verificarDestinatarioElegivel, MENSAGEM_CONTATO_OBSOLETO } from "@/features/hotels/contact-eligibility";
import { registrarEnvio } from "./queries";

type TypedClient = SupabaseClient<Database>;
type EmailSendKind = Database["reconfirmacao"]["Enums"]["email_send_kind"];

export type ReservaParaEnvio = {
  id: string;
  localizador: string;
  localizadorExterno: string | null;
  dataCheckin: string | null;
  dataCheckout: string | null;
  tipoHabitacao: string | null;
  regimeAlimentar: string | null;
  fornecedor: string | null;
  hospedes: { nome: string }[];
  hotelNome: string;
  hotelPais: string | null;
  /** Hotel da reserva — usado para verificar a classificação do destinatário (M14 RF02). */
  hotelId: string | null;
  destinatario: string;
  /** M15: acomodações da reserva (corpo por acomodação quando houver mais de uma ou Habs > 1). */
  acomodacoes?: AcomodacaoEmail[];
};

export type ResultadoEnvioReserva =
  | { reservationId: string; sucesso: true; emailSendId: string }
  | {
      reservationId: string;
      sucesso: false;
      erro: string;
      emailSendId: string | null;
      /** `contato_obsoleto`: recusado antes do Graph — nada enviado nem registrado (M14 RF02). */
      motivo?: "contato_obsoleto";
    };

async function executarEnvioEregistrar(
  supabase: TypedClient,
  params: {
    reservationId: string;
    localizador: string;
    hotelId: string | null;
    tipo: EmailSendKind;
    destinatario: string;
    assunto: string;
    corpoHtml: string;
    idioma: string;
  },
  userId: string
): Promise<ResultadoEnvioReserva> {
  // M14 RF02 — chokepoint de todo envio novo ao hotel (import, envio em
  // massa, e-mail manual, corrigir/reenviar, reenvio): classificação lida
  // no momento do envio, não na seleção. Destinatário obsoleto é recusado
  // sem chamar o Graph, sem gravar `email_sends` (a reserva não vira
  // ERRO_NO_ENVIO por isso) e sem notificar `erro_envio`.
  let classificacao: Awaited<ReturnType<typeof verificarDestinatarioElegivel>>;
  try {
    classificacao = await verificarDestinatarioElegivel(supabase, params.hotelId, params.destinatario);
  } catch {
    // Falha transitória de banco: não envia (classificação desconhecida) e
    // não lança — um lote (import/envio em massa) não pode abortar inteiro.
    return {
      reservationId: params.reservationId,
      sucesso: false,
      erro: "Não foi possível verificar o contato do hotel antes do envio. Tente novamente.",
      emailSendId: null,
    };
  }
  if (classificacao === "obsoleto") {
    return {
      reservationId: params.reservationId,
      sucesso: false,
      erro: MENSAGEM_CONTATO_OBSOLETO,
      emailSendId: null,
      motivo: "contato_obsoleto",
    };
  }

  const resultadoEnvio = await enviarEmail({
    destinatario: params.destinatario,
    assunto: params.assunto,
    corpoHtmlComAssinatura: params.corpoHtml,
  });

  // Codex A2 (revisão final): identificadores do Graph e demais evidência
  // de envio/correlação (`graph_message_id`, `graph_conversation_id`,
  // `internet_message_id`, `sent_at_graph`) nunca são gravados pelo client
  // do consultor — `email_sends` passa a aceitar essas colunas só de
  // `service_role` (grants por coluna, ver migration), mesmo padrão já
  // aplicado a `broker_sends`. O consultor continua disparando o envio
  // normalmente pela rota; é o BACKEND, com a sessão já validada acima, que
  // grava a evidência — nunca um REST/PostgREST direto como esse mesmo
  // consultor poderia fazer antes.
  const supabaseServiceRole = createServiceRoleClient();
  const registro = await registrarEnvio(supabaseServiceRole, {
    reservation_id: params.reservationId,
    tipo: params.tipo,
    status: resultadoEnvio.sucesso ? "enviado" : "erro",
    destinatario: params.destinatario,
    assunto: params.assunto,
    corpo_html: params.corpoHtml,
    idioma: params.idioma,
    erro_detalhe: resultadoEnvio.sucesso ? null : resultadoEnvio.erro,
    graph_message_id: resultadoEnvio.sucesso ? resultadoEnvio.graphMessageId : null,
    graph_conversation_id: resultadoEnvio.sucesso ? resultadoEnvio.conversationId : null,
    internet_message_id: resultadoEnvio.sucesso ? resultadoEnvio.internetMessageId : null,
    sent_at_graph: resultadoEnvio.sucesso ? resultadoEnvio.sentDateTime : null,
    created_by: userId,
  });

  await supabaseServiceRole.schema("reconfirmacao").from("audit_log").insert({
    actor_id: userId,
    action: resultadoEnvio.sucesso ? "email_send_succeeded" : "email_send_failed",
    entity_type: "email_send",
    entity_id: registro.id,
    metadata: {
      localizador: params.localizador,
      destinatario: params.destinatario,
      tipo: params.tipo,
      erro: resultadoEnvio.sucesso ? null : resultadoEnvio.erro,
    },
  });

  if (!resultadoEnvio.sucesso) {
    await notificar(supabase, {
      reservationId: params.reservationId,
      tipo: "erro_envio",
      mensagem: `Reserva ${params.localizador}: falha ao enviar e-mail (${params.tipo}).`,
      assuntoEmail: `[Reconfirmação] Falha no envio de e-mail — ${params.localizador}`,
      corpoEmail: `<p>O envio de e-mail (${params.tipo}) da reserva <strong>${params.localizador}</strong> falhou: ${resultadoEnvio.erro}</p>`,
      createdByEnvioOriginal: userId,
    });
    return { reservationId: params.reservationId, sucesso: false, erro: resultadoEnvio.erro, emailSendId: registro.id };
  }
  return { reservationId: params.reservationId, sucesso: true, emailSendId: registro.id };
}

/**
 * Envia o e-mail de reconfirmação inicial de uma reserva já consolidada
 * (1 e-mail por localizador+hotel — PRD §4.1.2) e registra o resultado em
 * `email_sends`, sempre (sucesso ou erro) — nunca falha silenciosamente.
 */
export async function enviarReconfirmacaoInicial(
  supabase: TypedClient,
  reserva: ReservaParaEnvio,
  userId: string
): Promise<ResultadoEnvioReserva> {
  const idioma = idiomaPorPais(reserva.hotelPais);
  const dadosTemplate = {
    hotelNome: reserva.hotelNome,
    localizador: reserva.localizador,
    localizadorExterno: reserva.localizadorExterno,
    dataCheckin: reserva.dataCheckin,
    dataCheckout: reserva.dataCheckout,
    hospedes: reserva.hospedes,
    tipoHabitacao: reserva.tipoHabitacao,
    regimeAlimentar: reserva.regimeAlimentar,
    fornecedor: reserva.fornecedor,
    pais: reserva.hotelPais,
    acomodacoes: reserva.acomodacoes,
  };

  const assunto = montarAssunto(dadosTemplate);
  const corpoHtml = envolverComAssinatura(montarCorpoHtml(dadosTemplate));

  return executarEnvioEregistrar(
    supabase,
    {
      reservationId: reserva.id,
      localizador: reserva.localizador,
      hotelId: reserva.hotelId,
      tipo: "reconfirmacao_inicial",
      destinatario: reserva.destinatario,
      assunto,
      corpoHtml,
      idioma,
    },
    userId
  );
}

/**
 * Reenvia um e-mail que falhou anteriormente, com destinatário/assunto
 * opcionalmente editados antes do reenvio (PLAN Milestone 7). Nunca
 * sobrescreve o envio anterior — grava uma nova linha em `email_sends` com
 * `tipo = 'reenvio'`, mesmo padrão de `enviados.xlsx` no sistema de
 * referência (histórico nunca é sobrescrito).
 */
export async function reenviarEmail(
  supabase: TypedClient,
  params: {
    reservationId: string;
    localizador: string;
    hotelId: string | null;
    destinatario: string;
    assunto: string;
    corpoHtml: string;
    idioma: string;
  },
  userId: string
): Promise<ResultadoEnvioReserva> {
  return executarEnvioEregistrar(
    supabase,
    {
      reservationId: params.reservationId,
      localizador: params.localizador,
      hotelId: params.hotelId,
      tipo: "reenvio",
      destinatario: params.destinatario,
      assunto: params.assunto,
      corpoHtml: params.corpoHtml,
      idioma: params.idioma,
    },
    userId
  );
}
