// Regras de correlação entre uma mensagem recebida e um envio (hotel ou
// broker) — extraídas de read-mail.ts no M15 para que a leitura das
// mensagens e a busca de reservas candidatas (correlation.ts) usem EXATAMENTE
// as mesmas regras, inclusive a normalização do assunto.

import { caixaAutorizada } from "./client";

export type MensagemGraph = {
  id: string;
  conversationId: string | null;
  internetMessageId: string | null;
  subject: string | null;
  receivedDateTime: string | null;
  bodyContent: string | null;
  bodyPreview: string | null;
  remetente: string;
  /** Nome de exibição do remetente (`from.emailAddress.name`) — M14 RF03. */
  remetenteNome: string | null;
  cabecalhoAutoSubmitted: string | null;
  cabecalhoPrecedence: string | null;
  cabecalhoInReplyTo: string | null;
  cabecalhoReferences: string | null;
};

export type EnvioParaBuscaDeResposta = {
  destinatario: string;
  conversationId: string | null;
  internetMessageId: string | null;
  graphMessageId: string | null;
  assunto: string;
  localizador: string;
  dataEnvio: string;
  /** De qual tratativa é esta conversa — base da origem da resposta (M14 RF03). */
  origem: "hotel" | "broker";
  /** `broker_sends.id` quando `origem = 'broker'`. */
  brokerSendId?: string | null;
};

/**
 * Como a mensagem foi correlacionada ao envio: `conversa` (conversationId
 * do Exchange) e `cabecalho` (In-Reply-To/References) são vínculos fortes;
 * `assunto` é o fallback (localizador ou assunto original contido no
 * assunto recebido) e não distingue hotel de broker quando os dois existem
 * — o assunto do envio ao broker é copiado do envio ao hotel.
 */
export type CriterioCorrespondencia = "conversa" | "cabecalho" | "assunto";

export type MensagemEncontrada = MensagemGraph & { criterioCorrespondencia: CriterioCorrespondencia };

/**
 * Uma resposta só é do hotel se não vier da nossa própria caixa — /me/messages
 * também devolve nossas próprias mensagens da conversa (original e respostas
 * manuais do consultor). Não exigimos que o remetente seja exatamente o
 * destinatário do envio: casos reais (C5X24S/Hilton, 9D15X7/Sofitel,
 * 2026-11-04) mostram hotéis respondendo de um atendente específico
 * (ex. atendente@hotel-exemplo.invalid) em vez do endereço genérico para o qual
 * mandamos (ex. reservas@hotel-exemplo.invalid), com conversationId/in-reply-to
 * corretos — exigir igualdade estrita descartava essas respostas antes de
 * avaliar conversationId/in-reply-to.
 */
export function criterioDeCorrespondencia(
  mensagem: MensagemGraph,
  envio: EnvioParaBuscaDeResposta
): CriterioCorrespondencia | null {
  const nossaCaixa = caixaAutorizada().toLowerCase();
  if (!mensagem.remetente || mensagem.remetente === nossaCaixa) return null;

  if (envio.conversationId && mensagem.conversationId === envio.conversationId) return "conversa";

  const referencias = `${mensagem.cabecalhoInReplyTo ?? ""} ${mensagem.cabecalhoReferences ?? ""}`;
  if (envio.internetMessageId && (referencias.includes(envio.internetMessageId) || mensagem.cabecalhoInReplyTo === envio.internetMessageId)) {
    return "cabecalho";
  }

  // Alguns sistemas de ticket (ex. Hotelbeds/Salesforce, caso real YDKM7W e
  // JM1XJW, 2026-11-26) prefixam o assunto com "#<número do ticket> " a cada
  // resposta, sem preservar conversationId nem In-Reply-To/References — a
  // única correlação possível nesses casos é o assunto original, que o
  // prefixo não remove, só antecede.
  return criterioPorAssunto(normalizarAssuntoRecebido(mensagem.subject), envio);
}

/**
 * Normalização do assunto recebido — a MESMA usada na leitura e na busca de
 * candidatas (M15): minúsculas e sem o prefixo "#<ticket> " de sistemas de
 * ticket (Hotelbeds/Salesforce).
 */
export function normalizarAssuntoRecebido(assunto: string | null | undefined): string {
  return (assunto ?? "").toLowerCase().replace(/^#\d+\s*/, "");
}

/** Correspondência por assunto: o assunto recebido contém o localizador ou o assunto original do envio. */
export function criterioPorAssunto(
  assuntoNormalizado: string,
  envio: Pick<EnvioParaBuscaDeResposta, "assunto" | "localizador">
): "assunto" | null {
  const assuntoEnvio = envio.assunto.toLowerCase();
  return contemLocalizador(assuntoNormalizado, envio.localizador) || assuntoNormalizado.includes(assuntoEnvio) ? "assunto" : null;
}

/**
 * O localizador precisa aparecer como token próprio no assunto (M15): com a
 * busca de candidatas em todos os envios, um localizador curto contido em
 * outro identificador (ex. "1234" em "A12345") geraria falsas ambiguidades.
 */
function contemLocalizador(assuntoNormalizado: string, localizador: string): boolean {
  const alvo = localizador.trim().toLowerCase();
  if (!alvo) return false;
  let posicao = assuntoNormalizado.indexOf(alvo);
  while (posicao >= 0) {
    const antes = assuntoNormalizado[posicao - 1] ?? "";
    const depois = assuntoNormalizado[posicao + alvo.length] ?? "";
    if (!/[\p{L}\p{N}]/u.test(antes) && !/[\p{L}\p{N}]/u.test(depois)) return true;
    posicao = assuntoNormalizado.indexOf(alvo, posicao + 1);
  }
  return false;
}

export function mensagemEPosterior(mensagem: MensagemGraph, envio: EnvioParaBuscaDeResposta): boolean {
  const recebido = mensagem.receivedDateTime ? Date.parse(mensagem.receivedDateTime) : NaN;
  const enviado = Date.parse(envio.dataEnvio);
  if (Number.isNaN(recebido) || Number.isNaN(enviado)) return true;
  return recebido >= enviado;
}

