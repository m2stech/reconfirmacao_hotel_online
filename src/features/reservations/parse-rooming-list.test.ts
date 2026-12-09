import { describe, expect, it } from "vitest";
import { parseRoomingList } from "./parse-rooming-list";
import { CABECALHO_ROOMING_LIST, linhaFixture, roomingListXlsx } from "./rooming-list-fixture";

function parseOk(...args: Parameters<typeof roomingListXlsx>) {
  const resultado = parseRoomingList(roomingListXlsx(...args));
  if (!resultado.ok) throw new Error(resultado.erro);
  return resultado;
}

describe("parseRoomingList (M15)", () => {
  it("cada linha vira uma acomodação com os valores originais", () => {
    const { linhas, avisosGerais } = parseOk([linhaFixture(), linhaFixture({ "Localizador Externo": "EXT-2", "Tipo Habitación": "Suite" })]);
    expect(avisosGerais).toEqual([]);
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toMatchObject({
      numeroLinha: 6,
      hotelNome: "Hotel Ficticio Centro",
      agencia: "Agencia Teste",
      fornecedor: "Fornecedor Teste",
      localizador: "LOCT01",
      localizadorExterno: "EXT-1",
      dataCheckin: "2027-01-10",
      dataCheckout: "2027-01-12",
      categoria: "Standard",
      regimeAlimentar: "BB",
      quantidadeHabitacoes: 1,
      adultos: 2,
      hospedes: [
        { nome: "Hospede Um", titular: true },
        { nome: "Hospede Dois", titular: false },
      ],
      invalida: null,
    });
    expect(linhas[1]).toMatchObject({ numeroLinha: 7, localizadorExterno: "EXT-2", categoria: "Suite" });
  });

  it("Habs = 2 é uma acomodação com 2 quartos (linha nunca dividida)", () => {
    const { linhas } = parseOk([linhaFixture({ Habs: 2, "Localizador Externo": "ext1/ext2" })]);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ quantidadeHabitacoes: 2, localizadorExterno: "ext1/ext2" });
  });

  it("Habs inválido vira 1 com aviso; coluna Habs ausente gera aviso geral", () => {
    expect(parseOk([linhaFixture({ Habs: "x" })]).linhas[0]).toMatchObject({
      quantidadeHabitacoes: 1,
      avisos: [expect.stringContaining("Habs")],
    });
    const semHabs = parseOk([linhaFixture()], CABECALHO_ROOMING_LIST.filter((c) => c !== "Habs"));
    expect(semHabs.avisosGerais).toEqual([expect.stringContaining("Habs")]);
    expect(semHabs.linhas[0].quantidadeHabitacoes).toBe(1);
  });

  it("Agencia é coluna obrigatória", () => {
    const resultado = parseRoomingList(roomingListXlsx([linhaFixture()], CABECALHO_ROOMING_LIST.filter((c) => c !== "Agencia")));
    expect(resultado).toMatchObject({ ok: false, colunasFaltantes: ["Agencia"] });
  });

  it("datas como serial Excel, ISO ou dd/mm/aaaa; ilegível vira null com aviso", () => {
    const { linhas } = parseOk([
      linhaFixture({ "Fecha Entrada": 46397, "Fecha Salida": "12/01/2027" }),
      linhaFixture({ "Fecha Entrada": "31/02/2027", "Fecha Salida": "amanhã" }),
    ]);
    expect(linhas[0]).toMatchObject({ dataCheckin: "2027-01-10", dataCheckout: "2027-01-12", avisos: [] });
    expect(linhas[1]).toMatchObject({ dataCheckin: null, dataCheckout: null });
    expect(linhas[1].avisos).toHaveLength(2);
  });

  it("quebras de linha e espaços extras são limpos; célula vazia vira null", () => {
    const { linhas } = parseOk([linhaFixture({ Agencia: "  Agencia\r\nTeste  ", "Localizador Externo": "" })]);
    expect(linhas[0]).toMatchObject({ agencia: "Agencia Teste", localizadorExterno: null });
  });

  it("linha sem hotel é inválida; linha sem localizador é ignorada", () => {
    const { linhas } = parseOk([linhaFixture({ Hotel: "" }), linhaFixture({ Localizador: "" })]);
    expect(linhas).toHaveLength(1);
    expect(linhas[0].invalida).toMatch(/sem hotel/);
  });
});
