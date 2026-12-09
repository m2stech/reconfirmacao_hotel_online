import { describe, expect, it } from "vitest";
import { montarDadosIA, validarInterpretacao, type DadosReservaParaIA } from "./client";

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
