// Gera uma RoomingList sintética em memória para testes (M15). Nenhum dado
// real — hotéis, agências e hóspedes fictícios.
import * as XLSX from "xlsx";

export const CABECALHO_ROOMING_LIST = [
  "Hotel",
  "Agencia",
  "Proveedor",
  "Titular de la reserva",
  "Pasajeros",
  "Localizador",
  "Localizador Externo",
  "Fecha Entrada",
  "Fecha Salida",
  "Tipo Habitación",
  "Habs",
  "Ad",
  "Chd",
  "Inf",
  "Reg",
] as const;

export type LinhaFixture = Partial<Record<(typeof CABECALHO_ROOMING_LIST)[number], string | number>>;

export function linhaFixture(parcial: LinhaFixture = {}): LinhaFixture {
  return {
    Hotel: "Hotel Ficticio Centro",
    Agencia: "Agencia Teste",
    Proveedor: "Fornecedor Teste",
    "Titular de la reserva": "Hospede Um",
    Pasajeros: "Hospede Um (Tit.) - Hospede Dois",
    Localizador: "LOCT01",
    "Localizador Externo": "EXT-1",
    "Fecha Entrada": "2027-01-10",
    "Fecha Salida": "2027-01-12",
    "Tipo Habitación": "Standard",
    Habs: 1,
    Ad: 2,
    Chd: 0,
    Inf: 0,
    Reg: "BB",
    ...parcial,
  };
}

export function roomingListXlsx(linhas: LinhaFixture[], cabecalho: readonly string[] = CABECALHO_ROOMING_LIST): Buffer {
  const metadados = [["Data"], ["Snow Operadora"], ["RoomingList"], ["Intervalo"]];
  const corpo = linhas.map((linha) => cabecalho.map((coluna) => (linha as Record<string, string | number | undefined>)[coluna] ?? ""));
  const sheet = XLSX.utils.aoa_to_sheet([...metadados, [...cabecalho], ...corpo]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "RoomingList");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
