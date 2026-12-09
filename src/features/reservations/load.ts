// Leitura de reserva + acomodações + hotel (M15) — substitui os selects
// duplicados que montavam o DTO de envio/interpretação em batch-send,
// enviar-com-email-manual, corrigir-email-e-reenviar e pending.
//
// Leitura defensiva: reserva sem nenhuma linha em `reservation_rooms` (não
// deveria existir após a migration do M15, que fez o backfill) é tratada
// como 1 acomodação legada montada em memória a partir do resumo gravado,
// com quantidade de quartos desconhecida — nunca inventada.

import { lerTodasAsPaginas } from "@/lib/supabase/paginar";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

type TypedClient = SupabaseClient<Database>;

export type AcomodacaoReserva = {
  ordem: number;
  localizadorExterno: string | null;
  categoria: string | null;
  regimeAlimentar: string | null;
  hospedes: { nome: string; titular: boolean }[];
  /** Quartos representados por esta acomodação (Habs). null = desconhecida (legado). */
  quantidadeHabitacoes: number | null;
  adultos: number | null;
  criancas: number | null;
  bebes: number | null;
  legado: boolean;
};

export type ReservaCarregada = {
  id: string;
  localizador: string;
  localizadorExterno: string | null;
  agencia: string | null;
  fornecedor: string | null;
  dataCheckin: string | null;
  dataCheckout: string | null;
  tipoHabitacao: string | null;
  regimeAlimentar: string | null;
  hospedes: { nome: string }[];
  hotelId: string | null;
  hotelNome: string | null;
  hotelPais: string | null;
  acomodacoes: AcomodacaoReserva[];
};

const SELECT_RESERVA =
  "id, localizador, localizador_externo, agencia, fornecedor, data_checkin, data_checkout, tipo_habitacao, regime_alimentar, hospedes, hotel_id, hotels(nome, pais)";

function lerHospedes(valor: unknown): { nome: string; titular: boolean }[] {
  if (!Array.isArray(valor)) return [];
  return valor
    .map((item) => {
      const registro = (item ?? {}) as { nome?: unknown; titular?: unknown };
      return { nome: typeof registro.nome === "string" ? registro.nome : "", titular: registro.titular === true };
    })
    .filter((hospede) => hospede.nome.length > 0);
}

type LinhaReserva = {
  id: string;
  localizador: string;
  localizador_externo: string | null;
  agencia: string | null;
  fornecedor: string | null;
  data_checkin: string | null;
  data_checkout: string | null;
  tipo_habitacao: string | null;
  regime_alimentar: string | null;
  hospedes: unknown;
  hotel_id: string | null;
  hotels: { nome: string; pais: string | null } | { nome: string; pais: string | null }[] | null;
};

type LinhaAcomodacao = {
  reservation_id: string;
  ordem: number;
  localizador_externo: string | null;
  categoria: string | null;
  regime_alimentar: string | null;
  hospedes: unknown;
  quantidade_habitacoes: number | null;
  adultos: number | null;
  criancas: number | null;
  bebes: number | null;
  legado: boolean;
};

/** Monta o DTO a partir das linhas do banco. Puro — testado isoladamente. */
export function montarReservaCarregada(reserva: LinhaReserva, acomodacoes: LinhaAcomodacao[]): ReservaCarregada {
  const hotel = Array.isArray(reserva.hotels) ? reserva.hotels[0] : reserva.hotels;
  const hospedesResumo = lerHospedes(reserva.hospedes).map((h) => ({ nome: h.nome }));
  const daReserva = acomodacoes
    .filter((a) => a.reservation_id === reserva.id)
    .sort((a, b) => a.ordem - b.ordem)
    .map<AcomodacaoReserva>((a) => ({
      ordem: a.ordem,
      localizadorExterno: a.localizador_externo,
      categoria: a.categoria,
      regimeAlimentar: a.regime_alimentar,
      hospedes: lerHospedes(a.hospedes),
      quantidadeHabitacoes: a.legado ? null : a.quantidade_habitacoes,
      adultos: a.adultos,
      criancas: a.criancas,
      bebes: a.bebes,
      legado: a.legado,
    }));

  return {
    id: reserva.id,
    localizador: reserva.localizador,
    localizadorExterno: reserva.localizador_externo,
    agencia: reserva.agencia,
    fornecedor: reserva.fornecedor,
    dataCheckin: reserva.data_checkin,
    dataCheckout: reserva.data_checkout,
    tipoHabitacao: reserva.tipo_habitacao,
    regimeAlimentar: reserva.regime_alimentar,
    hospedes: hospedesResumo,
    hotelId: reserva.hotel_id,
    hotelNome: hotel?.nome ?? null,
    hotelPais: hotel?.pais ?? null,
    acomodacoes:
      daReserva.length > 0
        ? daReserva
        : [
            {
              ordem: 1,
              localizadorExterno: reserva.localizador_externo,
              categoria: reserva.tipo_habitacao,
              regimeAlimentar: reserva.regime_alimentar,
              hospedes: lerHospedes(reserva.hospedes),
              quantidadeHabitacoes: null,
              adultos: null,
              criancas: null,
              bebes: null,
              legado: true,
            },
          ],
  };
}

/** Carrega reservas (com acomodações e hotel) por id, preservando a ordem dos ids. */
export async function carregarReservas(supabase: TypedClient, ids: readonly string[]): Promise<ReservaCarregada[]> {
  if (ids.length === 0) return [];

  const { data: reservas, error: erroReservas } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .select(SELECT_RESERVA)
    .in("id", [...ids]);
  if (erroReservas) throw erroReservas;

  // Paginado: até 100 acomodações por reserva — um lote pode passar de max_rows.
  const acomodacoes = await lerTodasAsPaginas((inicio, fim) =>
    supabase
      .schema("reconfirmacao")
      .from("reservation_rooms")
      .select("reservation_id, ordem, localizador_externo, categoria, regime_alimentar, hospedes, quantidade_habitacoes, adultos, criancas, bebes, legado")
      .in("reservation_id", [...ids])
      .order("reservation_id")
      .order("ordem")
      .range(inicio, fim)
  );

  const porId = new Map(
    ((reservas ?? []) as unknown as LinhaReserva[]).map((reserva) => [
      reserva.id,
      montarReservaCarregada(reserva, acomodacoes as unknown as LinhaAcomodacao[]),
    ])
  );
  return ids.map((id) => porId.get(id)).filter((r): r is ReservaCarregada => r !== undefined);
}

export async function carregarReserva(supabase: TypedClient, id: string): Promise<ReservaCarregada | null> {
  const [reserva] = await carregarReservas(supabase, [id]);
  return reserva ?? null;
}

/**
 * Reserva "multiacomodação": mais de um registro de acomodação OU algum com
 * mais de um quarto. Só nesse caso o e-mail, a IA e o acúmulo de
 * confirmações usam o formato por acomodação; 1 acomodação com 1 quarto (ou
 * legada) mantém exatamente o comportamento anterior ao M15.
 */
export function ehMultiacomodacao(acomodacoes: readonly { quantidadeHabitacoes: number | null }[]): boolean {
  return acomodacoes.length > 1 || acomodacoes.some((a) => (a.quantidadeHabitacoes ?? 1) > 1);
}

export function totalDeQuartos(acomodacoes: readonly { quantidadeHabitacoes: number | null }[]): number | null {
  if (acomodacoes.length === 0 || acomodacoes.some((a) => a.quantidadeHabitacoes === null)) return null;
  return acomodacoes.reduce((total, a) => total + (a.quantidadeHabitacoes ?? 0), 0);
}
