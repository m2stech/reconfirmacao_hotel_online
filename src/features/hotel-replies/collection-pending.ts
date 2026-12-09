import "server-only";

// Reservas elegíveis para cobrança automática (Milestone 11): aguardando
// resposta do hotel, com menos de 3 tentativas de cobrança já enviadas, e
// há pelo menos 24h desde o último contato (envio inicial ou última
// cobrança) — mesmo padrão de `pending.ts` (Milestone 10).
//
// M14:
// - RF01: reservas com envio bem-sucedido ao broker nunca são elegíveis
//   (`cobranca-suspensa.ts`) — excluídas já na query, para não ocuparem a
//   janela de leitura do Supabase.
// - RF02: reserva cujo destinatário do último envio está `obsoleto` no
//   cadastro do hotel não recebe cobrança; vai para uma lista separada
//   (`bloqueadasPorContatoObsoleto`), processada à parte só para notificar
//   o consultor uma vez, sem consumir vaga do lote.
// - Seleção paginada e ordenada (contato mais antigo primeiro), até
//   completar `limite` reservas efetivamente elegíveis — reservas
//   bloqueadas/fora da janela de 24h não causam starvation das elegíveis.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { listarReservasComEnvioBrokerBemSucedido } from "@/features/brokers/cobranca-suspensa";
import { classificarDestinatario, type EmailDeHotel } from "@/features/hotels/contact-eligibility";

type TypedClient = SupabaseClient<Database>;

export const MAX_TENTATIVAS_COBRANCA = 3;
export const INTERVALO_COBRANCA_HORAS = 24;

/** Tamanho de cada página lida de `audit_status`. */
export const TAMANHO_PAGINA_COBRANCA = 100;
/** Teto de segurança de páginas por disparo (mesmo espírito do teto de `read-mail.ts`). */
export const MAX_PAGINAS_COBRANCA = 10;
/** Acima disso, a exclusão de suspensas é feita só em memória (evita URL gigante no PostgREST). */
const MAX_IDS_EXCLUSAO_NA_QUERY = 300;

export type ReservaElegivelParaCobranca = {
  reservationId: string;
  hotelId: string | null;
  emailSendId: string;
  destinatario: string;
  assuntoOriginal: string;
  paisHotel: string | null;
  graphMessageId: string | null;
  internetMessageId: string | null;
  localizador: string;
  /** M15: check-in/check-out (yyyy-mm-dd), para diferenciar reservas com o mesmo localizador. */
  dataCheckin?: string | null;
  dataCheckout?: string | null;
  tentativas: number;
  createdByEnvioOriginal: string | null;
};

export type SelecaoParaCobranca = {
  elegiveis: ReservaElegivelParaCobranca[];
  bloqueadasPorContatoObsoleto: ReservaElegivelParaCobranca[];
  suspensasPorBroker: number;
};

export type OpcoesSelecaoCobranca = {
  /**
   * Restringe a seleção a estas reservas — uso exclusivo de homologação
   * controlada (scripts manuais), nunca exposto pelas rotas HTTP.
   */
  somenteReservationIds?: readonly string[];
};

type LinhaAudit = {
  reservation_id: string | null;
  last_email_send_id: string | null;
  cobranca_tentativas: number | null;
  cobranca_ultima_em: string | null;
  last_email_send_at: string | null;
};

export async function listarReservasParaCobranca(
  supabase: TypedClient,
  limite: number,
  opcoes: OpcoesSelecaoCobranca = {}
): Promise<SelecaoParaCobranca> {
  const resultado: SelecaoParaCobranca = { elegiveis: [], bloqueadasPorContatoObsoleto: [], suspensasPorBroker: 0 };
  if (opcoes.somenteReservationIds && opcoes.somenteReservationIds.length === 0) return resultado;

  const limiteTempo = new Date(Date.now() - INTERVALO_COBRANCA_HORAS * 60 * 60 * 1000).toISOString();
  const suspensas = await listarReservasComEnvioBrokerBemSucedido(supabase);
  const idsSuspensos = [...suspensas.keys()];
  resultado.suspensasPorBroker = await contarSuspensasAguardandoResposta(supabase, idsSuspensos, opcoes);

  const vistas = new Set<string>();

  for (let pagina = 0; pagina < MAX_PAGINAS_COBRANCA; pagina += 1) {
    const inicio = pagina * TAMANHO_PAGINA_COBRANCA;

    // Inclui deliberadamente `cobranca_tentativas === MAX`: é a reserva que
    // acabou de bater o limite e ainda precisa ser notificada (sla_esgotado)
    // uma única vez por `collection.ts`. Só exclui `> MAX` — o sentinela que
    // `collection.ts` grava depois de notificar (bug real do Milestone 11:
    // o filtro `< MAX` matava a reserva antes da lógica de esgotamento).
    let query = supabase
      .schema("reconfirmacao")
      .from("audit_status")
      .select("reservation_id, last_email_send_id, cobranca_tentativas, cobranca_ultima_em, last_email_send_at")
      .eq("status", "AGUARDANDO_RESPOSTA")
      .not("last_email_send_id", "is", null)
      .lte("cobranca_tentativas", MAX_TENTATIVAS_COBRANCA);

    if (idsSuspensos.length > 0 && idsSuspensos.length <= MAX_IDS_EXCLUSAO_NA_QUERY) {
      query = query.not("reservation_id", "in", `(${idsSuspensos.join(",")})`);
    }
    if (opcoes.somenteReservationIds) {
      query = query.in("reservation_id", [...opcoes.somenteReservationIds]);
    }

    const { data: linhas, error: erroAudit } = await query
      .order("last_email_send_at", { ascending: true })
      .order("reservation_id", { ascending: true })
      .range(inicio, inicio + TAMANHO_PAGINA_COBRANCA - 1);
    if (erroAudit) throw erroAudit;
    if (!linhas || linhas.length === 0) break;

    const candidatas = (linhas as LinhaAudit[]).filter((p) => {
      if (!p.reservation_id || !p.last_email_send_id) return false;
      if (vistas.has(p.reservation_id)) return false;
      vistas.add(p.reservation_id);
      if (suspensas.has(p.reservation_id)) return false; // defensivo (exclusão em memória quando a lista é grande)
      const referencia = p.cobranca_ultima_em ?? p.last_email_send_at;
      return referencia !== null && referencia <= limiteTempo;
    });

    if (candidatas.length > 0) {
      const hidratadas = await hidratarCandidatas(supabase, candidatas);
      for (const { reserva, emailsDoHotel } of hidratadas) {
        // Só bloqueia quando ainda haveria cobrança a enviar: com
        // `tentativas >= MAX` a reserva vai ao ramo de esgotamento
        // (`sla_esgotado` + sentinela), que não envia e-mail ao hotel —
        // bloqueá-la aqui a deixaria presa na seleção para sempre.
        if (
          reserva.tentativas < MAX_TENTATIVAS_COBRANCA &&
          classificarDestinatario(emailsDoHotel, reserva.destinatario) === "obsoleto"
        ) {
          resultado.bloqueadasPorContatoObsoleto.push(reserva);
          continue;
        }
        if (resultado.elegiveis.length < limite) resultado.elegiveis.push(reserva);
      }
    }

    if (resultado.elegiveis.length >= limite) break;
    if (linhas.length < TAMANHO_PAGINA_COBRANCA) break;
  }

  return resultado;
}

async function contarSuspensasAguardandoResposta(
  supabase: TypedClient,
  idsSuspensos: readonly string[],
  opcoes: OpcoesSelecaoCobranca
): Promise<number> {
  const ids = opcoes.somenteReservationIds
    ? idsSuspensos.filter((id) => opcoes.somenteReservationIds?.includes(id))
    : idsSuspensos;
  if (ids.length === 0) return 0;
  const { count, error } = await supabase
    .schema("reconfirmacao")
    .from("audit_status")
    .select("reservation_id", { count: "exact", head: true })
    .eq("status", "AGUARDANDO_RESPOSTA")
    .in("reservation_id", ids.slice(0, MAX_IDS_EXCLUSAO_NA_QUERY));
  if (error) throw error;
  return count ?? 0;
}

async function hidratarCandidatas(
  supabase: TypedClient,
  candidatas: LinhaAudit[]
): Promise<{ reserva: ReservaElegivelParaCobranca; emailsDoHotel: EmailDeHotel[] }[]> {
  const emailSendIds = candidatas.map((p) => p.last_email_send_id as string);
  const reservationIds = candidatas.map((p) => p.reservation_id as string);

  const { data: envios, error: erroEnvios } = await supabase
    .schema("reconfirmacao")
    .from("email_sends")
    .select("id, reservation_id, destinatario, assunto, graph_message_id, internet_message_id, created_by")
    .in("id", emailSendIds);
  if (erroEnvios) throw erroEnvios;

  const { data: reservas, error: erroReservas } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .select("id, localizador, data_checkin, data_checkout, hotel_id, hotels(pais)")
    .in("id", reservationIds);
  if (erroReservas) throw erroReservas;

  const hotelIds = [...new Set((reservas ?? []).map((r) => r.hotel_id).filter((id): id is string => id !== null))];
  const emailsPorHotel = new Map<string, EmailDeHotel[]>();
  if (hotelIds.length > 0) {
    const { data: emails, error: erroEmails } = await supabase
      .schema("reconfirmacao")
      .from("hotel_emails")
      .select("hotel_id, email, confiabilidade")
      .in("hotel_id", hotelIds);
    if (erroEmails) throw erroEmails;
    for (const e of emails ?? []) {
      const lista = emailsPorHotel.get(e.hotel_id) ?? [];
      lista.push({ email: e.email, confiabilidade: e.confiabilidade });
      emailsPorHotel.set(e.hotel_id, lista);
    }
  }

  const enviosPorId = new Map((envios ?? []).map((e) => [e.id, e]));
  const reservasPorId = new Map((reservas ?? []).map((r) => [r.id, r]));

  const resultado: { reserva: ReservaElegivelParaCobranca; emailsDoHotel: EmailDeHotel[] }[] = [];
  // Itera na ordem da view (contato mais antigo primeiro), não na ordem
  // arbitrária devolvida pelo `in(...)`.
  for (const candidata of candidatas) {
    const envio = enviosPorId.get(candidata.last_email_send_id as string);
    const reserva = reservasPorId.get(candidata.reservation_id as string);
    if (!envio || !reserva) continue;

    resultado.push({
      reserva: {
        reservationId: reserva.id,
        hotelId: reserva.hotel_id,
        emailSendId: envio.id,
        destinatario: envio.destinatario,
        assuntoOriginal: envio.assunto,
        paisHotel: reserva.hotels?.pais ?? null,
        graphMessageId: envio.graph_message_id,
        internetMessageId: envio.internet_message_id,
        localizador: reserva.localizador,
        dataCheckin: reserva.data_checkin ?? null,
        dataCheckout: reserva.data_checkout ?? null,
        tentativas: candidata.cobranca_tentativas ?? 0,
        createdByEnvioOriginal: envio.created_by,
      },
      emailsDoHotel: reserva.hotel_id ? emailsPorHotel.get(reserva.hotel_id) ?? [] : [],
    });
  }
  return resultado;
}
