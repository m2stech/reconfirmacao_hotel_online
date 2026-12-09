import "server-only";
// M15 — acesso a banco da correlação de respostas: índice de envios e
// registro de respostas ambíguas. Separado de `correlation.ts` (puro).

import { lerTodasAsPaginas } from "@/lib/supabase/paginar";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import type { Candidata, EnvioIndexado } from "./correlation";

type TypedClient = SupabaseClient<Database>;

type ReservaEmbutida = { localizador: string; data_checkin: string | null; data_checkout: string | null };

function primeira<T>(valor: T | T[] | null | undefined): T | null {
  if (Array.isArray(valor)) return valor[0] ?? null;
  return valor ?? null;
}

/**
 * Todos os envios bem-sucedidos (hotel e broker) de todas as reservas, em
 * qualquer status — base da busca de candidatas de cada mensagem. Carregado
 * uma vez por execução do job (volume pequeno e linear; ponto de observação
 * registrado no CHANGELOG).
 */
export async function carregarIndiceDeEnvios(supabase: TypedClient): Promise<EnvioIndexado[]> {
  const colunas =
    "id, reservation_id, destinatario, assunto, graph_conversation_id, internet_message_id, graph_message_id, created_at, reservations(localizador, data_checkin, data_checkout)";
  // Paginado: o índice cobre todos os envios e passa de max_rows (1000) com
  // o tempo — um corte silencioso esconderia o vínculo forte de outra
  // reserva e a mensagem seria associada à reserva errada.
  const emails = await lerTodasAsPaginas((inicio, fim) =>
    supabase.schema("reconfirmacao").from("email_sends").select(colunas).eq("status", "enviado").order("id").range(inicio, fim)
  );
  const brokers = await lerTodasAsPaginas((inicio, fim) =>
    supabase.schema("reconfirmacao").from("broker_sends").select(colunas).eq("status", "enviado").order("id").range(inicio, fim)
  );

  const indice: EnvioIndexado[] = [];
  for (const e of emails) {
    const reserva = primeira(e.reservations as ReservaEmbutida | ReservaEmbutida[] | null);
    if (!reserva) continue;
    indice.push({
      reservationId: e.reservation_id,
      emailSendId: e.id,
      destinatario: e.destinatario,
      conversationId: e.graph_conversation_id,
      internetMessageId: e.internet_message_id,
      graphMessageId: e.graph_message_id,
      assunto: e.assunto,
      localizador: reserva.localizador,
      dataEnvio: e.created_at,
      origem: "hotel",
      dataCheckin: reserva.data_checkin,
      dataCheckout: reserva.data_checkout,
    });
  }
  for (const b of brokers) {
    const reserva = primeira(b.reservations as ReservaEmbutida | ReservaEmbutida[] | null);
    if (!reserva) continue;
    indice.push({
      reservationId: b.reservation_id,
      emailSendId: null,
      brokerSendId: b.id,
      destinatario: b.destinatario,
      conversationId: b.graph_conversation_id,
      internetMessageId: b.internet_message_id,
      graphMessageId: b.graph_message_id,
      assunto: b.assunto,
      localizador: reserva.localizador,
      dataEnvio: b.created_at,
      origem: "broker",
      dataCheckin: reserva.data_checkin,
      dataCheckout: reserva.data_checkout,
    });
  }
  return indice;
}

/** internet_message_id das respostas já registradas como ambíguas (não reprocessar). */
export async function listarRespostasAmbiguasConhecidas(supabase: TypedClient): Promise<Set<string>> {
  const linhas = await lerTodasAsPaginas((inicio, fim) =>
    supabase.schema("reconfirmacao").from("respostas_ambiguas").select("internet_message_id").order("internet_message_id").range(inicio, fim)
  );
  return new Set(linhas.map((linha) => linha.internet_message_id));
}

/**
 * Registra a resposta ambígua (1 linha por mensagem: `on conflict do
 * nothing`). Retorna true só quando a linha foi criada agora — base da
 * notificação única por mensagem. O corpo não é guardado.
 */
export async function registrarRespostaAmbigua(
  supabase: TypedClient,
  dados: {
    internetMessageId: string;
    graphMessageId: string | null;
    graphConversationId: string | null;
    remetenteEmail: string | null;
    assunto: string | null;
    recebidoEm: string | null;
    candidatas: Candidata[];
  }
): Promise<boolean> {
  const candidatas = dados.candidatas.map((c) => ({
    reservation_id: c.reservationId,
    localizador: c.localizador,
    email_send_id: c.emailSendId,
    broker_send_id: c.brokerSendId,
    origem: c.origem,
    criterio: c.criterio,
  }));
  const { data, error } = await supabase
    .schema("reconfirmacao")
    .from("respostas_ambiguas")
    .upsert(
      {
        internet_message_id: dados.internetMessageId,
        graph_message_id: dados.graphMessageId,
        graph_conversation_id: dados.graphConversationId,
        remetente_email: dados.remetenteEmail,
        assunto: dados.assunto,
        recebido_em: dados.recebidoEm,
        candidatas: candidatas as unknown as Json,
      },
      { onConflict: "internet_message_id", ignoreDuplicates: true }
    )
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}
