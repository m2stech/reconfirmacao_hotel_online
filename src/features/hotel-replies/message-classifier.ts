// M15.1 — classificação de mensagens recebidas (PRD M15.1 §5.4 / RF02 / 21.6).
//
// Antes do M15.1 qualquer sinal automático (cabeçalho Auto-Submitted,
// remetente noreply, assunto "acknowledgement"…) virava "Mensagem automática;
// confirmação não determinada" → REVISAR, tirando a reserva da leitura — e
// confirmações reais enviadas por sistemas de fornecedor eram descartadas.
//
// Ordem de avaliação:
// 1. falha_entrega — devolução (NDR). Avaliada primeiro: o original citado
//    numa devolução sempre contém "confirmação", então indícios operacionais
//    não podem ser usados para ela. Mantém o comportamento anterior
//    (REVISAR + revisão humana): é assim que o consultor percebe o e-mail
//    inválido e usa "corrigir e-mail e reenviar".
// 2. aviso_automatico — sinal automático E padrão de aviso conhecido
//    (recebimento, chamado aberto, ausência) E nenhuma informação
//    operacional no TEXTO NOVO (sem o histórico citado). Sem IA, sem
//    notificação, sem efeito no status.
// 3. relevante — todo o resto, inclusive sinal automático sem padrão de
//    aviso ("na dúvida, interpreta"). Leva `geradaAutomaticamente` quando
//    havia sinal automático.
//
// Puro, sem IA.

import { ehMensagemAutomatica } from "./automatic-message";
import { interpretarRespostaRegex } from "./regex-fallback";

export type ClasseMensagem = "falha_entrega" | "aviso_automatico" | "relevante";

export type MensagemParaClassificar = {
  assunto: string | null;
  remetente: string | null;
  cabecalhos: {
    autoSubmitted: string | null;
    precedence: string | null;
    contentType?: string | null;
    /** X-MS-Exchange-Message-Is-Ndr */
    exchangeNdr?: string | null;
    /** X-Autoreply / X-Autorespond / X-Auto-Response-Suppress (presença) */
    autoReply?: string | null;
  };
  /** Texto novo da mensagem (htmlParaTexto: sem histórico citado). */
  textoNovo: string;
};

export type ClassificacaoMensagem = {
  classe: ClasseMensagem;
  geradaAutomaticamente: boolean;
  /** Evidência curta (sem conteúdo da mensagem) — para relatório/métricas. */
  motivo: string;
};

const REMETENTE_DEVOLUCAO = /^(postmaster|mailer-daemon|microsoftexchange[0-9a-f]*|mail-?daemon|bounces?)@/i;

const ASSUNTO_DEVOLUCAO = [
  /^undeliverable\b/i,
  /^undelivered mail/i,
  /^delivery status notification \((failure|delay)\)/i,
  /^delivery has failed/i,
  /^mail delivery (failed|subsystem)/i,
  /^failure notice\b/i,
  /^returned mail\b/i,
  /^(não|nao) (foi possível )?entreg/i,
  /^mensagem (não|nao) entregue/i,
  /^no se puede entregar/i,
  /^(non remis|unzustellbar)/i,
];

/** Padrões de aviso (recebimento, chamado, ausência) — PT/ES/EN. */
const PADROES_AVISO = [
  /created a (query|case|ticket)/i,
  /we (have )?received your (message|e-?mail|request|inquiry|enquiry)/i,
  /thank you for (contacting|your (message|e-?mail|request|inquiry|enquiry))/i,
  /(your|a) (case|ticket|request|query) (number|#|no\.?|has been (created|opened|logged|received))/i,
  /(we|our team) will (get back|respond|reply) to you/i,
  /\bout of (the )?office\b/i,
  /\bautomatic reply\b|\bauto-?reply\b|\bauto-?response\b/i,
  /recebemos (a |o )?(sua|seu|vossa) (mensagem|e-?mail|solicita[çc][ãa]o|contato)/i,
  /agradecemos (o |pelo |seu |por (entrar em )?)?(seu )?contato/i,
  /(n[úu]mero|n\.?º) (do |de )?(chamado|protocolo|ticket|atendimento)/i,
  /resposta autom[áa]tica|mensagem autom[áa]tica/i,
  /(estou|estarei) (ausente|fora do escrit[óo]rio|de f[ée]rias)/i,
  /hemos recibido (su|tu) (mensaje|correo|solicitud|consulta)/i,
  /gracias por (contactar|contactarnos|su (mensaje|correo|consulta)|escribirnos)/i,
  /respuesta autom[áa]tica|fuera de (la )?oficina/i,
  /(n[úu]mero|n\.?º) de (caso|ticket|incidencia|solicitud)/i,
];

/**
 * Informação operacional no texto novo: verbos de confirmação/cancelamento
 * (não o substantivo — "sua solicitação de reconfirmação" não é evidência),
 * número de confirmação, pagamento, regime, divergência.
 */
const PADROES_OPERACIONAIS = [
  /\b(re)?confirm(ed|ada|ado|adas|ados|amos|o)\b/i,
  /\b(re)?confirmad[ao]s?\b/i,
  /\bcancel(ed|led|ada|ado|adas|ados|amos|ación|amento)\b/i,
  /\b(confirmation|booking|reservation) (number|no\.?|#|code|id)\b/i,
  /\b(n[úu]mero|c[óo]digo) de (confirma[çc][ãa]o|confirmaci[óo]n|reserva)\b/i,
  /\bHCN\b/,
  /\b(paid|payment|pagamento|pago|prepaid|pr[ée]-?pago)\b/i,
  /\b(breakfast|caf[ée] da manh[ãa]|desayuno|meal plan|regime alimentar|all[- ]inclusive|half board|full board|meia pens[ãa]o|pens[ãa]o completa|media pensi[óo]n)\b/i,
  /\b(divergen|discrepan|not found|n[ãa]o (localizad|encontrad)|no (localizad|encontrad))/i,
  /\b(no[- ]show|overbook)/i,
];

/** Assuntos automáticos não cobertos pelo filtro herdado (`automatic-message.ts`). */
const ASSUNTO_AUTOMATICO_EXTRA = /respuesta autom[áa]tica|fuera de (la )?oficina|\bauto-?reply\b|\bausente\b|aus[êe]ncia|ausencia/i;

function presente(valor: string | null | undefined): boolean {
  return valor != null && valor.trim() !== "";
}

export function ehFalhaDeEntrega(m: MensagemParaClassificar): string | null {
  const contentType = (m.cabecalhos.contentType ?? "").toLowerCase();
  if (contentType.includes("multipart/report") && contentType.includes("delivery-status")) return "content-type de devolução";
  if (presente(m.cabecalhos.exchangeNdr) && m.cabecalhos.exchangeNdr!.trim() !== "0") return "cabeçalho NDR do Exchange";
  if (REMETENTE_DEVOLUCAO.test((m.remetente ?? "").trim())) return "remetente de devolução";
  const assunto = (m.assunto ?? "").trim();
  if (ASSUNTO_DEVOLUCAO.some((p) => p.test(assunto))) return "assunto de devolução";
  return null;
}

export function temSinalAutomatico(m: MensagemParaClassificar): boolean {
  return (
    ehMensagemAutomatica({
      assunto: m.assunto,
      remetente: m.remetente,
      cabecalhoAutoSubmitted: m.cabecalhos.autoSubmitted,
      cabecalhoPrecedence: m.cabecalhos.precedence,
    }) ||
    presente(m.cabecalhos.autoReply) ||
    ASSUNTO_AUTOMATICO_EXTRA.test(m.assunto ?? "")
  );
}

export function temPadraoDeAviso(m: MensagemParaClassificar): boolean {
  const texto = `${m.assunto ?? ""}\n${m.textoNovo}`;
  return PADROES_AVISO.some((p) => p.test(texto));
}

export function temInformacaoOperacional(textoNovo: string): boolean {
  if (interpretarRespostaRegex(textoNovo) !== null) return true;
  return PADROES_OPERACIONAIS.some((p) => p.test(textoNovo));
}

export function classificarMensagem(m: MensagemParaClassificar): ClassificacaoMensagem {
  const devolucao = ehFalhaDeEntrega(m);
  if (devolucao) return { classe: "falha_entrega", geradaAutomaticamente: true, motivo: devolucao };

  const automatica = temSinalAutomatico(m);
  if (automatica && temPadraoDeAviso(m)) {
    if (!temInformacaoOperacional(m.textoNovo)) {
      return { classe: "aviso_automatico", geradaAutomaticamente: true, motivo: "sinal automático + padrão de aviso, sem informação operacional" };
    }
    return { classe: "relevante", geradaAutomaticamente: true, motivo: "aviso automático com informação operacional" };
  }
  if (automatica) return { classe: "relevante", geradaAutomaticamente: true, motivo: "sinal automático sem padrão de aviso" };
  return { classe: "relevante", geradaAutomaticamente: false, motivo: "mensagem comum" };
}
