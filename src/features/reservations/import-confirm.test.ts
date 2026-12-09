import { beforeEach, describe, expect, it, vi } from "vitest";
import { linhaFixture, roomingListXlsx } from "./rooming-list-fixture";

// Nenhum efeito real: Tavily, Graph e banco mockados; dados sintéticos.
vi.mock("@/features/hotels/queries", () => ({
  buscarHoteisParaMatch: vi.fn(async () => [{ id: "hotel-1", nome: "Hotel Ficticio Centro", nomesAlternativos: [] }]),
  resolverHotelPorNome: vi.fn((nomes: string[]) => new Map(nomes.map((n) => [n, n === "Hotel Ficticio Centro" ? { hotelId: "hotel-1", confianca: 100 } : { hotelId: null, confianca: 0 }]))),
}));
vi.mock("@/features/hotels/match", () => ({ encontrarMelhorMatch: vi.fn(() => ({ hotelId: null, confianca: 0 })) }));
vi.mock("@/features/hotels/enrich", () => ({ criarHotelComEnriquecimentoTavily: vi.fn(async () => ({ hotelId: "hotel-novo" })) }));
vi.mock("@/features/email-sends/send", () => ({ enviarReconfirmacaoInicial: vi.fn(async () => ({ sucesso: true })) }));
vi.mock("./load", () => ({
  carregarReserva: vi.fn(async (_s: unknown, id: string) => ({ id, hotelId: "hotel-1", localizador: "LOCT01", acomodacoes: [] })),
}));
vi.mock("@/features/email-sends/dto", () => ({ reservaParaEnvio: vi.fn(() => ({})) }));

const { confirmarImportacao } = await import("./import-confirm");
const { enviarReconfirmacaoInicial } = await import("@/features/email-sends/send");
const { criarHotelComEnriquecimentoTavily } = await import("@/features/hotels/enrich");

type RespostaImportar = { data: unknown; error: unknown };

function supabaseFake(importar: (args: { p_reserva: { localizador: string; hotel_id: string } }) => RespostaImportar) {
  const rpc = vi.fn(async (nome: string, args: Record<string, unknown>) => {
    if (nome === "classificar_reservas") {
      const grupos = args.p_grupos as { chave: string }[];
      return {
        data: grupos.map((g) => ({ chave: g.chave, assinatura: "b".repeat(64), classificacao: "nova", reservation_id: null, mesmo_localizador_outros_dados: false, motivo: null })),
        error: null,
      };
    }
    if (nome === "importar_reserva") return importar(args as never);
    throw new Error(`rpc inesperada: ${nome}`);
  });
  const hotels = {
    select: () => hotels,
    eq: () => hotels,
    single: async () => ({ data: { nome: "Hotel Ficticio Centro", pais: "Brasil", hotel_emails: [{ email: "reservas@hotel.invalid", confiabilidade: "confirmado" }] }, error: null }),
  };
  return { client: { schema: () => ({ rpc, from: () => hotels }) } as never, rpc };
}

const params = (buffer: Buffer) => ({ buffer, arquivoNome: "rooming-teste.xlsx", userId: "user-teste" });

describe("confirmarImportacao (M15)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("e-mail só para reserva efetivamente criada pela RPC", async () => {
    const { client, rpc } = supabaseFake(({ p_reserva }) =>
      p_reserva.localizador === "LOCT01"
        ? { data: { criada: true, reservation_id: "res-1" }, error: null }
        : { data: { criada: false, motivo: "assinatura", reservation_id: "res-existente" }, error: null }
    );
    const resultado = await confirmarImportacao(client, params(roomingListXlsx([linhaFixture(), linhaFixture({ Localizador: "LOCT02" })])));
    expect(resultado).toMatchObject({ ok: true, importadas: 1, puladas: 1, enviadas: 1, comErroDeGravacao: 0 });
    expect(enviarReconfirmacaoInicial).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls.filter(([nome]) => nome === "importar_reserva")).toHaveLength(2);
  });

  it("erro da RPC não envia e entra no relatório", async () => {
    const { client } = supabaseFake(() => ({ data: null, error: { message: "payload inválido" } }));
    const resultado = await confirmarImportacao(client, params(roomingListXlsx([linhaFixture()])));
    expect(resultado).toMatchObject({ ok: true, importadas: 0, enviadas: 0, comErroDeGravacao: 1 });
    expect(enviarReconfirmacaoInicial).not.toHaveBeenCalled();
  });

  it("duas confirmações concorrentes do mesmo arquivo: só a primeira cria e envia", async () => {
    let criadas = 0;
    const { client } = supabaseFake(() =>
      criadas++ === 0 ? { data: { criada: true, reservation_id: "res-1" }, error: null } : { data: { criada: false, motivo: "assinatura", reservation_id: "res-1" }, error: null }
    );
    const buffer = roomingListXlsx([linhaFixture()]);
    const [a, b] = await Promise.all([confirmarImportacao(client, params(buffer)), confirmarImportacao(client, params(buffer))]);
    expect([a, b].map((r) => (r.ok ? r.importadas : -1)).sort()).toEqual([0, 1]);
    expect(enviarReconfirmacaoInicial).toHaveBeenCalledTimes(1);
  });

  it("acomodações vão à RPC na mesma chamada da reserva", async () => {
    const { client, rpc } = supabaseFake(() => ({ data: { criada: true, reservation_id: "res-1" }, error: null }));
    await confirmarImportacao(client, params(roomingListXlsx([linhaFixture(), linhaFixture({ "Localizador Externo": "EXT-2", Habs: 2 })])));
    const chamada = rpc.mock.calls.find(([nome]) => nome === "importar_reserva")!;
    expect((chamada[1] as { p_acomodacoes: { quantidade_habitacoes: number }[] }).p_acomodacoes.map((a) => a.quantidade_habitacoes)).toEqual([1, 2]);
  });

  it("hotel novo é criado uma vez por nome, antes da gravação", async () => {
    const { client } = supabaseFake(({ p_reserva }) => ({ data: { criada: true, reservation_id: `res-${p_reserva.localizador}` }, error: null }));
    await confirmarImportacao(
      client,
      params(roomingListXlsx([linhaFixture({ Hotel: "Hotel Ficticio Novo" }), linhaFixture({ Hotel: "Hotel Ficticio Novo", Localizador: "LOCT02" })]))
    );
    expect(criarHotelComEnriquecimentoTavily).toHaveBeenCalledTimes(1);
  });
});
