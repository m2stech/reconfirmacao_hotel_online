// Suspensão de cobrança automática ao hotel após envio ao broker (M14, RF01).
//
// Regra: reserva com ao menos um `broker_sends.status = 'enviado'` deixa de
// ser elegível para cobrança automática ao hotel (1/3, 2/3, 3/3) e para a
// notificação de esgotamento de SLA. Derivada de dado já existente — vale
// retroativamente para reservas encaminhadas antes do M14, sem nova ação
// manual e sem alterar `reservations`/`email_sends` (histórico intacto).
// Envio ao broker com `status = 'erro'` não suspende nada.
//
// Não usa status manual: a reserva continua `AGUARDANDO_RESPOSTA` na view,
// e a leitura de respostas (hotel + broker) segue normalmente.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

type TypedClient = SupabaseClient<Database>;

/** Página de leitura de `broker_sends` — abaixo do `max-rows` padrão do PostgREST (1000). */
const TAMANHO_PAGINA_BROKER_SENDS = 500;
const MAX_PAGINAS_BROKER_SENDS = 50;

/**
 * reservation_id → data do primeiro envio bem-sucedido ao broker. Paginado:
 * sem isso, o `max-rows` do PostgREST truncaria a lista em silêncio.
 */
export async function listarReservasComEnvioBrokerBemSucedido(
  supabase: TypedClient,
  reservationIds?: readonly string[]
): Promise<Map<string, string>> {
  if (reservationIds && reservationIds.length === 0) return new Map();

  const resultado = new Map<string, string>();
  for (let pagina = 0; pagina < MAX_PAGINAS_BROKER_SENDS; pagina += 1) {
    let query = supabase
      .schema("reconfirmacao")
      .from("broker_sends")
      .select("reservation_id, created_at")
      .eq("status", "enviado");
    if (reservationIds) query = query.in("reservation_id", [...reservationIds]);

    const inicio = pagina * TAMANHO_PAGINA_BROKER_SENDS;
    const { data, error } = await query
      .order("created_at", { ascending: true })
      .range(inicio, inicio + TAMANHO_PAGINA_BROKER_SENDS - 1);
    if (error) throw error;

    for (const linha of data ?? []) {
      if (!resultado.has(linha.reservation_id)) resultado.set(linha.reservation_id, linha.created_at);
    }
    if (!data || data.length < TAMANHO_PAGINA_BROKER_SENDS) break;
  }
  return resultado;
}

/**
 * Verificação pontual, feita imediatamente antes da chamada ao Graph no job
 * de cobrança — cobre envio ao broker registrado entre a seleção do lote e
 * o envio da cobrança. Janela residual aceita (M14 §3.6): um envio ao
 * broker ainda em curso no Graph (o registro só é gravado após o sucesso)
 * não é visível aqui.
 */
export async function reservaTemEnvioBrokerBemSucedido(supabase: TypedClient, reservationId: string): Promise<boolean> {
  const { count, error } = await supabase
    .schema("reconfirmacao")
    .from("broker_sends")
    .select("id", { count: "exact", head: true })
    .eq("reservation_id", reservationId)
    .eq("status", "enviado");
  if (error) throw error;
  return (count ?? 0) > 0;
}
