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
  /** M15.1 — classificação de devolução/aviso (opcionais: chamadas antigas não os têm). */
  cabecalhoContentType?: string | null;
  cabecalhoExchangeNdr?: string | null;
  cabecalhoAutoReply?: string | null;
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
export type CriterioCorrespondencia = "conversa" | "cabecalho" | "assunto" | "localizador_externo";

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
  return contemToken(assuntoNormalizado, localizador);
}

/**
 * `alvo` aparece em `texto` como token completo: sem letra ou dígito colado
 * antes ou depois (sem diferença de caixa). Hífen/barra/espaço delimitam —
 * EXCETO com `hifenNoToken: true` (localizador externo, Codex C2): aí o
 * hífen conta como parte do token, para que um código curto (ex. "9999999")
 * não "case" dentro de um código composto maior ("999-9999999") só porque o
 * hífen não é letra/dígito.
 */
export function contemToken(texto: string, alvo: string, opcoes?: { hifenNoToken?: boolean }): boolean {
  const procurado = alvo.trim().toLowerCase();
  const onde = texto.toLowerCase();
  if (!procurado) return false;
  const ehCaractereDoToken = (c: string) => /[\p{L}\p{N}]/u.test(c) || (opcoes?.hifenNoToken === true && c === "-");
  let posicao = onde.indexOf(procurado);
  while (posicao >= 0) {
    const antes = onde[posicao - 1] ?? "";
    const depois = onde[posicao + procurado.length] ?? "";
    if (!ehCaractereDoToken(antes) && !ehCaractereDoToken(depois)) return true;
    posicao = onde.indexOf(procurado, posicao + 1);
  }
  return false;
}

// ---------------------------------------------------------------------------
// M15.1 — localizador externo e domínio do remetente
// ---------------------------------------------------------------------------

/**
 * Códigos de um campo de localizador externo. O campo pode trazer mais de um
 * código (12 acomodações reais: "a/b", "a~b"); separadores: / ~ , ; e
 * espaço. O HÍFEN faz parte do código (formatos reais "999-9999999",
 * "AAA999999-9999") e nunca separa. Trechos com menos de `tamanhoMinimo`
 * caracteres são ignorados (código curto casaria com qualquer número).
 */
export function extrairLocalizadoresExternos(campo: string | null | undefined, tamanhoMinimo: number): string[] {
  if (!campo) return [];
  const codigos = new Set<string>();
  for (const trecho of campo.split(/[\/~,;\s]+/)) {
    const codigo = trecho.trim().replace(/^[-.]+|[-.]+$/g, "").toLowerCase();
    if (codigo.length >= tamanhoMinimo) codigos.add(codigo);
  }
  return [...codigos];
}

/** Onde o código aparece: assunto (vínculo forte) ou só no texto novo do corpo (fraco). */
export function localizarCodigoExterno(
  codigo: string,
  assuntoNormalizado: string,
  textoNovo: string
): "assunto" | "corpo" | null {
  if (contemToken(assuntoNormalizado, codigo, { hifenNoToken: true })) return "assunto";
  if (contemToken(textoNovo, codigo, { hifenNoToken: true })) return "corpo";
  return null;
}

export function dominioDoEmail(email: string | null | undefined): string | null {
  const valor = (email ?? "").trim().toLowerCase();
  const arroba = valor.lastIndexOf("@");
  if (arroba < 0) return null;
  const dominio = valor.slice(arroba + 1).replace(/\.$/, "");
  return dominio && dominio.includes(".") ? dominio : null;
}

/**
 * Domínio do remetente igual a um autorizado ou subdomínio dele, com
 * fronteira em "." — `x.expediagroup.com` vale; `expediagroup.com.evil.io`
 * e `fakeexpediagroup.com` não.
 */
export function dominioCompativel(dominioRemetente: string | null, autorizados: readonly string[]): boolean {
  if (!dominioRemetente) return false;
  const d = dominioRemetente.toLowerCase();
  return autorizados.some((a) => {
    const alvo = a.trim().toLowerCase();
    return alvo !== "" && (d === alvo || d.endsWith(`.${alvo}`));
  });
}

/**
 * Compara dois timestamps ISO pelo INSTANTE real (Codex A3): nunca como
 * texto — "2026-12-05T10:00:00Z" e "2026-12-05T10:00:00.123+00:00" (Graph e
 * Postgres podem devolver formatos diferentes para o mesmo instante, ou um
 * levemente posterior) NÃO são comparáveis por string: "." (0x2E) ordena
 * antes de "Z" (0x5A), então uma fração de segundo podia "parecer" anterior
 * a um timestamp sem fração do mesmo segundo.
 */
export function compararInstantes(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return a.localeCompare(b);
  return ta - tb;
}

export function mensagemEPosterior(mensagem: MensagemGraph, envio: EnvioParaBuscaDeResposta): boolean {
  const recebido = mensagem.receivedDateTime ? Date.parse(mensagem.receivedDateTime) : NaN;
  const enviado = Date.parse(envio.dataEnvio);
  if (Number.isNaN(recebido) || Number.isNaN(enviado)) return true;
  return recebido >= enviado;
}

