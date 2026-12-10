// M16 (PRD §4.4) — normaliza email_sends/hotel_replies/broker_sends (já
// consolidados por /api/audit/[id], sem recálculo nenhum) em uma única
// linha do tempo cronológica para o histórico completo em PDF. Nunca lê
// `respostas_ambiguas` (ainda não associadas a esta reserva — PRD §7.5).
import { htmlParaTextoCompleto } from "./html-para-texto-completo";
import { removerCitacaoExata } from "./citacao";

export type RespostaHotelHistorico = {
  id: string;
  recebido_em: string;
  created_at?: string | null;
  corpo_texto: string;
  resumo?: string | null;
  metodo_interpretacao?: string | null;
  origem?: "hotel" | "broker" | "indeterminada" | null;
  remetente_email?: string | null;
  remetente_nome?: string | null;
  assunto?: string | null;
  gerada_automaticamente?: boolean | null;
};

export type EnvioEmailHistorico = {
  id: string;
  tipo: string;
  status: string;
  destinatario: string;
  assunto: string;
  corpo_html?: string | null;
  created_at: string;
  erro_detalhe?: string | null;
  hotel_replies?: RespostaHotelHistorico[] | null;
};

export type EnvioBrokerHistorico = {
  id: string;
  status: string;
  destinatario: string;
  assunto: string;
  corpo_html?: string | null;
  created_at: string;
  erro_detalhe?: string | null;
};

export type TipoEvento =
  | "envio_hotel"
  | "cobranca"
  | "resposta_manual_hotel"
  | "resposta_hotel"
  | "resposta_broker"
  | "encaminhamento_broker"
  | "aviso_automatico"
  | "falha_entrega";

export type EventoHistorico = {
  sequencial: number;
  dataHoraIso: string;
  tipo: TipoEvento;
  rotulo: string;
  direcao: "enviada" | "recebida";
  remetente: string;
  destinatario: string;
  assunto: string | null;
  conteudo: string;
  entregue: boolean;
  detalheFalha: string | null;
  origemRegistrada: "hotel" | "broker" | "indeterminada" | "nao_registrada" | null;
  referenciaCitacaoSequencial: number | null;
};

const SNOW = "Snow Operadora";

const ROTULO_TIPO_ENVIO: Record<string, { tipo: TipoEvento; rotulo: string }> = {
  reconfirmacao_inicial: { tipo: "envio_hotel", rotulo: "Solicitação inicial de reconfirmação" },
  reenvio: { tipo: "envio_hotel", rotulo: "Reenvio ao hotel" },
  cobranca: { tipo: "cobranca", rotulo: "Cobrança automática" },
  resposta_manual: { tipo: "resposta_manual_hotel", rotulo: "Comunicação manual (Snow → hotel)" },
};

type Bruto = {
  dataHoraIso: string;
  tipo: TipoEvento;
  rotulo: string;
  direcao: "enviada" | "recebida";
  remetente: string;
  destinatario: string;
  assunto: string | null;
  conteudo: string;
  entregue: boolean;
  detalheFalha: string | null;
  origemRegistrada: EventoHistorico["origemRegistrada"];
  /** Só para eventos de saída com corpo HTML — aplica dedupe de citação antes de fechar o evento. */
  precisaDedupeCitacao?: boolean;
};

function montarEventoEnvio(envio: EnvioEmailHistorico): Bruto {
  const mapeado = ROTULO_TIPO_ENVIO[envio.tipo] ?? { tipo: "envio_hotel" as TipoEvento, rotulo: envio.tipo };
  const entregue = envio.status === "enviado";
  return {
    dataHoraIso: envio.created_at,
    tipo: mapeado.tipo,
    rotulo: mapeado.rotulo,
    direcao: "enviada",
    remetente: SNOW,
    destinatario: envio.destinatario,
    assunto: envio.assunto,
    conteudo: htmlParaTextoCompleto(envio.corpo_html),
    entregue,
    detalheFalha: entregue ? null : envio.erro_detalhe ?? `Status: ${envio.status}`,
    origemRegistrada: null,
    precisaDedupeCitacao: true,
  };
}

function montarEventoEncaminhamentoBroker(envioBroker: EnvioBrokerHistorico): Bruto {
  const entregue = envioBroker.status === "enviado";
  return {
    dataHoraIso: envioBroker.created_at,
    tipo: "encaminhamento_broker",
    rotulo: "Encaminhamento ao broker",
    direcao: "enviada",
    remetente: SNOW,
    destinatario: envioBroker.destinatario,
    assunto: envioBroker.assunto,
    conteudo: htmlParaTextoCompleto(envioBroker.corpo_html),
    entregue,
    detalheFalha: entregue ? null : envioBroker.erro_detalhe ?? `Status: ${envioBroker.status}`,
    origemRegistrada: null,
    precisaDedupeCitacao: true,
  };
}

function descreverRemetenteResposta(resposta: RespostaHotelHistorico): {
  remetente: string;
  origemRegistrada: EventoHistorico["origemRegistrada"];
} {
  if (resposta.remetente_email) {
    return {
      remetente: resposta.remetente_nome ? `${resposta.remetente_nome} <${resposta.remetente_email}>` : resposta.remetente_email,
      origemRegistrada: resposta.origem ?? "indeterminada",
    };
  }
  // M14 introduziu remetente_email/origem — registro sem nenhum dos dois é
  // anterior a esse milestone (PRD §7.4: "origem não registrada").
  return { remetente: "Origem não registrada (mensagem anterior ao M14)", origemRegistrada: "nao_registrada" };
}

function montarEventoResposta(resposta: RespostaHotelHistorico): Bruto {
  const { remetente, origemRegistrada } = descreverRemetenteResposta(resposta);
  let tipo: TipoEvento = "resposta_hotel";
  let rotulo = "Resposta do hotel";
  if (resposta.metodo_interpretacao === "falha_entrega") {
    tipo = "falha_entrega";
    rotulo = "Falha de entrega (devolução)";
  } else if (resposta.metodo_interpretacao === "aviso_automatico") {
    tipo = "aviso_automatico";
    rotulo = "Aviso automático (sem conteúdo operacional)";
  } else if (resposta.origem === "broker") {
    tipo = "resposta_broker";
    rotulo = resposta.gerada_automaticamente ? "Resposta automática do broker" : "Resposta do broker";
  } else if (resposta.gerada_automaticamente) {
    rotulo = "Confirmação automática do fornecedor";
  }

  return {
    dataHoraIso: resposta.recebido_em ?? resposta.created_at ?? new Date(0).toISOString(),
    tipo,
    rotulo,
    direcao: "recebida",
    remetente,
    destinatario: SNOW,
    assunto: resposta.assunto ?? null,
    // corpo_texto já foi limpo/estruturado na captura (M15.1) — exibido
    // verbatim, sem reinterpretar (PRD RF08.1).
    conteudo: resposta.corpo_texto ?? "",
    entregue: true,
    detalheFalha: null,
    origemRegistrada,
  };
}

/**
 * Monta a linha do tempo única e cronológica da reserva (PRD §4.4/§7).
 * `hotel_replies` só existe aninhada em `envios` (FK `email_send_id`, o
 * envio ao hotel vigente no recebimento — M15.1): mesmo uma resposta de
 * origem broker aparece ali, nunca em `enviosBroker`, então não há caminho
 * de duplicação entre os dois arrays nesta função. Defensivamente, ainda
 * assim descartamos qualquer `hotel_replies.id` repetido.
 */
export function montarHistoricoComunicacoes(
  envios: EnvioEmailHistorico[],
  enviosBroker: EnvioBrokerHistorico[]
): EventoHistorico[] {
  const brutos: Bruto[] = [];

  for (const envio of envios) {
    brutos.push(montarEventoEnvio(envio));
  }
  for (const envioBroker of enviosBroker) {
    brutos.push(montarEventoEncaminhamentoBroker(envioBroker));
  }

  const idsRespostaVistos = new Set<string>();
  for (const envio of envios) {
    for (const resposta of envio.hotel_replies ?? []) {
      if (idsRespostaVistos.has(resposta.id)) continue;
      idsRespostaVistos.add(resposta.id);
      brutos.push(montarEventoResposta(resposta));
    }
  }

  brutos.sort((a, b) => a.dataHoraIso.localeCompare(b.dataHoraIso));

  const eventos: EventoHistorico[] = [];
  const mensagensExibidas: { sequencial: number; texto: string }[] = [];

  brutos.forEach((bruto, indice) => {
    const sequencial = indice + 1;
    let conteudo = bruto.conteudo;
    let referenciaCitacaoSequencial: number | null = null;

    if (bruto.precisaDedupeCitacao && conteudo.trim().length > 0) {
      const resultado = removerCitacaoExata(conteudo, mensagensExibidas);
      conteudo = resultado.texto;
      referenciaCitacaoSequencial = resultado.referenciaSequencial;
    }

    eventos.push({
      sequencial,
      dataHoraIso: bruto.dataHoraIso,
      tipo: bruto.tipo,
      rotulo: bruto.rotulo,
      direcao: bruto.direcao,
      remetente: bruto.remetente,
      destinatario: bruto.destinatario,
      assunto: bruto.assunto,
      conteudo,
      entregue: bruto.entregue,
      detalheFalha: bruto.detalheFalha,
      origemRegistrada: bruto.origemRegistrada,
      referenciaCitacaoSequencial,
    });

    if (bruto.conteudo.trim().length > 0) {
      mensagensExibidas.push({ sequencial, texto: bruto.conteudo });
    }
  });

  return eventos;
}
