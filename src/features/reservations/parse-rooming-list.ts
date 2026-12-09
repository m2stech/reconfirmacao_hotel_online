import * as XLSX from "xlsx";

// Cabeçalho do RoomingList está sempre na linha 5 (header=4 no pandas do app
// de referência — enviar_email.py `carregar_reservas`). Linhas 1-4 são
// metadados de impressão (data, "Snow Operadora", título, intervalo de datas).
const HEADER_ROW_INDEX = 4;

// M15: `Agencia` (sem acento, como na planilha real) passa a ser
// obrigatória — faz parte da identidade da reserva. Sem a coluna, o upload é
// recusado (422) em vez de gerar reservas "sem agência" que difeririam
// espuriamente de uma reimportação com a coluna.
const COLUNAS_OBRIGATORIAS = [
  "Hotel",
  "Agencia",
  "Proveedor",
  "Pasajeros",
  "Localizador",
  "Localizador Externo",
  "Fecha Entrada",
  "Fecha Salida",
  "Tipo Habitación",
  "Reg",
] as const;

export type HospedeDaLinha = { nome: string; titular: boolean };

/**
 * Uma linha válida da RoomingList = uma acomodação (M15). Uma linha com
 * `Habs = 2` representa 2 quartos com os hóspedes juntos — nunca é dividida
 * (a planilha não diz qual hóspede fica em qual quarto).
 */
export type LinhaRoomingList = {
  /** Número da linha no Excel (1-based), para relatório/avisos. */
  numeroLinha: number;
  hotelNome: string | null;
  agencia: string | null;
  fornecedor: string | null;
  localizador: string;
  localizadorExterno: string | null;
  dataCheckin: string | null;
  dataCheckout: string | null;
  categoria: string | null;
  regimeAlimentar: string | null;
  hospedes: HospedeDaLinha[];
  quantidadeHabitacoes: number;
  adultos: number | null;
  criancas: number | null;
  bebes: number | null;
  avisos: string[];
  /** Motivo quando a linha não pode ser importada (ex. sem hotel). */
  invalida: string | null;
};

export type ParseRoomingListResult =
  | { ok: true; linhas: LinhaRoomingList[]; avisosGerais: string[] }
  | { ok: false; erro: string; colunasFaltantes?: string[]; colunasEncontradas?: string[] };

function limparTexto(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  return String(valor)
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function textoOuNull(valor: unknown): string | null {
  return limparTexto(valor) || null;
}

function dataIsoValida(ano: number, mes: number, dia: number): string | null {
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) return null;
  return `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

// Planilha guarda datas como serial Excel (ex. 46251). XLSX expõe o helper
// de conversão para {y,m,d} sem depender de fuso horário. Texto só é aceito
// em AAAA-MM-DD ou DD/MM/AAAA; qualquer outra coisa vira null + aviso
// (nunca um valor que o banco rejeitaria ou interpretaria errado).
function lerData(valor: unknown): { data: string | null; ilegivel: boolean } {
  if (valor === null || valor === undefined || valor === "") return { data: null, ilegivel: false };
  if (typeof valor === "number") {
    const data = XLSX.SSF.parse_date_code(valor);
    if (!data) return { data: null, ilegivel: true };
    const iso = dataIsoValida(data.y, data.m, data.d);
    return { data: iso, ilegivel: iso === null };
  }
  const texto = limparTexto(valor);
  if (!texto) return { data: null, ilegivel: false };
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const data = dataIsoValida(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return { data, ilegivel: data === null };
  }
  const br = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) {
    const data = dataIsoValida(Number(br[3]), Number(br[2]), Number(br[1]));
    return { data, ilegivel: data === null };
  }
  return { data: null, ilegivel: true };
}

function lerInteiro(valor: unknown, minimo: number, maximo: number): number | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const numero = typeof valor === "number" ? valor : Number(limparTexto(valor));
  if (!Number.isInteger(numero) || numero < minimo || numero > maximo) return null;
  return numero;
}

function dividirPassageiros(valor: unknown): HospedeDaLinha[] {
  const texto = limparTexto(valor);
  if (!texto) return [];
  return texto
    .split(" - ")
    .map((bruto) => {
      const titular = /\(Tit\.\)\s*$/i.test(bruto.trim());
      return { nome: bruto.replace(/\(Tit\.\)\s*$/i, "").trim(), titular };
    })
    .filter((hospede) => hospede.nome.length > 0);
}

export function parseRoomingList(buffer: ArrayBuffer | Buffer): ParseRoomingListResult {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) {
    return { ok: false, erro: "Planilha não tem nenhuma aba." };
  }

  const linhas = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" });
  const cabecalho = (linhas[HEADER_ROW_INDEX] ?? []).map((coluna) => limparTexto(coluna));

  const colunasFaltantes = COLUNAS_OBRIGATORIAS.filter((coluna) => !cabecalho.includes(coluna));
  if (colunasFaltantes.length > 0) {
    return {
      ok: false,
      erro: "Colunas obrigatórias não encontradas no cabeçalho (linha 5).",
      colunasFaltantes,
      colunasEncontradas: cabecalho.filter(Boolean),
    };
  }

  const indice = (coluna: string) => cabecalho.indexOf(coluna);
  const idx = {
    hotel: indice("Hotel"),
    agencia: indice("Agencia"),
    proveedor: indice("Proveedor"),
    pasajeros: indice("Pasajeros"),
    localizador: indice("Localizador"),
    localizadorExterno: indice("Localizador Externo"),
    fechaEntrada: indice("Fecha Entrada"),
    fechaSalida: indice("Fecha Salida"),
    tipoHabitacion: indice("Tipo Habitación"),
    reg: indice("Reg"),
    habs: indice("Habs"),
    ad: indice("Ad"),
    chd: indice("Chd"),
    inf: indice("Inf"),
  };

  const avisosGerais: string[] = [];
  if (idx.habs < 0) {
    avisosGerais.push("Coluna Habs não encontrada: cada linha foi considerada como 1 quarto.");
  }

  const resultado: LinhaRoomingList[] = [];
  for (const [posicao, linha] of linhas.slice(HEADER_ROW_INDEX + 1).entries()) {
    const localizador = limparTexto(linha[idx.localizador]);
    if (!localizador) continue; // linha vazia de rodapé/espaçamento

    const avisos: string[] = [];
    const entrada = lerData(linha[idx.fechaEntrada]);
    const saida = lerData(linha[idx.fechaSalida]);
    if (entrada.ilegivel) avisos.push("Data de entrada ilegível — considerada ausente.");
    if (saida.ilegivel) avisos.push("Data de saída ilegível — considerada ausente.");

    let quantidadeHabitacoes = 1;
    if (idx.habs >= 0) {
      const habs = lerInteiro(linha[idx.habs], 1, 50);
      if (habs === null) avisos.push("Quantidade de quartos (Habs) ausente ou inválida — considerado 1 quarto.");
      else quantidadeHabitacoes = habs;
    }

    const hotelNome = textoOuNull(linha[idx.hotel]);
    resultado.push({
      numeroLinha: HEADER_ROW_INDEX + 2 + posicao,
      hotelNome,
      agencia: textoOuNull(linha[idx.agencia]),
      fornecedor: textoOuNull(linha[idx.proveedor]),
      localizador,
      localizadorExterno: textoOuNull(linha[idx.localizadorExterno]),
      dataCheckin: entrada.data,
      dataCheckout: saida.data,
      categoria: textoOuNull(linha[idx.tipoHabitacion]),
      regimeAlimentar: textoOuNull(linha[idx.reg]),
      hospedes: dividirPassageiros(linha[idx.pasajeros]),
      quantidadeHabitacoes,
      adultos: idx.ad >= 0 ? lerInteiro(linha[idx.ad], 0, 99) : null,
      criancas: idx.chd >= 0 ? lerInteiro(linha[idx.chd], 0, 99) : null,
      bebes: idx.inf >= 0 ? lerInteiro(linha[idx.inf], 0, 99) : null,
      avisos,
      invalida: hotelNome ? null : "Linha sem hotel — não pode ser importada.",
    });
  }

  return { ok: true, linhas: resultado, avisosGerais };
}
