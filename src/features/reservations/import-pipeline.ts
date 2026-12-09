// Pipeline de importação do M15 — MESMA função para o preview e para a
// confirmação (que reprocessa o arquivo no servidor, nunca confia em JSON do
// navegador). Ordem: parse por linha → resolve hotel (regra atual de
// matching) → agrupa pela chave do M15 → classifica no banco
// (`reconfirmacao.classificar_reservas`, fonte única de normalização,
// assinatura e regra de legado).
//
// Chave de agrupamento (decisão de produto do M15):
//   Agência + Hotel + Localizador + Check-in + Check-out + Fornecedor
// O agrupamento usa `normalizarTexto`, espelho exato da normalização SQL
// (vetores compartilhados), para que linhas que o banco considera iguais
// caiam no mesmo grupo. Mesmo assim, a decisão final é do banco: a
// assinatura e a deduplicação são calculadas lá.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import { buscarHoteisParaMatch, resolverHotelPorNome } from "@/features/hotels/queries";
import { normalizarTexto } from "./normalize";
import { parseRoomingList, type HospedeDaLinha, type LinhaRoomingList } from "./parse-rooming-list";

type TypedClient = SupabaseClient<Database>;

export type ClassificacaoImportacao = "nova" | "duplicada" | "duplicada_legado" | "invalida";

export type AcomodacaoImportacao = {
  ordem: number;
  localizadorExterno: string | null;
  categoria: string | null;
  regimeAlimentar: string | null;
  hospedes: HospedeDaLinha[];
  quantidadeHabitacoes: number;
  adultos: number | null;
  criancas: number | null;
  bebes: number | null;
  numeroLinha: number;
};

export type GrupoImportacao = {
  chave: string;
  hotelNome: string;
  hotelId: string | null;
  hotelMatchConfianca: number;
  localizador: string;
  agencia: string | null;
  fornecedor: string | null;
  dataCheckin: string | null;
  dataCheckout: string | null;
  acomodacoes: AcomodacaoImportacao[];
  /** Soma de Habs — quartos efetivos (≠ número de registros de acomodação). */
  quantidadeQuartos: number;
  avisos: string[];
  classificacao: ClassificacaoImportacao;
  motivo: string | null;
  reservaExistenteId: string | null;
  /** Já existe reserva do mesmo hotel+localizador com outros dados (informativo). */
  mesmoLocalizadorOutrosDados: boolean;
  assinatura: string | null;
};

export type ResultadoPreparacao =
  | { ok: true; grupos: GrupoImportacao[]; avisosGerais: string[] }
  | { ok: false; status: 422 | 500; erro: string; colunasFaltantes?: string[]; colunasEncontradas?: string[] };

/** Payload `p_reserva` das funções SQL (snake_case, mesmo contrato da migration). */
export function payloadReserva(grupo: GrupoImportacao, hotelId: string | null, arquivoNome: string | null) {
  return {
    hotel_id: hotelId,
    localizador: grupo.localizador,
    agencia: grupo.agencia,
    fornecedor: grupo.fornecedor,
    data_checkin: grupo.dataCheckin,
    data_checkout: grupo.dataCheckout,
    roomlist_arquivo: arquivoNome,
  };
}

/** Payload `p_acomodacoes` das funções SQL. */
export function payloadAcomodacoes(grupo: GrupoImportacao) {
  return grupo.acomodacoes.map((acomodacao) => ({
    ordem: acomodacao.ordem,
    localizador_externo: acomodacao.localizadorExterno,
    categoria: acomodacao.categoria,
    regime_alimentar: acomodacao.regimeAlimentar,
    hospedes: acomodacao.hospedes.map((hospede) => ({ nome: hospede.nome, titular: hospede.titular })),
    quantidade_habitacoes: acomodacao.quantidadeHabitacoes,
    adultos: acomodacao.adultos,
    criancas: acomodacao.criancas,
    bebes: acomodacao.bebes,
  }));
}

function chaveDoGrupo(linha: LinhaRoomingList, hotelId: string | null): string {
  return JSON.stringify([
    normalizarTexto(linha.agencia),
    hotelId ?? `nome:${normalizarTexto(linha.hotelNome)}`,
    normalizarTexto(linha.localizador),
    linha.dataCheckin,
    linha.dataCheckout,
    normalizarTexto(linha.fornecedor),
  ]);
}

/**
 * Agrupa as linhas em reservas consolidadas. Puro (sem banco) — testado
 * isoladamente. Linha inválida vira um grupo próprio `invalida`.
 */
export function agruparLinhas(
  linhas: LinhaRoomingList[],
  hotelPorNome: Map<string, { hotelId: string | null; confianca: number }>
): GrupoImportacao[] {
  const grupos = new Map<string, GrupoImportacao>();
  const resultado: GrupoImportacao[] = [];

  for (const linha of linhas) {
    if (linha.invalida || !linha.hotelNome) {
      resultado.push({
        chave: `invalida:${linha.numeroLinha}`,
        hotelNome: linha.hotelNome ?? "",
        hotelId: null,
        hotelMatchConfianca: 0,
        localizador: linha.localizador,
        agencia: linha.agencia,
        fornecedor: linha.fornecedor,
        dataCheckin: linha.dataCheckin,
        dataCheckout: linha.dataCheckout,
        acomodacoes: [],
        quantidadeQuartos: 0,
        avisos: linha.avisos.map((aviso) => `Linha ${linha.numeroLinha}: ${aviso}`),
        classificacao: "invalida",
        motivo: `Linha ${linha.numeroLinha}: ${linha.invalida ?? "linha inválida"}`,
        reservaExistenteId: null,
        mesmoLocalizadorOutrosDados: false,
        assinatura: null,
      });
      continue;
    }

    const match = hotelPorNome.get(linha.hotelNome) ?? { hotelId: null, confianca: 0 };
    const chave = chaveDoGrupo(linha, match.hotelId);
    let grupo = grupos.get(chave);
    if (!grupo) {
      grupo = {
        chave,
        hotelNome: linha.hotelNome,
        hotelId: match.hotelId,
        hotelMatchConfianca: match.confianca,
        localizador: linha.localizador,
        agencia: linha.agencia,
        fornecedor: linha.fornecedor,
        dataCheckin: linha.dataCheckin,
        dataCheckout: linha.dataCheckout,
        acomodacoes: [],
        quantidadeQuartos: 0,
        avisos: [],
        classificacao: "nova",
        motivo: null,
        reservaExistenteId: null,
        mesmoLocalizadorOutrosDados: false,
        assinatura: null,
      };
      grupos.set(chave, grupo);
      resultado.push(grupo);
    }

    grupo.acomodacoes.push({
      ordem: grupo.acomodacoes.length + 1,
      localizadorExterno: linha.localizadorExterno,
      categoria: linha.categoria,
      regimeAlimentar: linha.regimeAlimentar,
      hospedes: linha.hospedes,
      quantidadeHabitacoes: linha.quantidadeHabitacoes,
      adultos: linha.adultos,
      criancas: linha.criancas,
      bebes: linha.bebes,
      numeroLinha: linha.numeroLinha,
    });
    grupo.quantidadeQuartos += linha.quantidadeHabitacoes;
    grupo.avisos.push(...linha.avisos.map((aviso) => `Linha ${linha.numeroLinha}: ${aviso}`));
  }

  return resultado;
}

type ResultadoClassificacaoSql = {
  chave: string;
  assinatura: string | null;
  classificacao: ClassificacaoImportacao;
  reservation_id: string | null;
  mesmo_localizador_outros_dados: boolean;
  motivo: string | null;
};

/** Classifica os grupos no banco (somente leitura, RLS do usuário). */
export async function classificarGrupos(supabase: TypedClient, grupos: GrupoImportacao[]): Promise<GrupoImportacao[]> {
  const validos = grupos.filter((grupo) => grupo.classificacao !== "invalida");
  if (validos.length === 0) return grupos;

  const payload = validos.map((grupo) => ({
    chave: grupo.chave,
    hotel_id: grupo.hotelId,
    reserva: payloadReserva(grupo, grupo.hotelId, null),
    acomodacoes: payloadAcomodacoes(grupo),
  }));

  const { data, error } = await supabase
    .schema("reconfirmacao")
    .rpc("classificar_reservas", { p_grupos: payload as unknown as Json });
  if (error) throw error;

  const porChave = new Map(((data ?? []) as unknown as ResultadoClassificacaoSql[]).map((item) => [item.chave, item]));
  return grupos.map((grupo) => {
    if (grupo.classificacao === "invalida") return grupo;
    const item = porChave.get(grupo.chave);
    if (!item) throw new Error(`Classificação ausente para o grupo ${grupo.localizador}.`);
    return {
      ...grupo,
      classificacao: item.classificacao,
      motivo: item.motivo,
      assinatura: item.assinatura,
      reservaExistenteId: item.reservation_id,
      mesmoLocalizadorOutrosDados: item.mesmo_localizador_outros_dados,
    };
  });
}

/** Preview e confirm: parse → hotel → agrupamento → classificação no banco. */
export async function prepararImportacao(
  supabase: TypedClient,
  buffer: ArrayBuffer | Buffer
): Promise<ResultadoPreparacao> {
  const parse = parseRoomingList(buffer);
  if (!parse.ok) {
    return {
      ok: false,
      status: 422,
      erro: parse.erro,
      colunasFaltantes: parse.colunasFaltantes,
      colunasEncontradas: parse.colunasEncontradas,
    };
  }

  const hoteis = await buscarHoteisParaMatch(supabase);
  const nomes = parse.linhas.map((linha) => linha.hotelNome).filter((nome): nome is string => Boolean(nome));
  const hotelPorNome = resolverHotelPorNome(nomes, hoteis);
  const grupos = agruparLinhas(parse.linhas, hotelPorNome);

  try {
    return { ok: true, grupos: await classificarGrupos(supabase, grupos), avisosGerais: parse.avisosGerais };
  } catch {
    return { ok: false, status: 500, erro: "Falha ao classificar as reservas no banco." };
  }
}

/** Flag operacional de transição/rollback (M15): suspende preview e confirm. */
export function importacaoSuspensa(): boolean {
  return process.env.IMPORTACAO_SUSPENSA === "true";
}

export const MENSAGEM_IMPORTACAO_SUSPENSA =
  "A importação de RoomingList está temporariamente suspensa para manutenção. Tente novamente mais tarde.";
