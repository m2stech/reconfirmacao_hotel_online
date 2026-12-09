import "server-only";

// Envio em massa de reconfirmação inicial — cobre reservas gravadas sem
// envio (`audit_status.status = 'NAO_ENVIADO'`, ex: hotel ainda sem e-mail
// confirmado no momento do upload, mas confirmado depois em /hoteis — ver
// PLAN.md Milestone 8). Em lotes idempotentes: nunca reenvia quem já tem
// `email_sends` (dedupe bloqueante já garantido pela própria condição
// `NAO_ENVIADO`), e nunca bloqueia a request de upload (chamado por um
// Route Handler de job, não pelo fluxo síncrono de importação).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { escolherEmailElegivel } from "@/features/hotels/contact-eligibility";
import { carregarReservas } from "@/features/reservations/load";
import { reservaParaEnvio } from "./dto";
import { enviarReconfirmacaoInicial } from "./send";

type TypedClient = SupabaseClient<Database>;

export type ResumoEnvioEmMassa = {
  reservasVerificadas: number;
  enviadas: number;
  semEmailConfirmado: number;
  comErroDeEnvio: { reservationId: string; erro: string }[];
};

/** `limite` processa em lotes pequenos por disparo — nunca a fila inteira numa única execução de Cron Job. */
export async function enviarReconfirmacoesPendentes(
  supabase: TypedClient,
  userId: string,
  limite: number
): Promise<ResumoEnvioEmMassa> {
  const resumo: ResumoEnvioEmMassa = {
    reservasVerificadas: 0,
    enviadas: 0,
    semEmailConfirmado: 0,
    comErroDeEnvio: [],
  };

  const { data: pendentes, error: erroAudit } = await supabase
    .schema("reconfirmacao")
    .from("audit_status")
    .select("reservation_id")
    .eq("status", "NAO_ENVIADO")
    .limit(limite);
  if (erroAudit) throw erroAudit;
  if (!pendentes || pendentes.length === 0) return resumo;

  const reservationIds = pendentes.map((p) => p.reservation_id).filter((id): id is string => id !== null);

  const reservas = await carregarReservas(supabase, reservationIds);

  for (const reserva of reservas) {
    resumo.reservasVerificadas += 1;

    if (!reserva.hotelId) {
      resumo.semEmailConfirmado += 1;
      continue;
    }

    const { data: hotel, error: erroHotel } = await supabase
      .schema("reconfirmacao")
      .from("hotels")
      .select("nome, pais, hotel_emails(email, confiabilidade)")
      .eq("id", reserva.hotelId)
      .single();
    if (erroHotel || !hotel) {
      resumo.semEmailConfirmado += 1;
      continue;
    }

    // Regra vigente do envio em massa: só `confirmado` (M14 preserva; nunca
    // `obsoleto`). Divergência com o import, que aceita `sugerido` — M15.
    const emailHotel = escolherEmailElegivel(hotel.hotel_emails ?? [], { aceitarSugerido: false });
    if (!emailHotel) {
      resumo.semEmailConfirmado += 1;
      continue;
    }

    const resultado = await enviarReconfirmacaoInicial(
      supabase,
      reservaParaEnvio(reserva, { nome: hotel.nome, pais: hotel.pais }, emailHotel.email),
      userId
    );

    if (resultado.sucesso) {
      resumo.enviadas += 1;
    } else {
      resumo.comErroDeEnvio.push({ reservationId: reserva.id, erro: resultado.erro });
    }
  }

  return resumo;
}
