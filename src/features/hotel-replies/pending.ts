import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import type { DadosReservaParaIA } from "@/lib/openai/client";
import type { EnvioParaBuscaDeResposta } from "@/lib/graph/read-mail";
import type { ContatosParaOrigem } from "./origin";
import { carregarReservas, ehMultiacomodacao } from "@/features/reservations/load";
import { descreverEstadoParaIA, lerEstadoAcumulado, type AcomodacaoParaIA, type EstadoAcomodacao } from "./acomodacoes";

type TypedClient = SupabaseClient<Database>;

export type ReservaPendenteDeResposta = {
  emailSendId: string;
  reservationId: string;
  /**
   * Todas as conversas onde uma resposta pode chegar para esta reserva: o
   * envio ao hotel sempre está presente; o último envio ao broker (se
   * existir, via "Enviar para Broker") entra como candidato adicional — caso
   * real YDKM7W/JM1XJW (2026-11-26): a Hotelbeds reconfirmou a reserva por
   * e-mail, mas só em resposta à thread do broker, nunca na do hotel.
   */
  envios: EnvioParaBuscaDeResposta[];
  /** Contatos conhecidos do hotel e do broker — só para desempate de origem (M14 RF03). */
  contatosParaOrigem: ContatosParaOrigem;
  dadosParaIA: DadosReservaParaIA;
  createdByEnvioOriginal: string | null;
  /**
   * M15: estado acumulado MAIS RECENTE das confirmações por acomodação da
   * reserva (última resposta da reserva que o tenha, em qualquer envio
   * dela). null = reserva de 1 acomodação/1 quarto ou legada.
   */
  estadoAcomodacoes: EstadoAcomodacao[] | null;
};

/**
 * Reservas cuja conversa deve ser lida pelo job (Milestone 10):
 * - `AGUARDANDO_RESPOSTA` (último envio concluído e ainda sem resposta); e
 * - M15: `REVISAR` com confirmação PARCIAL (alguma acomodação/quarto
 *   confirmado e outro ainda pendente) e sem status manual — a confirmação
 *   do restante pode chegar depois e precisa ser lida. Status manual tira a
 *   reserva da leitura (decisão do consultor prevalece).
 * A cobrança automática continua só para AGUARDANDO_RESPOSTA (collection).
 *
 * `limite` existe para o job processar em lotes pequenos por disparo (nunca
 * um loop ilimitado numa única execução de Cron Job).
 */
export async function listarReservasAguardandoResposta(
  supabase: TypedClient,
  limite: number,
  opcoes: {
    /**
     * Restringe a estas reservas — uso exclusivo de homologação controlada
     * (scripts manuais), nunca exposto pelas rotas HTTP.
     */
    somenteReservationIds?: readonly string[];
  } = {}
): Promise<ReservaPendenteDeResposta[]> {
  if (opcoes.somenteReservationIds && opcoes.somenteReservationIds.length === 0) return [];

  let queryAguardando = supabase
    .schema("reconfirmacao")
    .from("audit_status")
    .select("reservation_id, last_email_send_id")
    .eq("status", "AGUARDANDO_RESPOSTA")
    .not("last_email_send_id", "is", null);
  if (opcoes.somenteReservationIds) queryAguardando = queryAguardando.in("reservation_id", [...opcoes.somenteReservationIds]);
  const { data: aguardando, error: erroAudit } = await queryAguardando.limit(limite);
  if (erroAudit) throw erroAudit;

  let pendentes = [...(aguardando ?? [])];
  const vagas = limite - pendentes.length;
  if (vagas > 0) {
    let queryParciais = supabase
      .schema("reconfirmacao")
      .from("audit_status")
      .select("reservation_id, last_email_send_id")
      .eq("status", "REVISAR")
      .eq("confirmacao_parcial", true)
      .not("last_email_send_id", "is", null);
    if (opcoes.somenteReservationIds) queryParciais = queryParciais.in("reservation_id", [...opcoes.somenteReservationIds]);
    // Lê com folga (status manual é filtrado depois e não deve consumir as
    // vagas) e pelo envio mais antigo primeiro, para não repetir sempre o
    // mesmo subconjunto.
    const { data: parciais, error: erroParciais } = await queryParciais
      .order("last_email_send_at", { ascending: true })
      .limit(vagas * 4);
    if (erroParciais) throw erroParciais;

    const idsParciais = (parciais ?? []).map((p) => p.reservation_id).filter((id): id is string => id !== null);
    if (idsParciais.length > 0) {
      const { data: manuais, error: erroManuais } = await supabase
        .schema("reconfirmacao")
        .from("reservations")
        .select("id, status_manual")
        .in("id", idsParciais);
      if (erroManuais) throw erroManuais;
      const semStatusManual = new Set((manuais ?? []).filter((r) => r.status_manual == null).map((r) => r.id));
      pendentes = [
        ...pendentes,
        ...(parciais ?? []).filter((p) => p.reservation_id && semStatusManual.has(p.reservation_id)).slice(0, vagas),
      ];
    }
  }
  if (pendentes.length === 0) return [];

  const emailSendIds = pendentes.map((p) => p.last_email_send_id).filter((id): id is string => id !== null);

  const { data: envios, error: erroEnvios } = await supabase
    .schema("reconfirmacao")
    .from("email_sends")
    .select("id, reservation_id, destinatario, assunto, graph_conversation_id, internet_message_id, graph_message_id, created_at, created_by")
    .in("id", emailSendIds);
  if (erroEnvios) throw erroEnvios;

  const reservationIds = (envios ?? []).map((e) => e.reservation_id);
  const reservasCarregadas = await carregarReservas(supabase, reservationIds);
  const reservasPorId = new Map(reservasCarregadas.map((r) => [r.id, r]));
  const hotelIds = reservasCarregadas.map((r) => r.hotelId).filter((id): id is string => id !== null);
  const estadoPorReserva = await carregarEstadosAcumulados(
    supabase,
    reservasCarregadas.filter((r) => ehMultiacomodacao(r.acomodacoes)).map((r) => r.id)
  );

  // Último envio ao broker de cada reserva (se houver) — "Enviar para
  // Broker" é uma ação manual e repetível do consultor (ver
  // `enviar-para-broker/route.ts`), então pode haver mais de um por reserva;
  // só o mais recente importa para localizar a resposta mais atual.
  // M14: só envios bem-sucedidos — um envio com erro nunca chegou ao Graph
  // (sem conversa/ids), e a busca por ele casaria só por assunto, atribuindo
  // ao broker uma resposta que não pode ter vindo dele.
  const { data: enviosBroker, error: erroEnviosBroker } = await supabase
    .schema("reconfirmacao")
    .from("broker_sends")
    .select("id, reservation_id, destinatario, assunto, graph_conversation_id, internet_message_id, graph_message_id, created_at, brokers(email)")
    .in("reservation_id", reservationIds)
    .eq("status", "enviado")
    .order("created_at", { ascending: false });
  if (erroEnviosBroker) throw erroEnviosBroker;

  // E-mails cadastrados dos hotéis (todas as classificações): endereço
  // conhecido do hotel é evidência para o desempate de origem (M14 RF03).
  const emailsPorHotel = new Map<string, string[]>();
  if (hotelIds.length > 0) {
    const { data: emailsHoteis, error: erroEmailsHoteis } = await supabase
      .schema("reconfirmacao")
      .from("hotel_emails")
      .select("hotel_id, email")
      .in("hotel_id", hotelIds);
    if (erroEmailsHoteis) throw erroEmailsHoteis;
    for (const e of emailsHoteis ?? []) {
      emailsPorHotel.set(e.hotel_id, [...(emailsPorHotel.get(e.hotel_id) ?? []), e.email]);
    }
  }

  const ultimoEnvioBrokerPorReserva = new Map<string, NonNullable<typeof enviosBroker>[number]>();
  for (const envioBroker of enviosBroker ?? []) {
    if (!ultimoEnvioBrokerPorReserva.has(envioBroker.reservation_id)) {
      ultimoEnvioBrokerPorReserva.set(envioBroker.reservation_id, envioBroker);
    }
  }

  const resultado: ReservaPendenteDeResposta[] = [];
  for (const envio of envios ?? []) {
    const reserva = reservasPorId.get(envio.reservation_id);
    if (!reserva) continue;

    const envios_: EnvioParaBuscaDeResposta[] = [
      {
        destinatario: envio.destinatario,
        conversationId: envio.graph_conversation_id,
        internetMessageId: envio.internet_message_id,
        graphMessageId: envio.graph_message_id,
        assunto: envio.assunto,
        localizador: reserva.localizador,
        dataEnvio: envio.created_at,
        origem: "hotel",
      },
    ];

    const envioBroker = ultimoEnvioBrokerPorReserva.get(reserva.id);
    if (envioBroker) {
      envios_.push({
        destinatario: envioBroker.destinatario,
        conversationId: envioBroker.graph_conversation_id,
        internetMessageId: envioBroker.internet_message_id,
        graphMessageId: envioBroker.graph_message_id,
        assunto: envioBroker.assunto,
        localizador: reserva.localizador,
        dataEnvio: envioBroker.created_at,
        origem: "broker",
        brokerSendId: envioBroker.id,
      });
    }

    const brokerCadastro = envioBroker
      ? Array.isArray(envioBroker.brokers)
        ? envioBroker.brokers[0]
        : envioBroker.brokers
      : null;
    const contatosParaOrigem: ContatosParaOrigem = {
      emailsHotel: reserva.hotelId ? emailsPorHotel.get(reserva.hotelId) ?? [] : [],
      emailsBroker: envioBroker
        ? [envioBroker.destinatario, ...(brokerCadastro?.email ? [brokerCadastro.email] : [])]
        : [],
    };

    const multi = ehMultiacomodacao(reserva.acomodacoes);
    const acomodacoesParaIA: AcomodacaoParaIA[] = reserva.acomodacoes.map((a) => ({
      acomodacao: a.ordem,
      localizadorExterno: a.localizadorExterno,
      categoria: a.categoria,
      regimeAlimentar: a.regimeAlimentar,
      hospedes: a.hospedes.map((h) => h.nome),
      quantidadeHabitacoes: a.quantidadeHabitacoes,
    }));
    const estadoAcomodacoes = multi ? lerEstadoAcumulado(estadoPorReserva.get(reserva.id) ?? null, acomodacoesParaIA) : null;

    resultado.push({
      emailSendId: envio.id,
      reservationId: reserva.id,
      createdByEnvioOriginal: envio.created_by,
      envios: envios_,
      contatosParaOrigem,
      estadoAcomodacoes,
      dadosParaIA: {
        hotel: reserva.hotelNome ?? "",
        localizador: reserva.localizador,
        hospedes: reserva.hospedes.map((h) => h.nome).join(", "),
        dataCheckin: reserva.dataCheckin ?? "",
        dataCheckout: reserva.dataCheckout ?? "",
        regimeAlimentar: reserva.regimeAlimentar ?? "",
        fornecedor: reserva.fornecedor ?? "",
        agencia: reserva.agencia,
        acomodacoes: acomodacoesParaIA,
        confirmacoesRegistradas:
          estadoAcomodacoes && estadoAcomodacoes.some((e) => e.situacao !== "PENDENTE")
            ? descreverEstadoParaIA(estadoAcomodacoes)
            : null,
      },
    });
  }

  return resultado;
}

/**
 * Estado acumulado mais recente por reserva: `confirmacoes_acomodacoes` da
 * última resposta (por `recebido_em`) entre TODOS os envios da reserva —
 * não só o último envio (novos envios, reenvios e respostas do broker
 * preservam o que já foi confirmado).
 */
export async function carregarEstadosAcumulados(
  supabase: TypedClient,
  reservationIds: readonly string[]
): Promise<Map<string, unknown>> {
  const resultado = new Map<string, unknown>();
  if (reservationIds.length === 0) return resultado;

  const { data: todosEnvios, error: erroTodosEnvios } = await supabase
    .schema("reconfirmacao")
    .from("email_sends")
    .select("id, reservation_id")
    .in("reservation_id", [...reservationIds]);
  if (erroTodosEnvios) throw erroTodosEnvios;
  const reservaPorEnvio = new Map((todosEnvios ?? []).map((e) => [e.id, e.reservation_id]));
  if (reservaPorEnvio.size === 0) return resultado;

  const { data: respostas, error: erroRespostas } = await supabase
    .schema("reconfirmacao")
    .from("hotel_replies")
    .select("email_send_id, recebido_em, created_at, confirmacoes_acomodacoes")
    .in("email_send_id", [...reservaPorEnvio.keys()])
    .not("confirmacoes_acomodacoes", "is", null)
    // Mesma ordem da view audit_status: a resposta GRAVADA por último
    // (created_at) é a ponta da cadeia de acúmulo, mesmo que tenha sido
    // recebida antes de outra (ex. reprocessada após falha transitória).
    .order("created_at", { ascending: false })
    .order("recebido_em", { ascending: false });
  if (erroRespostas) throw erroRespostas;

  for (const resposta of respostas ?? []) {
    const reservationId = reservaPorEnvio.get(resposta.email_send_id);
    if (reservationId && !resultado.has(reservationId)) resultado.set(reservationId, resposta.confirmacoes_acomodacoes);
  }
  return resultado;
}
