import { afterEach, describe, expect, it, vi } from "vitest";
import { FalhaOpenAI, interpretarRespostaIA, montarDadosIA, validarInterpretacao, type DadosReservaParaIA } from "./client";

// Sem chamada real à OpenAI: só a montagem da entrada e a validação da saída.
const RESERVA: DadosReservaParaIA = {
  hotel: "Hotel Fictício",
  localizador: "LOCT01",
  hospedes: "Hóspede Fictício Um",
  dataCheckin: "10/01/2027",
  dataCheckout: "12/01/2027",
  regimeAlimentar: "BB",
  fornecedor: "Fornecedor Fictício",
};

const SAIDA_VALIDA = {
  reserva_confirmada: "SIM",
  regime_alimentar_confirmado: "SIM",
  numero_confirmacao_hotel: "HCN-1",
  confirmacoes_multiplas: [{ hospede: "Hóspede Fictício Um", numero_confirmacao: "HCN-1", acomodacao: 1 }],
  status_pagamento: "PAGO",
  correspondencia_reserva: "CONFIRMADA",
  divergencias: [],
  evidencias_confirmacao: ["Confirmado."],
  tipo_pendencia: "NENHUMA",
  pendencia: null,
  resumo_resposta: "Confirmado.",
  confianca: 0.9,
  acomodacoes: [
    { acomodacao: 1, reserva_confirmada: "SIM", regime_alimentar_confirmado: "SIM", quartos_confirmados: 1, numeros_confirmacao: ["HCN-1"] },
  ],
};

describe("montarDadosIA (M15)", () => {
  it("reserva de 1 acomodação com 1 quarto não recebe o bloco ACOMODAÇÕES", () => {
    const texto = montarDadosIA(
      { ...RESERVA, acomodacoes: [{ acomodacao: 1, localizadorExterno: "EXT-1", categoria: "Std", regimeAlimentar: "BB", hospedes: ["Hóspede Fictício Um"], quantidadeHabitacoes: 1 }] },
      "corpo"
    );
    expect(texto).not.toContain("ACOMODAÇÕES");
  });

  it("multiacomodação recebe ACOMODAÇÕES, agência e confirmações já registradas", () => {
    const texto = montarDadosIA(
      {
        ...RESERVA,
        agencia: "Agência Fictícia",
        acomodacoes: [
          { acomodacao: 1, localizadorExterno: "EXT-1", categoria: "Std", regimeAlimentar: "BB", hospedes: ["Hóspede Fictício Um"], quantidadeHabitacoes: 2 },
          { acomodacao: 2, localizadorExterno: null, categoria: null, regimeAlimentar: null, hospedes: [], quantidadeHabitacoes: null },
        ],
        confirmacoesRegistradas: "Acomodação 1: parcialmente confirmada; 1 de 2 quarto(s) confirmado(s)",
      },
      "corpo"
    );
    expect(texto).toContain("Agência: Agência Fictícia");
    expect(texto).toContain("Acomodação 1: Localizador externo: EXT-1");
    expect(texto).toContain("Quartos: 2 (distribuição dos hóspedes entre os quartos não informada)");
    expect(texto).toContain("Acomodação 2: Localizador externo: não informado");
    expect(texto).toContain("Quartos: não informado");
    expect(texto).toContain("CONFIRMAÇÕES JÁ REGISTRADAS");
  });
});

describe("validarInterpretacao (Zod)", () => {
  it("aceita a saída válida", () => {
    expect(validarInterpretacao(SAIDA_VALIDA).acomodacoes).toHaveLength(1);
  });

  it("acomodacoes ausente vira lista vazia (compatibilidade)", () => {
    const semAcomodacoes: Record<string, unknown> = { ...SAIDA_VALIDA };
    delete semAcomodacoes.acomodacoes;
    expect(validarInterpretacao(semAcomodacoes).acomodacoes).toEqual([]);
  });

  it.each([
    ["quartos_confirmados não inteiro", { acomodacoes: [{ ...SAIDA_VALIDA.acomodacoes[0], quartos_confirmados: 1.5 }] }],
    ["acomodacao não numérica", { acomodacoes: [{ ...SAIDA_VALIDA.acomodacoes[0], acomodacao: "1" }] }],
    ["enum inválido", { reserva_confirmada: "TALVEZ" }],
  ])("rejeita %s", (_nome, alteracao) => {
    expect(() => validarInterpretacao({ ...SAIDA_VALIDA, ...alteracao })).toThrow(/inválida/);
  });
});

describe("interpretarRespostaIA — erro nunca repassa o corpo bruto do provedor (ai-prompt-guard #5)", () => {
  const ORIGINAL_FETCH = global.fetch;
  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
    vi.unstubAllEnvs();
  });

  it("HTTP de erro: a mensagem nunca inclui o corpo da resposta (que pode trazer trecho da chave)", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-proj-segredo-de-teste-nao-real");
    global.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Incorrect API key provided: sk-proj-***abcd", type: "invalid_request_error", code: "invalid_api_key" } }), { status: 401 })
    ) as unknown as typeof fetch;
    await expect(interpretarRespostaIA(RESERVA, "corpo qualquer")).rejects.toSatisfy((erro: unknown) => {
      expect(erro).toBeInstanceOf(FalhaOpenAI);
      const mensagem = (erro as Error).message;
      expect(mensagem).not.toContain("sk-proj");
      expect(mensagem).toContain("HTTP 401");
      expect((erro as FalhaOpenAI).permanente).toBe(true);
      return true;
    });
  });

  it("JSON inválido na resposta: mensagem fixa, nunca o SyntaxError do Node com trecho da saída do modelo", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-proj-segredo-de-teste-nao-real");
    global.fetch = vi.fn(
      async () => new Response(JSON.stringify({ choices: [{ message: { content: "{ não é json, contém dados confidenciais do hóspede" } }] }), { status: 200 })
    ) as unknown as typeof fetch;
    await expect(interpretarRespostaIA(RESERVA, "corpo qualquer")).rejects.toSatisfy((erro: unknown) => {
      expect(erro).toBeInstanceOf(FalhaOpenAI);
      expect((erro as Error).message).toBe("Resposta da OpenAI não é JSON válido.");
      expect((erro as FalhaOpenAI).permanente).toBe(true);
      return true;
    });
  });

  // Codex (achado médio): sem timeout, uma chamada pendurada à OpenAI
  // consumia todo o orçamento de tempo de uma execução.
  it("aplica um timeout (AbortSignal) na chamada", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-proj-segredo-de-teste-nao-real");
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 })
    );
    global.fetch = fetchMock;
    await interpretarRespostaIA(RESERVA, "corpo qualquer").catch(() => undefined);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
