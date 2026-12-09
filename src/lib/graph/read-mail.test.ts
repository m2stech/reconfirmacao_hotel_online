import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvioParaBuscaDeResposta } from "./read-mail";

const ENV_ORIGINAL = { ...process.env };

function mensagemBruta(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg-1",
    conversationId: "conv-1",
    internetMessageId: "<msg-1@hotel.test>",
    subject: "Re: Reconfirmação 9QGJZN",
    receivedDateTime: "2026-10-02T10:00:00Z",
    body: { content: "<p>Reserva confirmada.</p>" },
    bodyPreview: "Reserva confirmada.",
    from: { emailAddress: { address: "reservas@hotel.test" } },
    internetMessageHeaders: [],
    ...overrides,
  };
}

function envioBase(overrides: Partial<EnvioParaBuscaDeResposta> = {}): EnvioParaBuscaDeResposta {
  return {
    destinatario: "reservas@hotel.test",
    conversationId: "conv-1",
    internetMessageId: "<envio-original@snow.test>",
    graphMessageId: "graph-envio-original",
    assunto: "Confirmação de reserva - Hotel Teste - Checkin: 10/12/2026",
    localizador: "9QGJZN",
    dataEnvio: "2026-10-01T10:00:00Z",
    origem: "hotel",
    ...overrides,
  };
}

function mockGraphFetch(mensagens: ReturnType<typeof mensagemBruta>[]) {
  return vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "fake-token", expires_in: 3599 }), { status: 200 })
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ value: mensagens }), { status: 200 }));
}

/**
 * Mock de múltiplas páginas via `@odata.nextLink`, para testar a paginação
 * de `buscarMensagensDaConversa` (bug real corrigido em 2026-11-10: a busca
 * parava sempre na 1ª página de $top=50, então uma resposta que chegasse
 * depois disso nunca era avaliada por mensagemCorresponde, mesmo com
 * correlação válida).
 */
function mockGraphFetchPaginado(paginas: ReturnType<typeof mensagemBruta>[][]) {
  const mockFetch = vi.fn().mockResolvedValueOnce(
    new Response(JSON.stringify({ access_token: "fake-token", expires_in: 3599 }), { status: 200 })
  );

  paginas.forEach((pagina, indice) => {
    const temProxima = indice < paginas.length - 1;
    const corpo: Record<string, unknown> = { value: pagina };
    if (temProxima) {
      corpo["@odata.nextLink"] = `https://graph.microsoft.com/v1.0/users/teste@exemplo.test/messages?$skip=${indice + 1}`;
    }
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify(corpo), { status: 200 }));
  });

  return mockFetch;
}

describe("buscarMensagensDaConversa", () => {
  beforeEach(() => {
    process.env.MS_GRAPH_TENANT_ID = "tenant-fake";
    process.env.MS_GRAPH_CLIENT_ID = "client-fake";
    process.env.MS_GRAPH_CLIENT_SECRET = "secret-fake";
    process.env.MS_GRAPH_AUTHORIZED_EMAIL = "teste@exemplo.test";
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...ENV_ORIGINAL };
    vi.unstubAllGlobals();
  });

  it("retorna a mensagem do hotel quando remetente bate com o destinatário do envio", async () => {
    vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta()]));
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
    expect(resultado[0].id).toBe("msg-1");
  });

  it("filtra fora mensagem que veio da nossa própria caixa (ex: nossa cópia em Sent Items ou resposta manual do consultor)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "teste@exemplo.test" } } })])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(0);
  });

  it("mantém a correspondência quando o hotel responde de um endereço diferente do destinatário original, mas com conversationId igual (casos reais C5X24S/Hilton e 9D15X7/Sofitel, 2026-11-04: hotel respondeu de atendente específico em vez da caixa genérica para a qual enviamos)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "atendente.especifico@hotel.test" } } })])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
  });

  it("filtra fora mensagem anterior à data de envio", async () => {
    vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta({ receivedDateTime: "2026-09-30T10:00:00Z" })]));
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(0);
  });

  it("filtra fora mensagem já conhecida (internetMessageId já registrado em hotel_replies)", async () => {
    vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta()]));
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set(["<msg-1@hotel.test>"]));
    expect(resultado).toHaveLength(0);
  });

  it("mantém a correspondência quando não há conversationId mas o assunto cita o localizador", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ conversationId: "conv-outra", subject: "RE: 9QGJZN confirmação" })])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase({ conversationId: null }), new Set());
    expect(resultado).toHaveLength(1);
  });

  it("mantém a correspondência por in-reply-to mesmo quando o envio tem conversationId e a resposta chega com um conversationId diferente (caso real XYBZ9J: helpdesk Salesforce não preserva threading do Exchange)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([
        mensagemBruta({
          conversationId: "conv-outra-gerada-pelo-helpdesk",
          internetMessageHeaders: [{ name: "In-Reply-To", value: "<envio-original@snow.test>" }],
        }),
      ])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
  });

  it("segue @odata.nextLink e encontra a mensagem correspondente numa página seguinte (casos reais 4PPZGW e B6CZXS, 2026-11-10: a resposta do hotel caiu fora da 1ª página de 50 mensagens, com o volume de tráfego real da caixa)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetchPaginado([
        [mensagemBruta({ id: "outra-msg", internetMessageId: "<outra@qualquer.test>", conversationId: "conv-de-outra-reserva", subject: "Assunto de outra reserva qualquer" })],
        [mensagemBruta({ id: "msg-pagina-2" })],
      ])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
    expect(resultado[0].id).toBe("msg-pagina-2");
  });

  it("respeita o teto de segurança de páginas e não entra em loop infinito se @odata.nextLink nunca parar", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "fake-token", expires_in: 3599 }), { status: 200 })
    );
    // Sempre retorna nextLink, simulando uma caixa com volume anormal/infinito.
    mockFetch.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          value: [],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/users/teste@exemplo.test/messages?$skip=next",
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", mockFetch);
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(0);
    // 1 chamada de token + no máximo 20 páginas (LIMITE_PAGINAS_BUSCA_MENSAGENS).
    expect(mockFetch.mock.calls.length).toBeLessThanOrEqual(21);
  });

  it("ordena mensagens por data de recebimento ascendente", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([
        mensagemBruta({ id: "msg-2", internetMessageId: "<msg-2@hotel.test>", receivedDateTime: "2026-10-03T10:00:00Z" }),
        mensagemBruta({ id: "msg-1", internetMessageId: "<msg-1@hotel.test>", receivedDateTime: "2026-10-02T10:00:00Z" }),
      ])
    );
    const { buscarMensagensDaConversa } = await import("./read-mail");

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado.map((m) => m.id)).toEqual(["msg-1", "msg-2"]);
  });

  describe("M14 RF03 — metadados e critério de correspondência", () => {
    it("captura nome de exibição do remetente e indica correspondência por conversationId", async () => {
      vi.stubGlobal(
        "fetch",
        mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "Reservas@Hotel.test", name: "  Reservas Hotel Fictício " } } })])
      );
      const { buscarMensagensDaConversa } = await import("./read-mail");

      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.remetente).toBe("reservas@hotel.test");
      expect(mensagem.remetenteNome).toBe("Reservas Hotel Fictício");
      expect(mensagem.subject).toBe("Re: Reconfirmação 9QGJZN");
      expect(mensagem.criterioCorrespondencia).toBe("conversa");
    });

    it("nome de exibição ausente vira null (nunca inventado)", async () => {
      vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta()]));
      const { buscarMensagensDaConversa } = await import("./read-mail");

      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.remetenteNome).toBeNull();
    });

    it("indica correspondência por cabeçalho (In-Reply-To) quando o conversationId não bate", async () => {
      vi.stubGlobal(
        "fetch",
        mockGraphFetch([
          mensagemBruta({
            conversationId: "conv-helpdesk",
            internetMessageHeaders: [{ name: "In-Reply-To", value: "<envio-original@snow.test>" }],
          }),
        ])
      );
      const { buscarMensagensDaConversa } = await import("./read-mail");

      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.criterioCorrespondencia).toBe("cabecalho");
    });

    it("indica correspondência só por assunto (inclusive com prefixo de ticket #123)", async () => {
      vi.stubGlobal(
        "fetch",
        mockGraphFetch([mensagemBruta({ conversationId: "conv-ticket", subject: "#62812466 RE: Confirmação de reserva - Hotel Teste - Checkin: 10/12/2026" })])
      );
      const { buscarMensagensDaConversa } = await import("./read-mail");

      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.criterioCorrespondencia).toBe("assunto");
    });
  });
});
