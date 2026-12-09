// Confirmação da importação (M15). Reprocessa o arquivo pelo mesmo pipeline
// do preview e grava cada reserva nova pela RPC atômica
// `reconfirmacao.importar_reserva`. Regras:
// - só grupos classificados `nova` são enviados à RPC — e a RPC decide de
//   novo, sob lock (a classificação pode ter mudado desde o preview);
// - e-mail só quando a RPC devolve `criada: true`; erro da RPC = nada
//   gravado, nada enviado;
// - hotel sem match continua sendo criado via Tavily (regra inalterada; uma
//   chamada por nome de hotel novo distinto no upload).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import { reservaParaEnvio } from "@/features/email-sends/dto";
import { enviarReconfirmacaoInicial } from "@/features/email-sends/send";
import { escolherEmailElegivel } from "@/features/hotels/contact-eligibility";
import { criarHotelComEnriquecimentoTavily } from "@/features/hotels/enrich";
import { buscarHoteisParaMatch } from "@/features/hotels/queries";
import { encontrarMelhorMatch } from "@/features/hotels/match";
import { carregarReserva } from "./load";
import { normalizarTexto } from "./normalize";
import { payloadAcomodacoes, payloadReserva, prepararImportacao, type GrupoImportacao } from "./import-pipeline";

type TypedClient = SupabaseClient<Database>;

export type ItemRelatorioImportacao = {
  localizador: string;
  hotelNome: string;
  sucesso: boolean;
  motivo?: string;
};

export type ResultadoConfirmacao =
  | {
      ok: true;
      importadas: number;
      puladas: number;
      invalidas: number;
      enviadas: number;
      semHotelOuEmail: number;
      comErroDeEnvio: number;
      comErroDeGravacao: number;
      relatorioEnvios: ItemRelatorioImportacao[];
    }
  | { ok: false; status: 422 | 500; erro: string; colunasFaltantes?: string[]; colunasEncontradas?: string[] };

type RespostaImportarReserva = { criada: boolean; motivo?: "legado" | "assinatura"; reservation_id: string | null };

async function resolverHoteisNovos(supabase: TypedClient, grupos: GrupoImportacao[]): Promise<Map<string, string>> {
  // Re-resolve contra o estado ATUAL do banco (nunca contra o preview): um
  // hotel criado por outra importação nesse meio-tempo é reaproveitado.
  const hotelIdPorNome = new Map<string, string>();
  const semHotel = grupos.filter((grupo) => !grupo.hotelId);
  if (semHotel.length === 0) return hotelIdPorNome;

  const hoteisAtuais = await buscarHoteisParaMatch(supabase);
  for (const grupo of semHotel) {
    const chave = normalizarTexto(grupo.hotelNome) ?? grupo.hotelNome;
    if (hotelIdPorNome.has(chave)) continue;
    const match = encontrarMelhorMatch(grupo.hotelNome, hoteisAtuais);
    if (match.hotelId) {
      hotelIdPorNome.set(chave, match.hotelId);
      continue;
    }
    const { hotelId } = await criarHotelComEnriquecimentoTavily(supabase, grupo.hotelNome);
    hotelIdPorNome.set(chave, hotelId);
    // Variação de grafia do mesmo hotel novo no mesmo upload reusa este.
    hoteisAtuais.push({ id: hotelId, nome: grupo.hotelNome, nomesAlternativos: [] });
  }
  return hotelIdPorNome;
}

export async function confirmarImportacao(
  supabase: TypedClient,
  params: { buffer: ArrayBuffer | Buffer; arquivoNome: string; userId: string }
): Promise<ResultadoConfirmacao> {
  const preparacao = await prepararImportacao(supabase, params.buffer);
  if (!preparacao.ok) return preparacao;

  const novas = preparacao.grupos.filter((grupo) => grupo.classificacao === "nova");
  const invalidas = preparacao.grupos.filter((grupo) => grupo.classificacao === "invalida").length;
  let puladas = preparacao.grupos.length - novas.length - invalidas;

  const relatorioEnvios: ItemRelatorioImportacao[] = [];
  let importadas = 0;
  let enviadas = 0;
  let semHotelOuEmail = 0;
  let comErroDeEnvio = 0;
  let comErroDeGravacao = 0;

  let hotelIdPorNome: Map<string, string>;
  try {
    hotelIdPorNome = await resolverHoteisNovos(supabase, novas);
  } catch {
    return { ok: false, status: 500, erro: "Falha ao cadastrar hotéis novos — nenhuma reserva foi gravada." };
  }

  for (const grupo of novas) {
    const hotelId = grupo.hotelId ?? hotelIdPorNome.get(normalizarTexto(grupo.hotelNome) ?? grupo.hotelNome) ?? null;
    if (!hotelId) {
      comErroDeGravacao += 1;
      relatorioEnvios.push({ localizador: grupo.localizador, hotelNome: grupo.hotelNome, sucesso: false, motivo: "Hotel não resolvido — reserva não gravada." });
      continue;
    }

    const { data, error } = await supabase.schema("reconfirmacao").rpc("importar_reserva", {
      p_reserva: payloadReserva(grupo, hotelId, params.arquivoNome) as unknown as Json,
      p_acomodacoes: payloadAcomodacoes(grupo) as unknown as Json,
    });
    if (error || !data) {
      comErroDeGravacao += 1;
      relatorioEnvios.push({
        localizador: grupo.localizador,
        hotelNome: grupo.hotelNome,
        sucesso: false,
        motivo: "Falha ao gravar a reserva — nada foi gravado nem enviado.",
      });
      continue;
    }

    const resposta = data as unknown as RespostaImportarReserva;
    if (!resposta.criada || !resposta.reservation_id) {
      // Outra importação (duplo clique, outra aba, outro consultor) gravou
      // a mesma reserva entre o preview e agora — não reenvia.
      puladas += 1;
      relatorioEnvios.push({
        localizador: grupo.localizador,
        hotelNome: grupo.hotelNome,
        sucesso: false,
        motivo: "Reserva já existente — não foi gravada de novo nem reenviada.",
      });
      continue;
    }
    importadas += 1;

    const resultadoEnvio = await enviarParaReservaCriada(supabase, resposta.reservation_id, params.userId);
    if (resultadoEnvio.tipo === "enviada") enviadas += 1;
    if (resultadoEnvio.tipo === "sem_email") semHotelOuEmail += 1;
    if (resultadoEnvio.tipo === "erro") comErroDeEnvio += 1;
    relatorioEnvios.push({
      localizador: grupo.localizador,
      hotelNome: resultadoEnvio.hotelNome ?? grupo.hotelNome,
      sucesso: resultadoEnvio.tipo === "enviada",
      ...(resultadoEnvio.motivo ? { motivo: resultadoEnvio.motivo } : {}),
    });
  }

  return {
    ok: true,
    importadas,
    puladas,
    invalidas,
    enviadas,
    semHotelOuEmail,
    comErroDeEnvio,
    comErroDeGravacao,
    relatorioEnvios,
  };
}

async function enviarParaReservaCriada(
  supabase: TypedClient,
  reservationId: string,
  userId: string
): Promise<{ tipo: "enviada" | "sem_email" | "erro"; hotelNome?: string; motivo?: string }> {
  const reserva = await carregarReserva(supabase, reservationId).catch(() => null);
  if (!reserva || !reserva.hotelId) {
    return { tipo: "erro", motivo: "Reserva gravada, mas não foi possível carregá-la para o envio — envie pelo detalhe da reserva." };
  }

  const { data: hotel, error: erroHotel } = await supabase
    .schema("reconfirmacao")
    .from("hotels")
    .select("nome, pais, hotel_emails(email, confiabilidade)")
    .eq("id", reserva.hotelId)
    .single();

  // Envio automático aceita e-mail confirmado ou sugerido pelo Tavily
  // (decisão de 2026-10-26); nunca `obsoleto` (M14 RF02).
  const emailHotel = escolherEmailElegivel(hotel?.hotel_emails ?? [], { aceitarSugerido: true });
  if (erroHotel || !hotel || !emailHotel) {
    return {
      tipo: "sem_email",
      hotelNome: hotel?.nome,
      motivo:
        "Hotel sem nenhum e-mail de contato elegível (ausente ou obsoleto) — reserva gravada, e-mail não enviado (insira o e-mail no detalhe da reserva ou em /hoteis).",
    };
  }

  const resultado = await enviarReconfirmacaoInicial(
    supabase,
    reservaParaEnvio(reserva, { nome: hotel.nome, pais: hotel.pais }, emailHotel.email),
    userId
  );
  return resultado.sucesso
    ? { tipo: "enviada", hotelNome: hotel.nome }
    : { tipo: "erro", hotelNome: hotel.nome, motivo: resultado.erro };
}
