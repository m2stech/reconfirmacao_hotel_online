// DTO de envio a partir da reserva carregada (M15) — módulo próprio, sem
// dependência do Graph, para ser usado por import, envio em massa e rotas.

import type { ReservaCarregada } from "@/features/reservations/load";
import type { ReservaParaEnvio } from "./send";

/** Monta o DTO de envio a partir da reserva carregada (`features/reservations/load.ts`). */
export function reservaParaEnvio(
  reserva: ReservaCarregada,
  hotel: { nome: string; pais: string | null },
  destinatario: string
): ReservaParaEnvio {
  return {
    id: reserva.id,
    localizador: reserva.localizador,
    localizadorExterno: reserva.localizadorExterno,
    dataCheckin: reserva.dataCheckin,
    dataCheckout: reserva.dataCheckout,
    tipoHabitacao: reserva.tipoHabitacao,
    regimeAlimentar: reserva.regimeAlimentar,
    fornecedor: reserva.fornecedor,
    hospedes: reserva.hospedes,
    hotelNome: hotel.nome,
    hotelPais: hotel.pais,
    hotelId: reserva.hotelId,
    destinatario,
    acomodacoes: reserva.acomodacoes.map((a) => ({
      localizadorExterno: a.localizadorExterno,
      categoria: a.categoria,
      regimeAlimentar: a.regimeAlimentar,
      hospedes: a.hospedes.map((h) => ({ nome: h.nome })),
      quantidadeHabitacoes: a.quantidadeHabitacoes,
    })),
  };
}

