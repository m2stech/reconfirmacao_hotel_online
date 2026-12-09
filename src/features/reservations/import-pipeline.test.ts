import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinhaRoomingList } from "./parse-rooming-list";
import { linhaFixture, roomingListXlsx } from "./rooming-list-fixture";

// Hotéis resolvidos sem banco: "Hotel Ficticio Centro" já existe; outros nomes não.
vi.mock("@/features/hotels/queries", () => ({
  buscarHoteisParaMatch: vi.fn(async () => [{ id: "hotel-1", nome: "Hotel Ficticio Centro", nomesAlternativos: [] }]),
  resolverHotelPorNome: vi.fn((nomes: string[]) => {
    const mapa = new Map<string, { hotelId: string | null; confianca: number }>();
    for (const nome of nomes) mapa.set(nome, nome === "Hotel Ficticio Centro" ? { hotelId: "hotel-1", confianca: 100 } : { hotelId: null, confianca: 0 });
    return mapa;
  }),
}));

const { agruparLinhas, payloadAcomodacoes, prepararImportacao, importacaoSuspensa } = await import("./import-pipeline");

function linha(parcial: Partial<LinhaRoomingList> = {}): LinhaRoomingList {
  return {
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
    hospedes: [{ nome: "Hospede Um", titular: true }],
    quantidadeHabitacoes: 1,
    adultos: 1,
    criancas: 0,
    bebes: 0,
    avisos: [],
    invalida: null,
    ...parcial,
  };
}

const hotelPorNome = new Map([["Hotel Ficticio Centro", { hotelId: "hotel-1", confianca: 100 }]]);

describe("agruparLinhas — chave Agência + Hotel + Localizador + Check-in + Check-out + Fornecedor", () => {
  it("linhas com a mesma chave viram uma reserva com N acomodações e soma de quartos", () => {
    const grupos = agruparLinhas(
      [linha(), linha({ numeroLinha: 7, localizadorExterno: "EXT-2", categoria: "Suite", quantidadeHabitacoes: 2 })],
      hotelPorNome
    );
    expect(grupos).toHaveLength(1);
    expect(grupos[0].acomodacoes.map((a) => [a.ordem, a.localizadorExterno, a.quantidadeHabitacoes])).toEqual([
      [1, "EXT-1", 1],
      [2, "EXT-2", 2],
    ]);
    expect(grupos[0].quantidadeQuartos).toBe(3);
  });

  it.each([
    ["agência", { agencia: "Outra Agencia" }],
    ["check-in", { dataCheckin: "2027-01-11" }],
    ["check-out", { dataCheckout: "2027-01-13" }],
    ["fornecedor", { fornecedor: "Outro Fornecedor" }],
    ["hotel", { hotelNome: "Hotel Ficticio Praia" }],
    ["localizador", { localizador: "LOCT02" }],
  ])("%s diferente gera reserva distinta", (_campo, diferenca) => {
    expect(agruparLinhas([linha(), linha({ numeroLinha: 7, ...diferenca })], hotelPorNome)).toHaveLength(2);
  });

  it("acentos, caixa e espaços (normalização equivalente à do banco) não separam grupos", () => {
    const grupos = agruparLinhas(
      [linha({ agencia: "Agência  Teste" }), linha({ numeroLinha: 7, agencia: "AGENCIA TESTE", fornecedor: "fornecedor teste", localizador: "loct01" })],
      hotelPorNome
    );
    expect(grupos).toHaveLength(1);
  });

  it("campo ausente difere de campo preenchido; ausente e ausente agrupam", () => {
    expect(agruparLinhas([linha({ agencia: null }), linha({ numeroLinha: 7 })], hotelPorNome)).toHaveLength(2);
    expect(agruparLinhas([linha({ agencia: null }), linha({ numeroLinha: 7, agencia: null })], hotelPorNome)).toHaveLength(1);
  });

  it("hóspedes ficam na acomodação de origem", () => {
    const [grupo] = agruparLinhas(
      [linha({ hospedes: [{ nome: "Hospede A", titular: true }] }), linha({ numeroLinha: 7, hospedes: [{ nome: "Hospede B", titular: false }] })],
      hotelPorNome
    );
    expect(payloadAcomodacoes(grupo).map((a) => a.hospedes)).toEqual([[{ nome: "Hospede A", titular: true }], [{ nome: "Hospede B", titular: false }]]);
  });

  it("linha inválida vira grupo próprio, nunca importável", () => {
    const grupos = agruparLinhas([linha({ hotelNome: null, invalida: "Linha sem hotel — não pode ser importada." }), linha({ numeroLinha: 7 })], hotelPorNome);
    expect(grupos.map((g) => g.classificacao)).toEqual(["invalida", "nova"]);
    expect(grupos[0].acomodacoes).toEqual([]);
  });
});

function supabaseComClassificacao(classificar: (grupos: { chave: string }[]) => unknown) {
  const rpc = vi.fn(async (nome: string, args: { p_grupos: { chave: string }[] }) => {
    if (nome !== "classificar_reservas") throw new Error(`rpc inesperada: ${nome}`);
    return { data: classificar(args.p_grupos), error: null };
  });
  return { client: { schema: () => ({ rpc }) } as never, rpc };
}

describe("prepararImportacao — preview e confirm pela mesma classificação no banco", () => {
  beforeEach(() => vi.clearAllMocks());

  it("envia os grupos consolidados à classificação e aplica o resultado", async () => {
    const { client, rpc } = supabaseComClassificacao((grupos) =>
      grupos.map((g, i) => ({
        chave: g.chave,
        assinatura: "a".repeat(64),
        classificacao: i === 0 ? "nova" : "duplicada_legado",
        reservation_id: i === 0 ? null : "res-legada",
        mesmo_localizador_outros_dados: false,
        motivo: null,
      }))
    );
    const buffer = roomingListXlsx([
      linhaFixture(),
      linhaFixture({ "Localizador Externo": "EXT-2", Habs: 2 }),
      linhaFixture({ Localizador: "LOCT02" }),
    ]);
    const resultado = await prepararImportacao(client, buffer);
    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(rpc).toHaveBeenCalledTimes(1);
    const payload = rpc.mock.calls[0][1].p_grupos as unknown as { reserva: { hotel_id: string }; acomodacoes: unknown[] }[];
    expect(payload).toHaveLength(2);
    expect(payload[0].acomodacoes).toHaveLength(2);
    expect(payload[0].reserva.hotel_id).toBe("hotel-1");
    expect(resultado.grupos.map((g) => [g.localizador, g.classificacao, g.quantidadeQuartos])).toEqual([
      ["LOCT01", "nova", 3],
      ["LOCT02", "duplicada_legado", 1],
    ]);
  });

  it("falha da classificação no banco não devolve grupos importáveis", async () => {
    const { client } = supabaseComClassificacao(() => {
      throw new Error("falha");
    });
    expect(await prepararImportacao(client, roomingListXlsx([linhaFixture()]))).toMatchObject({ ok: false, status: 500 });
  });

  it("coluna obrigatória ausente → 422", async () => {
    const { client, rpc } = supabaseComClassificacao(() => []);
    const resultado = await prepararImportacao(client, roomingListXlsx([linhaFixture()], ["Hotel", "Localizador"]));
    expect(resultado).toMatchObject({ ok: false, status: 422 });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("importacaoSuspensa", () => {
  it("lê a flag IMPORTACAO_SUSPENSA", () => {
    vi.stubEnv("IMPORTACAO_SUSPENSA", "true");
    expect(importacaoSuspensa()).toBe(true);
    vi.stubEnv("IMPORTACAO_SUSPENSA", "");
    expect(importacaoSuspensa()).toBe(false);
    vi.unstubAllEnvs();
  });
});
