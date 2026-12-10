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

/**
 * M15.1: a busca por conversa foi substituída pela listagem centralizada.
 * As regras de correspondência (as MESMAS usadas pela leitura via
 * `candidatasNoIndice`) continuam cobertas aplicando-as sobre a listagem.
 */
async function buscarMensagensDaConversa(envio: EnvioParaBuscaDeResposta, conhecidos: Set<string>) {
  const { listarMensagensDesde } = await import("./read-mail");
  const { criterioDeCorrespondencia, mensagemEPosterior } = await import("./correspondencia");
  const { mensagens } = await listarMensagensDesde({ desde: new Date(envio.dataEnvio) });
  return mensagens.flatMap((m) => {
    if (m.internetMessageId && conhecidos.has(m.internetMessageId)) return [];
    if (m.id === envio.graphMessageId || m.internetMessageId === envio.internetMessageId) return [];
    if (!mensagemEPosterior(m, envio)) return [];
    const criterio = criterioDeCorrespondencia(m, envio);
    return criterio ? [{ ...m, criterioCorrespondencia: criterio }] : [];
  });
}

describe("listagem centralizada + regras de correspondência", () => {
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

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
    expect(resultado[0].id).toBe("msg-1");
  });

  it("filtra fora mensagem que veio da nossa própria caixa (ex: nossa cópia em Sent Items ou resposta manual do consultor)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "teste@exemplo.test" } } })])
    );

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(0);
  });

  it("mantém a correspondência quando o hotel responde de um endereço diferente do destinatário original, mas com conversationId igual (casos reais C5X24S/Hilton e 9D15X7/Sofitel, 2026-11-04: hotel respondeu de atendente específico em vez da caixa genérica para a qual enviamos)", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "atendente.especifico@hotel.test" } } })])
    );

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
  });

  it("filtra fora mensagem anterior à data de envio", async () => {
    vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta({ receivedDateTime: "2026-09-30T10:00:00Z" })]));

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(0);
  });

  it("filtra fora mensagem já conhecida (internetMessageId já registrado em hotel_replies)", async () => {
    vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta()]));

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set(["<msg-1@hotel.test>"]));
    expect(resultado).toHaveLength(0);
  });

  it("mantém a correspondência quando não há conversationId mas o assunto cita o localizador", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([mensagemBruta({ conversationId: "conv-outra", subject: "RE: 9QGJZN confirmação" })])
    );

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

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado).toHaveLength(1);
    expect(resultado[0].id).toBe("msg-pagina-2");
  });

  it("M15.1: sem teto de páginas — segue até o fim (60 páginas)", async () => {
    const paginas = Array.from({ length: 60 }, (_, i) => [
      mensagemBruta({ id: `m${i}`, internetMessageId: `<m${i}@x.test>`, receivedDateTime: `2026-10-02T10:${String(i).padStart(2, "0")}:00Z` }),
    ]);
    vi.stubGlobal("fetch", mockGraphFetchPaginado(paginas));
    const { listarMensagensDesde } = await import("./read-mail");
    const r = await listarMensagensDesde({ desde: new Date("2026-10-01T00:00:00Z") });
    expect(r.completa).toBe(true);
    expect(r.paginas).toBe(60);
    expect(r.mensagens).toHaveLength(60);
  });

  it("M15.1: prazo esgotado devolve o prefixo lido com completa=false (nunca loop infinito)", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "fake-token", expires_in: 3599 }), { status: 200 })
    );
    mockFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ value: [mensagemBruta()], "@odata.nextLink": "https://graph.microsoft.com/v1.0/users/teste@exemplo.test/messages?$skip=next" }), {
        status: 200,
      })
    );
    vi.stubGlobal("fetch", mockFetch);
    const { listarMensagensDesde } = await import("./read-mail");
    const prazo = Date.now() + 50;
    const r = await listarMensagensDesde({ desde: new Date("2026-10-01T00:00:00Z"), prazo });
    expect(r.completa).toBe(false);
    expect(r.mensagens.length).toBeGreaterThan(0);
  });

  it("Codex C1: aoPagina recebe o processamento intercalado com a listagem (não espera todas as páginas)", async () => {
    // Codex C1 (revisão final): TODA página chega a aoPagina imediatamente,
    // na hora — reter qualquer parte dela esperando a próxima foi a causa
    // raiz da paginação sem progresso sob empate (ver teste da reprodução
    // exata abaixo). A cautela de desempate vira só `limiteCursorSeguro`.
    const paginas = [
      [
        mensagemBruta({ id: "a", internetMessageId: "<a@x.test>", receivedDateTime: "2026-10-02T10:00:00Z" }),
        mensagemBruta({ id: "b", internetMessageId: "<b@x.test>", receivedDateTime: "2026-10-02T10:01:00Z" }),
      ],
      [
        mensagemBruta({ id: "c", internetMessageId: "<c@x.test>", receivedDateTime: "2026-10-02T10:02:00Z" }),
        mensagemBruta({ id: "d", internetMessageId: "<d@x.test>", receivedDateTime: "2026-10-02T10:03:00Z" }),
      ],
      [mensagemBruta({ id: "e", internetMessageId: "<e@x.test>", receivedDateTime: "2026-10-02T10:04:00Z" })],
    ];
    vi.stubGlobal("fetch", mockGraphFetchPaginado(paginas));
    const { listarMensagensDesde } = await import("./read-mail");
    const recebidas: string[][] = [];
    const r = await listarMensagensDesde({
      desde: new Date("2026-10-01T00:00:00Z"),
      aoPagina: async (pagina) => {
        recebidas.push(pagina.map((m) => m.id));
      },
    });
    expect(recebidas).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(r.mensagens.map((m) => m.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(r.limiteCursorSeguro).toBeNull(); // completa: true → nada a limitar.
  });

  it("Codex C1: mesmo com o prazo esgotado DURANTE a listagem, as páginas já buscadas chegam a aoPagina (nunca zero processado)", async () => {
    const paginas = Array.from({ length: 5 }, (_, i) => [
      mensagemBruta({ id: `q${i}`, internetMessageId: `<q${i}@x.test>`, receivedDateTime: `2026-10-02T10:0${i}:00Z` }),
    ]);
    const mockFetch = mockGraphFetchPaginado(paginas);
    vi.stubGlobal("fetch", mockFetch);
    const { listarMensagensDesde } = await import("./read-mail");
    let chamadas = 0;
    // Prazo vence depois da 1ª página processada — simula uma listagem
    // lenta/grande que, antes da correção, consumia TODO o orçamento sem
    // entregar nada ao processador.
    const prazo = Date.now() + 10;
    const r = await listarMensagensDesde({
      desde: new Date("2026-10-01T00:00:00Z"),
      prazo,
      aoPagina: async () => {
        chamadas += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    });
    expect(chamadas).toBeGreaterThan(0);
    expect(chamadas).toBeLessThan(5);
    expect(r.completa).toBe(false);
  });

  it("Codex C1 (revisão final): mensagens com o MESMO receivedDateTime na borda de duas páginas chegam cada uma na sua própria página — nunca ficam represadas esperando a próxima", async () => {
    // A 1ª página do Graph termina com 2 mensagens no mesmo instante; a 2ª
    // página começa com uma 3ª mensagem do MESMO instante (Graph as separou
    // entre páginas). Antes da revisão, as 3 só chegavam juntas na PRÓXIMA
    // entrega — o que degenerava para "nunca entrega nada" quando o empate
    // persistia por várias páginas (ver teste de reprodução abaixo). Agora
    // cada página é entregue como chegou; a continuidade entre execuções
    // fica a cargo de `limiteCursorSeguro` + sobreposição + dedup.
    const paginas = [
      [
        mensagemBruta({ id: "t0", internetMessageId: "<t0@x.test>", receivedDateTime: "2026-10-02T10:00:00Z" }),
        mensagemBruta({ id: "t1", internetMessageId: "<t1@x.test>", receivedDateTime: "2026-10-02T10:05:00Z" }),
        mensagemBruta({ id: "t2", internetMessageId: "<t2@x.test>", receivedDateTime: "2026-10-02T10:05:00Z" }),
      ],
      [mensagemBruta({ id: "t3", internetMessageId: "<t3@x.test>", receivedDateTime: "2026-10-02T10:05:00Z" })],
      [mensagemBruta({ id: "t4", internetMessageId: "<t4@x.test>", receivedDateTime: "2026-10-02T10:06:00Z" })],
    ];
    vi.stubGlobal("fetch", mockGraphFetchPaginado(paginas));
    const { listarMensagensDesde } = await import("./read-mail");
    const recebidas: string[][] = [];
    const r = await listarMensagensDesde({
      desde: new Date("2026-10-01T00:00:00Z"),
      aoPagina: async (pagina) => {
        recebidas.push([...pagina.map((m) => m.id)]);
      },
    });
    expect(recebidas).toEqual([["t0", "t1", "t2"], ["t3"], ["t4"]]);
    expect(r.limiteCursorSeguro).toBeNull(); // completa: true → nada a limitar.
  });

  it("Codex C1 (reprodução exata): páginas INTEIRAMENTE no MESMO instante, 16s cada, prazo de 45s — cada uma é processada DENTRO da execução, nunca só no final", async () => {
    // Reprodução literal do cenário da revisão final do Codex: cada página
    // (50 mensagens) leva 16s para a Graph responder, e TODAS compartilham o
    // MESMO receivedDateTime (ex.: importação em lote do hotel/broker). Com
    // 4 páginas de 16s, o prazo de 45s vence DURANTE a 3ª requisição (32s já
    // passados, 48s ao final dela) — exatamente o ponto em que o bug antigo
    // se manifestava: nada chegava a `aoPagina` até a listagem terminar OU o
    // prazo vencer, então a entrega tardia (passado o prazo) não processava
    // nada, e a tentativa seguinte recomeçava do zero na mesma página.
    const MESMO_INSTANTE = "2026-10-02T10:00:00Z";
    const pagina = (prefixo: string) => Array.from({ length: 3 }, (_, i) => mensagemBruta({ id: `${prefixo}${i}`, internetMessageId: `<${prefixo}${i}@x.test>`, receivedDateTime: MESMO_INSTANTE }));
    const paginas = [pagina("p1-"), pagina("p2-"), pagina("p3-"), pagina("p4-")];

    const inicio = Date.now();
    let agoraSimulado = inicio;
    const dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => agoraSimulado);
    // A LATÊNCIA é da requisição Graph em si (16s por página), não do
    // processamento — o relógio avança dentro do mock de fetch, simulando a
    // resposta demorada da API real.
    const mockFetchBase = mockGraphFetchPaginado(paginas);
    const mockFetch = vi.fn(async (...args: Parameters<typeof fetch>) => {
      const resposta = await mockFetchBase(...args);
      if (String(args[0]).includes("/messages")) agoraSimulado += 16_000;
      return resposta;
    });
    vi.stubGlobal("fetch", mockFetch);
    const { listarMensagensDesde } = await import("./read-mail");

    const PRAZO_MS = 45_000;
    const entregasNoInstante: number[] = [];
    const r = await listarMensagensDesde({
      desde: new Date("2026-10-01T00:00:00Z"),
      prazo: inicio + PRAZO_MS,
      aoPagina: async () => {
        // A página chega e é "processada/gravada" imediatamente, ainda
        // DENTRO da listagem — registramos o instante simulado em que cada
        // entrega aconteceu, para provar que NÃO esperaram o fim.
        entregasNoInstante.push(agoraSimulado - inicio);
      },
    });
    dateNowSpy.mockRestore();

    // Progresso incremental real: a 1ª página (dentro do prazo) chegou bem
    // antes da listagem terminar — nunca numa única entrega no final (48s+,
    // já fora do prazo, que era o comportamento do bug).
    expect(entregasNoInstante).toEqual([16_000, 32_000, 48_000]);
    expect(entregasNoInstante[0]).toBeLessThan(PRAZO_MS);
    // A 4ª página nunca chegou a ser buscada: a checagem de prazo ANTES da
    // próxima requisição interrompe a listagem, preservando as 3 já
    // entregues e processadas (nunca descartadas).
    expect(r.completa).toBe(false);
    expect(r.mensagens.map((m) => m.id)).toEqual([...pagina("p1-"), ...pagina("p2-"), ...pagina("p3-")].map((m) => m.id));
    // Todas as mensagens entregues são do MESMO instante (nenhum instante
    // anterior distinto foi visto): nenhum avanço de cursor é seguro ainda
    // — mas isso não impediu o PROCESSAMENTO das 3 páginas. A próxima
    // execução, com a mesma janela (sobreposição), reencontra o resto do
    // grupo via o Graph e pula o que já foi decidido (dedup por id).
    expect(r.limiteCursorSeguro).toBeNull();
  });

  it("Codex C1: erro numa página não descarta o que já foi entregue a aoPagina nas páginas anteriores", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "fake-token", expires_in: 3599 }), { status: 200 })
    );
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          value: [mensagemBruta({ id: "ok0", internetMessageId: "<ok0@x.test>" })],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/users/teste@exemplo.test/messages?$skip=1",
        }),
        { status: 200 }
      )
    );
    mockFetch.mockResolvedValueOnce(new Response("erro interno", { status: 500 }));
    vi.stubGlobal("fetch", mockFetch);
    const { listarMensagensDesde } = await import("./read-mail");
    const recebidas: string[][] = [];
    await expect(
      listarMensagensDesde({
        desde: new Date("2026-10-01T00:00:00Z"),
        aoPagina: async (pagina) => {
          recebidas.push(pagina.map((m) => m.id));
        },
      })
    ).rejects.toThrow();
    expect(recebidas).toEqual([["ok0"]]);
  });

  it("M15.1: pede ordem crescente, janela e ids imutáveis (somente GET)", async () => {
    const mockFetch = mockGraphFetch([mensagemBruta()]);
    vi.stubGlobal("fetch", mockFetch);
    const { listarMensagensDesde } = await import("./read-mail");
    await listarMensagensDesde({ desde: new Date("2026-10-01T00:00:00.123Z"), ate: new Date("2026-10-05T00:00:00Z") });
    const [url, init] = mockFetch.mock.calls[1] as [string, RequestInit & { headers: Record<string, string> }];
    const decodificada = decodeURIComponent(url.replace(/\+/g, " "));
    expect(decodificada).toContain("$orderby=receivedDateTime asc");
    expect(decodificada).toContain("receivedDateTime ge 2026-10-01T00:00:00Z and receivedDateTime lt 2026-10-05T00:00:00Z");
    expect(init.headers.Prefer).toBe('IdType="ImmutableId"');
    expect(init.method ?? "GET").toBe("GET");
  });

  it("M15.1: captura cabeçalhos de devolução para a classificação", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([
        mensagemBruta({
          internetMessageHeaders: [
            { name: "Content-Type", value: "multipart/report; report-type=delivery-status" },
            { name: "X-MS-Exchange-Message-Is-Ndr", value: "" },
          ],
        }),
      ])
    );
    const { listarMensagensDesde } = await import("./read-mail");
    const [m] = (await listarMensagensDesde({ desde: new Date("2026-10-01T00:00:00Z") })).mensagens;
    expect(m.cabecalhoContentType).toContain("delivery-status");
    expect(m.cabecalhoExchangeNdr).toBe("");
  });

  it("ordena mensagens por data de recebimento ascendente", async () => {
    vi.stubGlobal(
      "fetch",
      mockGraphFetch([
        mensagemBruta({ id: "msg-2", internetMessageId: "<msg-2@hotel.test>", receivedDateTime: "2026-10-03T10:00:00Z" }),
        mensagemBruta({ id: "msg-1", internetMessageId: "<msg-1@hotel.test>", receivedDateTime: "2026-10-02T10:00:00Z" }),
      ])
    );

    const resultado = await buscarMensagensDaConversa(envioBase(), new Set());
    expect(resultado.map((m) => m.id)).toEqual(["msg-1", "msg-2"]);
  });

  describe("M14 RF03 — metadados e critério de correspondência", () => {
    it("captura nome de exibição do remetente e indica correspondência por conversationId", async () => {
      vi.stubGlobal(
        "fetch",
        mockGraphFetch([mensagemBruta({ from: { emailAddress: { address: "Reservas@Hotel.test", name: "  Reservas Hotel Fictício " } } })])
      );
  
      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.remetente).toBe("reservas@hotel.test");
      expect(mensagem.remetenteNome).toBe("Reservas Hotel Fictício");
      expect(mensagem.subject).toBe("Re: Reconfirmação 9QGJZN");
      expect(mensagem.criterioCorrespondencia).toBe("conversa");
    });

    it("nome de exibição ausente vira null (nunca inventado)", async () => {
      vi.stubGlobal("fetch", mockGraphFetch([mensagemBruta()]));
  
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
  
      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.criterioCorrespondencia).toBe("cabecalho");
    });

    it("indica correspondência só por assunto (inclusive com prefixo de ticket #123)", async () => {
      vi.stubGlobal(
        "fetch",
        mockGraphFetch([mensagemBruta({ conversationId: "conv-ticket", subject: "#62812466 RE: Confirmação de reserva - Hotel Teste - Checkin: 10/12/2026" })])
      );
  
      const [mensagem] = await buscarMensagensDaConversa(envioBase(), new Set());
      expect(mensagem.criterioCorrespondencia).toBe("assunto");
    });
  });
});

describe("limiteAnteriorAoUltimoGrupo (Codex C1 — limite seguro de avanço do cursor)", () => {
  const msg = (receivedDateTime: string) => ({ receivedDateTime });

  it("lista vazia → null", async () => {
    const { limiteAnteriorAoUltimoGrupo } = await import("./read-mail");
    expect(limiteAnteriorAoUltimoGrupo([])).toBeNull();
  });

  it("todas as mensagens no MESMO instante → null (nenhum instante anterior distinto)", async () => {
    const { limiteAnteriorAoUltimoGrupo } = await import("./read-mail");
    expect(limiteAnteriorAoUltimoGrupo([msg("t1"), msg("t1"), msg("t1")])).toBeNull();
  });

  it("instantes todos distintos → o penúltimo", async () => {
    const { limiteAnteriorAoUltimoGrupo } = await import("./read-mail");
    expect(limiteAnteriorAoUltimoGrupo([msg("t1"), msg("t2"), msg("t3")])).toBe("t2");
  });

  it("grupo final empatado (várias mensagens) → o instante distinto antes do grupo, não a penúltima mensagem", async () => {
    const { limiteAnteriorAoUltimoGrupo } = await import("./read-mail");
    expect(limiteAnteriorAoUltimoGrupo([msg("t1"), msg("t2"), msg("t2"), msg("t2")])).toBe("t1");
  });
});
