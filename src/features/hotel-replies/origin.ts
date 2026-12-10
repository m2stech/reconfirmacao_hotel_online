// Origem de uma resposta recebida — hotel, broker ou indeterminada (M14 RF03).
//
// Determinada pelos vínculos entre a mensagem recebida e a comunicação que
// originou a tratativa (qual conversa casou e por qual critério), nunca só
// pelo domínio/endereço do remetente: hotéis respondem de endereços
// pessoais (Hilton/Sofitel, 2026-11-04) e brokers respondem por helpdesks
// que trocam conversationId a cada mensagem (Hotelbeds/Salesforce,
// 2026-11-26). O remetente só desempata — por endereço exato, nunca por
// domínio — quando hotel e broker casaram apenas por assunto.
//
// Sem IA (PRD M14 §5.3): regra determinística, função pura.

import type { CriterioCorrespondencia } from "@/lib/graph/read-mail";

export type OrigemResposta = "hotel" | "broker" | "indeterminada";

export type CorrespondenciaDeMensagem = {
  origem: "hotel" | "broker";
  criterio: CriterioCorrespondencia;
  brokerSendId: string | null;
  /** M15.1: força do vínculo (localizador externo no corpo é fraco). Ausente = pela regra do critério. */
  forte?: boolean;
};

export type ContatosParaOrigem = {
  /** E-mails cadastrados do hotel (inclusive obsoletos — endereço conhecido é evidência). */
  emailsHotel: readonly string[];
  /** E-mail(s) do broker: destinatário do envio ao broker e cadastro em `brokers`. */
  emailsBroker: readonly string[];
};

export type OrigemDeterminada = { origem: OrigemResposta; brokerSendId: string | null };

const INDETERMINADA: OrigemDeterminada = { origem: "indeterminada", brokerSendId: null };

function normalizar(email: string): string {
  return email.trim().toLowerCase();
}

function resultadoPara(origem: "hotel" | "broker", correspondencias: readonly CorrespondenciaDeMensagem[]): OrigemDeterminada {
  if (origem === "hotel") return { origem: "hotel", brokerSendId: null };
  const doBroker = correspondencias.find((c) => c.origem === "broker" && c.brokerSendId);
  return { origem: "broker", brokerSendId: doBroker?.brokerSendId ?? null };
}

/**
 * Regras, em ordem:
 * 1. Há vínculo forte (conversationId ou In-Reply-To/References): se todos
 *    apontam para a mesma origem, é ela; se apontam para origens diferentes,
 *    `indeterminada`.
 * 2. Só vínculos por assunto, com uma única origem candidata (sem envio ao
 *    broker, ou mensagem anterior a ele — a busca do broker filtra por data):
 *    essa origem.
 * 3. Hotel e broker casaram só por assunto: desempate pelo endereço exato do
 *    remetente — só no cadastro do hotel → `hotel`; só no do broker →
 *    `broker`; em ambos ou em nenhum → `indeterminada`.
 */
export function determinarOrigem(
  correspondencias: readonly CorrespondenciaDeMensagem[],
  remetente: string | null,
  contatos: ContatosParaOrigem
): OrigemDeterminada {
  if (correspondencias.length === 0) return INDETERMINADA;

  const fortes = correspondencias.filter((c) => (c.forte !== undefined ? c.forte : c.criterio !== "assunto"));
  if (fortes.length > 0) {
    const origensFortes = new Set(fortes.map((c) => c.origem));
    if (origensFortes.size !== 1) return INDETERMINADA;
    return resultadoPara([...origensFortes][0], fortes);
  }

  const origens = new Set(correspondencias.map((c) => c.origem));
  if (origens.size === 1) return resultadoPara([...origens][0], correspondencias);

  if (!remetente) return INDETERMINADA;
  const alvo = normalizar(remetente);
  const doHotel = contatos.emailsHotel.some((e) => normalizar(e) === alvo);
  const doBroker = contatos.emailsBroker.some((e) => normalizar(e) === alvo);
  if (doHotel && !doBroker) return resultadoPara("hotel", correspondencias);
  if (doBroker && !doHotel) return resultadoPara("broker", correspondencias);
  return INDETERMINADA;
}
