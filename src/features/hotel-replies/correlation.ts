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
  criterioDeCorrespondencia,
  mensagemEPosterior,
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

const ehForte = (criterio: CriterioCorrespondencia) => criterio !== "assunto";

/** Decide a qual reserva a mensagem pertence (ou se é ambígua). Puro. */
export function resolverCandidatas(candidatas: readonly Candidata[]): ResolucaoDeMensagem {
  const unicas = deduplicar(candidatas);
  const reservas = [...new Set(unicas.map((c) => c.reservationId))];
  const reservasFortes = [...new Set(unicas.filter((c) => ehForte(c.criterio)).map((c) => c.reservationId))];

  const associar = (reservationId: string): ResolucaoDeMensagem => ({
    tipo: "associada",
    reservationId,
    correspondencias: unicas
      .filter((c) => c.reservationId === reservationId)
      .map((c) => ({ origem: c.origem, criterio: c.criterio, brokerSendId: c.brokerSendId })),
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
    const chave = [c.reservationId, c.origem, c.emailSendId ?? "", c.brokerSendId ?? "", c.criterio].join("|");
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
