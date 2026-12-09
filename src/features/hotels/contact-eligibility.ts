// Elegibilidade de contato de hotel para envio (M14, RF02): e-mail marcado
// como `obsoleto` em `reconfirmacao.hotel_emails` nunca é destinatário de
// nenhum fluxo de reconfirmação (envio inicial, em massa, reenvio, resposta,
// cobrança, envio manual). As regras vigentes de confirmado/sugerido de cada
// fluxo são preservadas (o import aceita `sugerido` como fallback, o envio
// em massa só `confirmado`) — a revisão ampla dessas regras é escopo do M15.
//
// Único caminho de "reativar" um e-mail obsoleto é explícito e humano:
// "Corrigir e-mail e país" (`corrigir-email-e-reenviar`), que o regrava como
// `confirmado` antes do envio.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

type TypedClient = SupabaseClient<Database>;
export type ConfiabilidadeContato = Database["reconfirmacao"]["Enums"]["contact_reliability"];

export type EmailDeHotel = { email: string; confiabilidade: ConfiabilidadeContato };

export type ClassificacaoDestinatario = "elegivel" | "obsoleto" | "nao_cadastrado";

function normalizar(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Escolhe o e-mail de destino entre os cadastrados do hotel: nunca
 * `obsoleto`; prefere `confirmado`; só aceita `sugerido` quando o fluxo
 * chamador já aceitava antes do M14 (`aceitarSugerido`).
 */
export function escolherEmailElegivel<T extends EmailDeHotel>(
  emails: readonly T[],
  opcoes: { aceitarSugerido: boolean }
): T | undefined {
  const confirmado = emails.find((e) => e.confiabilidade === "confirmado");
  if (confirmado) return confirmado;
  if (!opcoes.aceitarSugerido) return undefined;
  return emails.find((e) => e.confiabilidade === "sugerido");
}

/** Verdadeiro se o hotel tem ao menos um e-mail que não seja obsoleto. */
export function temEmailElegivel(emails: readonly EmailDeHotel[]): boolean {
  return emails.some((e) => e.confiabilidade !== "obsoleto");
}

/**
 * Classifica um endereço (digitado ou herdado de um envio anterior) contra
 * os e-mails cadastrados do hotel. Endereço não cadastrado continua
 * permitido (envio manual com e-mail digitado — comportamento anterior ao
 * M14); só o cadastrado como `obsoleto` é bloqueado.
 */
export function classificarDestinatario(emails: readonly EmailDeHotel[], destinatario: string): ClassificacaoDestinatario {
  const alvo = normalizar(destinatario);
  // `unique(hotel_id, email)` é case-sensitive: o mesmo endereço pode
  // existir em mais de uma grafia (ex. obsoleto + reconfirmado via
  // "Corrigir e-mail"). Basta uma linha ativa para ser elegível.
  const cadastrados = emails.filter((e) => normalizar(e.email) === alvo);
  if (cadastrados.length === 0) return "nao_cadastrado";
  return cadastrados.some((e) => e.confiabilidade !== "obsoleto") ? "elegivel" : "obsoleto";
}

/**
 * Lê a classificação atual (no momento do envio, não da seleção) do
 * destinatário em `hotel_emails` — é o que cobre reclassificação entre a
 * seleção da reserva e a chamada ao Graph.
 */
export async function verificarDestinatarioElegivel(
  supabase: TypedClient,
  hotelId: string | null,
  destinatario: string
): Promise<ClassificacaoDestinatario> {
  if (!hotelId) return "nao_cadastrado";
  const { data, error } = await supabase
    .schema("reconfirmacao")
    .from("hotel_emails")
    .select("email, confiabilidade")
    .eq("hotel_id", hotelId);
  if (error) throw error;
  return classificarDestinatario(data ?? [], destinatario);
}

export const MENSAGEM_CONTATO_OBSOLETO =
  "Este e-mail está marcado como obsoleto no cadastro do hotel e não pode ser usado. Use \"Corrigir e-mail e país\" para informar outro contato.";

/**
 * Status HTTP para a recusa de um envio: contato obsoleto é conflito com o
 * estado do cadastro (409, ação do consultor resolve), não falha do Graph
 * (502).
 */
export function statusHttpDeFalhaDeEnvio(resultado: { motivo?: "contato_obsoleto" }): 409 | 502 {
  return resultado.motivo === "contato_obsoleto" ? 409 : 502;
}
