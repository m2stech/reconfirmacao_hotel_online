// M15 — correlação de uma mensagem recebida com as reservas, considerando
// TODOS os envios bem-sucedidos (hotel e broker) de todas as reservas — não
// só as do lote em processamento. Antes do M15, a primeira reserva
// processada "ficava" com a mensagem e as demais a descartavam em silêncio;
// com reservas distintas que compartilham hotel + localizador (e o assunto,
// que não muda — decisão do responsável), isso associaria respostas à
// reserva errada.
//
// Regras (decisão do responsável):
// - vínculo forte (conversationId ou In-Reply-To/References) com UMA única
//   reserva → é dela (mesmo que outras casem só por assunto);
// - vínculo forte com mais de uma reserva → ambígua;
// - só assunto: uma única reserva candidata → é dela; mais de uma → ambígua;
// - o remetente NUNCA desempata entre reservas (só entre hotel/broker dentro
//   da mesma reserva — origin.ts);
// - ambígua: não é associada a nenhuma reserva, não chama IA; é registrada em
//   `respostas_ambiguas` e notificada uma única vez.
//
// As regras de correspondência (incl. normalização do assunto) são as MESMAS
// da leitura (`@/lib/graph/correspondencia`).

import {
  compararInstantes,
  criterioDeCorrespondencia,
  dominioCompativel,
  dominioDoEmail,
  localizarCodigoExterno,
  mensagemEPosterior,
  normalizarAssuntoRecebido,
  type CriterioCorrespondencia,
  type EnvioParaBuscaDeResposta,
  type MensagemGraph,
} from "@/lib/graph/correspondencia";
import type { CorrespondenciaDeMensagem } from "./origin";

/** Um envio bem-sucedido (hotel ou broker) de qualquer reserva. */
export type EnvioIndexado = EnvioParaBuscaDeResposta & {
  reservationId: string;
  /** `email_sends.id` quando `origem = 'hotel'`. */
  emailSendId: string | null;
  /** Período da reserva, só para a notificação de ambiguidade. */
  dataCheckin?: string | null;
  dataCheckout?: string | null;
};

export type Candidata = {
  reservationId: string;
  localizador: string;
  emailSendId: string | null;
  brokerSendId: string | null;
  origem: "hotel" | "broker";
  criterio: CriterioCorrespondencia;
  /**
   * M15.1 — só para `localizador_externo`: código no assunto (forte) ou só
   * no texto novo do corpo (fraco). Os demais critérios têm força fixa.
   */
  forte?: boolean;
  dataCheckin?: string | null;
  dataCheckout?: string | null;
};

export function chaveDoEnvio(envio: { origem: "hotel" | "broker"; emailSendId?: string | null; brokerSendId?: string | null }): string {
  return envio.origem === "broker" ? `broker:${envio.brokerSendId ?? ""}` : `email:${envio.emailSendId ?? ""}`;
}

/**
 * Candidatas de uma mensagem no índice de envios, com as mesmas regras da
 * leitura (`criterioDeCorrespondencia`, mensagem posterior ao envio, não é o
 * próprio envio). `ignorar` = chaves de envios já avaliados na busca.
 */
export function candidatasNoIndice(
  mensagem: MensagemGraph,
  indice: readonly EnvioIndexado[],
  ignorar: ReadonlySet<string> = new Set()
): Candidata[] {
  const candidatas: Candidata[] = [];
  for (const envio of indice) {
    if (ignorar.has(chaveDoEnvio(envio))) continue;
    if (mensagem.id === envio.graphMessageId) continue;
    if (mensagem.internetMessageId && mensagem.internetMessageId === envio.internetMessageId) continue;
    if (!mensagemEPosterior(mensagem, envio)) continue;
    const criterio = criterioDeCorrespondencia(mensagem, envio);
    if (!criterio) continue;
    candidatas.push({
      reservationId: envio.reservationId,
      localizador: envio.localizador,
      emailSendId: envio.emailSendId,
      brokerSendId: envio.brokerSendId ?? null,
      origem: envio.origem,
      criterio,
      dataCheckin: envio.dataCheckin ?? null,
      dataCheckout: envio.dataCheckout ?? null,
    });
  }
  return candidatas;
}

export type ResolucaoDeMensagem =
  | { tipo: "associada"; reservationId: string; correspondencias: CorrespondenciaDeMensagem[] }
  | { tipo: "ambigua"; candidatas: Candidata[] }
  | { tipo: "nenhuma" };

/** Força do vínculo: conversa/cabeçalho fortes; assunto fraco; localizador externo conforme onde apareceu. */
export function ehVinculoForte(c: Pick<Candidata, "criterio" | "forte">): boolean {
  if (c.criterio === "localizador_externo") return c.forte === true;
  return c.criterio !== "assunto";
}

/** Decide a qual reserva a mensagem pertence (ou se é ambígua). Puro. */
export function resolverCandidatas(candidatas: readonly Candidata[]): ResolucaoDeMensagem {
  const unicas = deduplicar(candidatas);
  const reservas = [...new Set(unicas.map((c) => c.reservationId))];
  const reservasFortes = [...new Set(unicas.filter((c) => ehVinculoForte(c)).map((c) => c.reservationId))];

  const associar = (reservationId: string): ResolucaoDeMensagem => ({
    tipo: "associada",
    reservationId,
    correspondencias: unicas
      .filter((c) => c.reservationId === reservationId)
      .map((c) => ({ origem: c.origem, criterio: c.criterio, brokerSendId: c.brokerSendId, forte: ehVinculoForte(c) })),
  });

  if (reservasFortes.length === 1) return associar(reservasFortes[0]);
  if (reservasFortes.length > 1) return { tipo: "ambigua", candidatas: unicas };
  if (reservas.length === 1) return associar(reservas[0]);
  if (reservas.length > 1) return { tipo: "ambigua", candidatas: unicas };
  return { tipo: "nenhuma" };
}

function deduplicar(candidatas: readonly Candidata[]): Candidata[] {
  const vistas = new Set<string>();
  const resultado: Candidata[] = [];
  for (const c of candidatas) {
    const chave = [c.reservationId, c.origem, c.emailSendId ?? "", c.brokerSendId ?? "", c.criterio, c.forte ? "f" : ""].join("|");
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    resultado.push(c);
  }
  return resultado;
}

function formatarData(iso: string | null | undefined): string {
  if (!iso) return "?";
  const [ano, mes, dia] = iso.split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : iso;
}

/** "LOC (dd/mm/aaaa–dd/mm/aaaa)" de cada reserva candidata, sem repetição. */
export function descreverCandidatas(candidatas: readonly Candidata[]): string[] {
  const porReserva = new Map<string, Candidata>();
  for (const c of candidatas) if (!porReserva.has(c.reservationId)) porReserva.set(c.reservationId, c);
  return [...porReserva.values()].map((c) =>
    c.dataCheckin || c.dataCheckout ? `${c.localizador} (${formatarData(c.dataCheckin)}–${formatarData(c.dataCheckout)})` : c.localizador
  );
}

// ---------------------------------------------------------------------------
// M15.1 — localizador externo, janela de monitoramento e envio vigente
// ---------------------------------------------------------------------------

/** Envio bem-sucedido ao broker, com os domínios dos quais o broker responde. */
export type EnvioBrokerIndexado = {
  brokerSendId: string;
  brokerId: string | null;
  dataEnvio: string;
  /** brokers.dominios_resposta ∪ domínio de brokers.email ∪ domínio do destinatário deste envio. */
  dominiosAutorizados: string[];
};

/** Reserva no índice do localizador externo. */
export type ReservaComLocalizadorExterno = {
  reservationId: string;
  localizador: string;
  dataCheckin: string | null;
  dataCheckout: string | null;
  /** Códigos já extraídos (`extrairLocalizadoresExternos`, minúsculos). */
  codigosExternos: string[];
  enviosBroker: EnvioBrokerIndexado[];
};

export type IndicioDominioNaoReconhecido = {
  reservationId: string;
  localizador: string;
  brokerSendId: string;
  brokerId: string | null;
  codigo: string;
  ondeApareceu: "assunto" | "corpo";
  dominioRemetente: string | null;
  dataCheckin: string | null;
  dataCheckout: string | null;
};

function recebidoEmMs(mensagem: Pick<MensagemGraph, "receivedDateTime">): number {
  return mensagem.receivedDateTime ? Date.parse(mensagem.receivedDateTime) : NaN;
}

/**
 * Candidatas por localizador externo (PRD M15.1 §5.2). Exige, para cada
 * reserva: código (token completo) no assunto ou no texto NOVO do corpo;
 * envio bem-sucedido ao broker anterior à mensagem (o envio compatível é o
 * último anterior a ela); domínio do remetente autorizado para o broker.
 * Quando SÓ o domínio falha, devolve um indício `dominioNaoReconhecido`
 * (vira ambígua com motivo próprio — nunca associação automática).
 * Código de mais de uma reserva gera candidatas para todas (ambígua pelas
 * regras do M15). Ocorrência só no histórico citado não conta: `textoNovo`
 * já vem sem ele.
 */
export function candidatasPorLocalizadorExterno(
  mensagem: Pick<MensagemGraph, "subject" | "receivedDateTime" | "remetente">,
  textoNovo: string,
  reservas: readonly ReservaComLocalizadorExterno[]
): { candidatas: Candidata[]; dominioNaoReconhecido: IndicioDominioNaoReconhecido[] } {
  const candidatas: Candidata[] = [];
  const dominioNaoReconhecido: IndicioDominioNaoReconhecido[] = [];
  const assunto = normalizarAssuntoRecebido(mensagem.subject);
  const recebido = recebidoEmMs(mensagem);
  const dominioRemetente = dominioDoEmail(mensagem.remetente);

  for (const reserva of reservas) {
    let melhor: { codigo: string; onde: "assunto" | "corpo" } | null = null;
    for (const codigo of reserva.codigosExternos) {
      const onde = localizarCodigoExterno(codigo, assunto, textoNovo);
      if (onde === "assunto") {
        melhor = { codigo, onde };
        break;
      }
      if (onde === "corpo" && !melhor) melhor = { codigo, onde };
    }
    if (!melhor) continue;

    const anteriores = reserva.enviosBroker
      .filter((e) => Number.isNaN(recebido) || Date.parse(e.dataEnvio) <= recebido)
      .sort((a, b) => compararInstantes(a.dataEnvio, b.dataEnvio));
    const compativel = anteriores[anteriores.length - 1];
    if (!compativel) continue;

    if (!dominioCompativel(dominioRemetente, compativel.dominiosAutorizados)) {
      dominioNaoReconhecido.push({
        reservationId: reserva.reservationId,
        localizador: reserva.localizador,
        brokerSendId: compativel.brokerSendId,
        brokerId: compativel.brokerId,
        codigo: melhor.codigo,
        ondeApareceu: melhor.onde,
        dominioRemetente,
        dataCheckin: reserva.dataCheckin,
        dataCheckout: reserva.dataCheckout,
      });
      continue;
    }

    candidatas.push({
      reservationId: reserva.reservationId,
      localizador: reserva.localizador,
      emailSendId: null,
      brokerSendId: compativel.brokerSendId,
      origem: "broker",
      criterio: "localizador_externo",
      forte: melhor.onde === "assunto",
      dataCheckin: reserva.dataCheckin,
      dataCheckout: reserva.dataCheckout,
    });
  }
  return { candidatas, dominioNaoReconhecido };
}

/** Janela de monitoramento após o check-out (PRD M15.1 RF05). */
export const DIAS_APOS_CHECKOUT = 7;
/** Sem check-out: janela a partir do último envio bem-sucedido anterior à mensagem. */
export const DIAS_SEM_CHECKOUT = 45;
const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * A mensagem está dentro do período de monitoramento da reserva? Relativo à
 * data de RECEBIMENTO (permite recuperar depois o que chegou no período) e
 * independente de status. Exige ao menos um envio bem-sucedido anterior.
 */
export function dentroDaJanela(
  reserva: { dataCheckout: string | null; datasEnviosSucesso: readonly string[] },
  recebidoEm: string
): boolean {
  const recebido = Date.parse(recebidoEm);
  if (Number.isNaN(recebido)) return false;
  const anteriores = reserva.datasEnviosSucesso.map((d) => Date.parse(d)).filter((d) => !Number.isNaN(d) && d <= recebido);
  if (anteriores.length === 0) return false;
  if (reserva.dataCheckout) {
    const checkout = Date.parse(`${reserva.dataCheckout.slice(0, 10)}T23:59:59.999Z`);
    if (!Number.isNaN(checkout)) return recebido <= checkout + DIAS_APOS_CHECKOUT * DIA_MS;
  }
  return recebido <= Math.max(...anteriores) + DIAS_SEM_CHECKOUT * DIA_MS;
}

/**
 * Envio ao hotel VIGENTE no recebimento: o último bem-sucedido com
 * created_at <= recebido_em, de qualquer tipo (inclusive cobrança). Uma
 * resposta antiga nunca é atribuída a um envio posterior à sua chegada.
 */
export function envioVigente<T extends { id: string; dataEnvio: string }>(enviosHotelSucesso: readonly T[], recebidoEm: string): T | null {
  const recebido = Date.parse(recebidoEm);
  let vigente: T | null = null;
  for (const envio of enviosHotelSucesso) {
    const enviado = Date.parse(envio.dataEnvio);
    if (Number.isNaN(enviado) || (!Number.isNaN(recebido) && enviado > recebido)) continue;
    if (!vigente || enviado >= Date.parse(vigente.dataEnvio)) vigente = envio;
  }
  return vigente;
}
