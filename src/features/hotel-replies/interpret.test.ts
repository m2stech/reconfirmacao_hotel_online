import { describe, expect, it, vi } from "vitest";
import type { DadosReservaParaIA } from "@/lib/openai/client";

const RESERVA: DadosReservaParaIA = {
  hotel: "Hotel Fictício Praia Azul",
  localizador: "9QGJZN",
  hospedes: "Hóspede Fictício Um, Hóspede Fictício Dois",
  dataCheckin: "10/12/2026",
  dataCheckout: "15/12/2026",
  regimeAlimentar: "Café da manhã",
  fornecedor: "Fornecedor Fictício Turismo",
};

describe("interpretarResposta (orquestração: automática -> regex -> IA, PRD §12.5 nunca chama API real em teste)", () => {
  it("mensagem automática (out-of-office) nunca chega a chamar a IA", async () => {
    vi.resetModules();
    const interpretarRespostaIAMock = vi.fn();
    vi.doMock("@/lib/openai/client", async () => {
      const real = await vi.importActual<typeof import("@/lib/openai/client")>("@/lib/openai/client");
      return { ...real, interpretarRespostaIA: interpretarRespostaIAMock };
    });

    const { interpretarResposta } = await import("./interpret");
    const resultado = await interpretarResposta(
      {
        assunto: "Out of Office",
        remetente: "reservas@hotel.test",
        cabecalhoAutoSubmitted: null,
        cabecalhoPrecedence: null,
        corpoHtmlOuPreview: "<p>Estou fora do escritório.</p>",
      },
      RESERVA
    );

    expect(interpretarRespostaIAMock).not.toHaveBeenCalled();
    expect(resultado.analise._metodoInterpretacao).toBe("AUTOMATICA");
    // M15.1: aviso automático não gera revisão nem efeito no status.
    expect(resultado.classificacao.classe).toBe("aviso_automatico");
    expect(resultado.statusInterpretacao).toBe("OK");
    vi.doUnmock("@/lib/openai/client");
  });

  it("resposta em formato estruturado é resolvida via regex, sem chamar a IA", async () => {
    vi.resetModules();
    const interpretarRespostaIAMock = vi.fn();
    vi.doMock("@/lib/openai/client", async () => {
      const real = await vi.importActual<typeof import("@/lib/openai/client")>("@/lib/openai/client");
      return { ...real, interpretarRespostaIA: interpretarRespostaIAMock };
    });

    const { interpretarResposta } = await import("./interpret");
    const resultado = await interpretarResposta(
      {
        assunto: "Re: Reconfirmação 9QGJZN",
        remetente: "reservas@hotel.test",
        cabecalhoAutoSubmitted: null,
        cabecalhoPrecedence: null,
        corpoHtmlOuPreview: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: HCN-555</p><p>Pagamento: Pago</p>",
      },
      RESERVA
    );

    expect(interpretarRespostaIAMock).not.toHaveBeenCalled();
    expect(resultado.analise._metodoInterpretacao).toBe("REGEX");
    expect(resultado.analise.numero_confirmacao_hotel).toBe("HCN-555");
    vi.doUnmock("@/lib/openai/client");
  });

  it("resposta em texto livre recorre à IA (mockada) e aplica pós-processamento", async () => {
    vi.resetModules();
    const interpretarRespostaIAMock = vi.fn().mockResolvedValue({
      analise: {
        reserva_confirmada: "SIM",
        regime_alimentar_confirmado: "SIM",
        numero_confirmacao_hotel: null,
        confirmacoes_multiplas: [],
        status_pagamento: "PAGO",
        correspondencia_reserva: "CONFIRMADA",
        divergencias: [],
        evidencias_confirmacao: ["Reserva confirmada em texto corrido."],
        tipo_pendencia: "NENHUMA",
        pendencia: null,
        resumo_resposta: "Reserva confirmada pelo hotel.",
        confianca: 0.92,
      },
      consumo: { inputTokens: 500, outputTokens: 120, totalTokens: 620, custoUsd: 0.000073 },
    });
    vi.doMock("@/lib/openai/client", async () => {
      const real = await vi.importActual<typeof import("@/lib/openai/client")>("@/lib/openai/client");
      return { ...real, interpretarRespostaIA: interpretarRespostaIAMock };
    });

    const { interpretarResposta } = await import("./interpret");
    const resultado = await interpretarResposta(
      {
        assunto: "Re: Reconfirmação 9QGJZN",
        remetente: "reservas@hotel.test",
        cabecalhoAutoSubmitted: null,
        cabecalhoPrecedence: null,
        corpoHtmlOuPreview: "<p>Confirmamos a reserva com HCN interno: 778899.</p><p>Café da manhã incluso.</p>",
      },
      RESERVA
    );

    expect(interpretarRespostaIAMock).toHaveBeenCalledTimes(1);
    expect(resultado.analise._metodoInterpretacao).toBe("OPENAI");
    // fallback regex de número de confirmação deve ter preenchido o campo que a IA deixou vazio
    expect(resultado.analise.numero_confirmacao_hotel).toBe("778899");
    expect(resultado.statusInterpretacao).toBe("OK");
    vi.doUnmock("@/lib/openai/client");
  });
});

describe("interpretarResposta — M15 acomodações (IA mockada)", () => {
  const RESERVA_MULTI: DadosReservaParaIA = {
    ...RESERVA,
    acomodacoes: [
      { acomodacao: 1, localizadorExterno: "EXT-1", categoria: "Standard", regimeAlimentar: "BB", hospedes: ["Hóspede Fictício Um", "Hóspede Fictício Dois"], quantidadeHabitacoes: 2 },
      { acomodacao: 2, localizadorExterno: "EXT-2", categoria: "Suite", regimeAlimentar: "BB", hospedes: ["Hóspede Fictício Três"], quantidadeHabitacoes: 1 },
    ],
  };
  const MENSAGEM = {
    assunto: "Re: Reconfirmação 9QGJZN",
    remetente: "reservas@hotel.test",
    cabecalhoAutoSubmitted: null,
    cabecalhoPrecedence: null,
    corpoHtmlOuPreview: "<p>Texto livre do hotel sobre a reserva.</p>",
  };

  function analiseIA(parcial: Record<string, unknown>) {
    return {
      analise: {
        reserva_confirmada: "SIM",
        regime_alimentar_confirmado: "SIM",
        numero_confirmacao_hotel: null,
        confirmacoes_multiplas: [],
        status_pagamento: "PAGO",
        correspondencia_reserva: "CONFIRMADA",
        divergencias: [],
        evidencias_confirmacao: ["Confirmado."],
        tipo_pendencia: "NENHUMA",
        pendencia: null,
        resumo_resposta: "Resposta do hotel.",
        confianca: 0.9,
        acomodacoes: [],
        ...parcial,
      },
      consumo: { inputTokens: 1, outputTokens: 1, totalTokens: 2, custoUsd: 0 },
    };
  }

  async function interpretarCom(resposta: ReturnType<typeof analiseIA>, estadoAnterior?: Parameters<typeof import("./interpret").interpretarResposta>[2]) {
    vi.resetModules();
    const mock = vi.fn().mockResolvedValue(resposta);
    vi.doMock("@/lib/openai/client", async () => ({ ...(await vi.importActual<object>("@/lib/openai/client")), interpretarRespostaIA: mock }));
    const { interpretarResposta } = await import("./interpret");
    const resultado = await interpretarResposta(MENSAGEM, RESERVA_MULTI, estadoAnterior);
    vi.doUnmock("@/lib/openai/client");
    expect(mock).toHaveBeenCalledTimes(1); // uma chamada por mensagem, nunca por acomodação
    return resultado;
  }

  const sim = (acomodacao: number, quartos: number | null, numeros: string[] = []) => ({
    acomodacao,
    reserva_confirmada: "SIM",
    regime_alimentar_confirmado: "SIM",
    quartos_confirmados: quartos,
    numeros_confirmacao: numeros,
  });

  it("confirmação parcial (1 de 2 quartos) → REVISAR, nunca CONFIRMADA; depois 2 de 2 → OK", async () => {
    const primeira = await interpretarCom(analiseIA({ acomodacoes: [sim(1, 1, ["HCN-1"]), sim(2, null, ["HCN-3"])] }));
    expect(primeira.analise.reserva_confirmada).toBe("INDEFINIDO");
    expect(primeira.statusInterpretacao).toBe("REVISAR");
    expect(primeira.analise.pendencia).toContain("Acomodação 1: 1 de 2 quartos confirmados");

    const segunda = await interpretarCom(analiseIA({ acomodacoes: [sim(1, 2, ["HCN-2"])] }), primeira.estadoAcomodacoes);
    expect(segunda.analise.reserva_confirmada).toBe("SIM");
    expect(segunda.estadoAcomodacoes?.map((e) => e.situacao)).toEqual(["CONFIRMADA", "CONFIRMADA"]);
  });

  it("bloco de acomodações inconsistente → REVISAR com pendência, estado anterior mantido", async () => {
    const resultado = await interpretarCom(analiseIA({ acomodacoes: [sim(7, null)] }));
    expect(resultado.statusInterpretacao).toBe("REVISAR");
    expect(resultado.analise.pendencia).toContain("acomodações inconsistentes");
    expect(resultado.estadoAcomodacoes?.every((e) => e.situacao === "PENDENTE")).toBe(true);
  });

  it("SIM genérico sem detalhar acomodações → REVISAR", async () => {
    const resultado = await interpretarCom(analiseIA({ acomodacoes: [] }));
    expect(resultado.analise.reserva_confirmada).toBe("INDEFINIDO");
    expect(resultado.statusInterpretacao).toBe("REVISAR");
  });

  it("resposta DIVERGENTE não avança o estado acumulado", async () => {
    const resultado = await interpretarCom(analiseIA({ correspondencia_reserva: "DIVERGENTE", divergencias: ["Hóspedes da resposta diferentes dos da reserva"], acomodacoes: [sim(1, 2), sim(2, null)] }));
    expect(resultado.analise.reserva_confirmada).not.toBe("SIM");
    expect(resultado.estadoAcomodacoes?.every((e) => e.situacao === "PENDENTE")).toBe(true);
    expect(resultado.statusInterpretacao).toBe("REVISAR");
  });

  it("veredito geral INDEFINIDO com acomodações SIM: confirmações descartadas", async () => {
    const resultado = await interpretarCom(analiseIA({ reserva_confirmada: "INDEFINIDO", acomodacoes: [sim(1, 2), sim(2, null)] }));
    expect(resultado.analise.reserva_confirmada).toBe("INDEFINIDO");
    expect(resultado.estadoAcomodacoes?.every((e) => e.situacao === "PENDENTE")).toBe(true);
  });

  it("conclusão de acomodação parcial sem número novo → REVISAR, reserva não fica SIM", async () => {
    const primeira = await interpretarCom(analiseIA({ acomodacoes: [sim(1, 1, ["HCN-1"]), sim(2, null, ["HCN-3"])] }));
    const repetida = await interpretarCom(analiseIA({ acomodacoes: [sim(1, 2, ["HCN-1"])] }), primeira.estadoAcomodacoes);
    expect(repetida.analise.reserva_confirmada).toBe("INDEFINIDO");
    expect(repetida.statusInterpretacao).toBe("REVISAR");
    expect(repetida.analise.pendencia).toContain("sem número de confirmação novo");
  });

  it("NAO genérico recusa todas as acomodações e zera o que estava confirmado", async () => {
    const confirmada = await interpretarCom(analiseIA({ acomodacoes: [sim(1, 2), sim(2, null)] }));
    expect(confirmada.analise.reserva_confirmada).toBe("SIM");
    const recusa = await interpretarCom(analiseIA({ reserva_confirmada: "NAO", acomodacoes: [] }), confirmada.estadoAcomodacoes);
    expect(recusa.analise.reserva_confirmada).toBe("NAO");
    expect(recusa.estadoAcomodacoes?.map((e) => [e.situacao, e.quartos_confirmados])).toEqual([
      ["RECUSADA", 0],
      ["RECUSADA", 0],
    ]);
  });
});
