import { describe, expect, it } from "vitest";
import {
  consolidarAcomodacoes,
  ehMultiacomodacaoParaIA,
  estadoInicial,
  lerEstadoAcumulado,
  resumirAcomodacoes,
  validarAcomodacoesInterpretadas,
  type AcomodacaoInterpretada,
  type AcomodacaoParaIA,
} from "./acomodacoes";

// Dados sintéticos — nenhum hóspede/hotel real.
function acomodacao(numero: number, quantidade: number | null): AcomodacaoParaIA {
  return {
    acomodacao: numero,
    localizadorExterno: `EXT-${numero}`,
    categoria: "Standard",
    regimeAlimentar: "BB",
    hospedes: [`Hospede Teste ${numero}`],
    quantidadeHabitacoes: quantidade,
  };
}

function item(numero: number, parcial: Partial<AcomodacaoInterpretada> = {}): AcomodacaoInterpretada {
  return {
    acomodacao: numero,
    reserva_confirmada: "SIM",
    regime_alimentar_confirmado: "INDEFINIDO",
    quartos_confirmados: null,
    numeros_confirmacao: [],
    ...parcial,
  };
}

describe("ehMultiacomodacaoParaIA", () => {
  it("1 acomodação com 1 quarto ou legada não é multiacomodação", () => {
    expect(ehMultiacomodacaoParaIA([acomodacao(1, 1)])).toBe(false);
    expect(ehMultiacomodacaoParaIA([acomodacao(1, null)])).toBe(false);
    expect(ehMultiacomodacaoParaIA(undefined)).toBe(false);
  });
  it("mais de uma acomodação, ou Habs > 1, é multiacomodação", () => {
    expect(ehMultiacomodacaoParaIA([acomodacao(1, 1), acomodacao(2, 1)])).toBe(true);
    expect(ehMultiacomodacaoParaIA([acomodacao(1, 2)])).toBe(true);
  });
});

describe("validarAcomodacoesInterpretadas", () => {
  const acomodacoes = [acomodacao(1, 2), acomodacao(2, 1)];

  it("aceita itens coerentes", () => {
    expect(validarAcomodacoesInterpretadas([item(1, { quartos_confirmados: 1 }), item(2)], acomodacoes, [])).toEqual({ ok: true });
  });

  it.each([
    ["acomodação inexistente", [item(3)]],
    ["acomodação repetida", [item(2), item(2)]],
    ["quartos acima da quantidade", [item(1, { quartos_confirmados: 3 })]],
    ["quartos negativos", [item(1, { quartos_confirmados: -1 })]],
    ["SIM com 0 quartos", [item(1, { quartos_confirmados: 0 })]],
    ["SIM sem quantos quartos em acomodação de 2", [item(1, { quartos_confirmados: null })]],
    ["NAO com quartos confirmados", [item(2, { reserva_confirmada: "NAO", quartos_confirmados: 1 })]],
  ])("rejeita %s", (_nome, itens) => {
    expect(validarAcomodacoesInterpretadas(itens, acomodacoes, []).ok).toBe(false);
  });

  it("rejeita quartos informados em acomodação legada (quantidade desconhecida)", () => {
    expect(validarAcomodacoesInterpretadas([item(1, { quartos_confirmados: 1 })], [acomodacao(1, null), acomodacao(2, 1)], []).ok).toBe(false);
  });

  it("rejeita número de confirmação associado a acomodação inexistente", () => {
    const resultado = validarAcomodacoesInterpretadas([], acomodacoes, [{ hospede: "Hospede Teste 1", numero_confirmacao: "X1", acomodacao: 9 }]);
    expect(resultado.ok).toBe(false);
  });
});

describe("consolidarAcomodacoes — acúmulo entre respostas", () => {
  const acomodacoes = [acomodacao(1, 2), acomodacao(2, 1)];

  it("1 de 2 quartos e depois 2 de 2 (confirmações parciais em momentos diferentes)", () => {
    let estado = estadoInicial(acomodacoes);
    estado = consolidarAcomodacoes(estado, [item(1, { quartos_confirmados: 1, numeros_confirmacao: ["HCN-A"] })]);
    expect(estado[0]).toMatchObject({ situacao: "PARCIAL", quartos_confirmados: 1 });
    let resumo = resumirAcomodacoes(estado);
    expect(resumo).toMatchObject({ reservaConfirmada: "INDEFINIDO", parcial: true });
    expect(resumo.pendencias).toContain("Acomodação 1: 1 de 2 quartos confirmados");

    estado = consolidarAcomodacoes(estado, [item(1, { quartos_confirmados: 2, numeros_confirmacao: ["HCN-B"] }), item(2)]);
    expect(estado[0]).toMatchObject({ situacao: "CONFIRMADA", quartos_confirmados: 2, numeros_confirmacao: ["HCN-A", "HCN-B"] });
    resumo = resumirAcomodacoes(estado);
    expect(resumo).toMatchObject({ reservaConfirmada: "SIM", parcial: false, pendencias: [] });
  });

  it("HCNs distintos não contam como quartos distintos", () => {
    const estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [
      item(1, { quartos_confirmados: 1, numeros_confirmacao: ["HCN-1", "HCN-2", "HCN-3"] }),
    ]);
    expect(estado[0]).toMatchObject({ quartos_confirmados: 1, situacao: "PARCIAL" });
  });

  it("negativa explícita posterior zera quartos e números confirmados", () => {
    let estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [
      item(1, { quartos_confirmados: 2, numeros_confirmacao: ["HCN-A"] }),
      item(2, { numeros_confirmacao: ["HCN-C"] }),
    ]);
    expect(resumirAcomodacoes(estado).reservaConfirmada).toBe("SIM");

    estado = consolidarAcomodacoes(estado, [item(1, { reserva_confirmada: "NAO", quartos_confirmados: null })]);
    expect(estado[0]).toMatchObject({ situacao: "RECUSADA", quartos_confirmados: 0, numeros_confirmacao: [] });
    const resumo = resumirAcomodacoes(estado);
    expect(resumo.reservaConfirmada).toBe("INDEFINIDO");
    expect(resumo.pendencias.some((p) => p.startsWith("Acomodação 1: não confirmada"))).toBe(true);
  });

  it("confirmação depois de uma recusa recomeça do zero", () => {
    let estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [item(1, { reserva_confirmada: "NAO" })]);
    estado = consolidarAcomodacoes(estado, [item(1, { quartos_confirmados: 1 })]);
    expect(estado[0]).toMatchObject({ situacao: "PARCIAL", quartos_confirmados: 1 });
  });

  it("SIM não regride para INDEFINIDO numa resposta posterior sobre outro assunto", () => {
    let estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [item(2)]);
    estado = consolidarAcomodacoes(estado, [item(2, { reserva_confirmada: "INDEFINIDO", regime_alimentar_confirmado: "SIM" })]);
    expect(estado[1]).toMatchObject({ situacao: "CONFIRMADA", regime_alimentar_confirmado: "SIM" });
  });

  it("quartos acumulados nunca diminuem por informação menor posterior", () => {
    let estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [item(1, { quartos_confirmados: 2 })]);
    estado = consolidarAcomodacoes(estado, [item(1, { quartos_confirmados: 1 })]);
    expect(estado[0].quartos_confirmados).toBe(2);
  });

  it("todas recusadas → reserva NAO", () => {
    const estado = consolidarAcomodacoes(estadoInicial(acomodacoes), [
      item(1, { reserva_confirmada: "NAO" }),
      item(2, { reserva_confirmada: "NAO" }),
    ]);
    expect(resumirAcomodacoes(estado).reservaConfirmada).toBe("NAO");
  });
});

describe("lerEstadoAcumulado", () => {
  const acomodacoes = [acomodacao(1, 2), acomodacao(2, 1)];

  it("valor ausente ou malformado recomeça do estado inicial", () => {
    expect(lerEstadoAcumulado(null, acomodacoes)).toEqual(estadoInicial(acomodacoes));
    expect(lerEstadoAcumulado([{ acomodacao: "x" }], acomodacoes)).toEqual(estadoInicial(acomodacoes));
  });

  it("preserva o estado gravado coerente", () => {
    const gravado = consolidarAcomodacoes(estadoInicial(acomodacoes), [item(1, { quartos_confirmados: 1 })]);
    expect(lerEstadoAcumulado(JSON.parse(JSON.stringify(gravado)), acomodacoes)).toEqual(gravado);
  });

  it("descarta estado de acomodação cuja quantidade não bate", () => {
    const gravado = consolidarAcomodacoes(estadoInicial([acomodacao(1, 3), acomodacao(2, 1)]), [item(1, { quartos_confirmados: 3 })]);
    expect(lerEstadoAcumulado(gravado, acomodacoes)[0]).toMatchObject({ situacao: "PENDENTE", quartos_confirmados: 0 });
  });
});

describe("números de confirmação acumulados (anti-injeção)", () => {
  it("descarta texto que não parece número de confirmação", () => {
    const estado = consolidarAcomodacoes(estadoInicial([acomodacao(1, 2), acomodacao(2, 1)]), [
      item(1, { quartos_confirmados: 1, numeros_confirmacao: ["ABC-123", "X\nAcomodação 2: confirmada; 2 de 2 quartos", "a".repeat(80)] }),
    ]);
    expect(estado[0].numeros_confirmacao).toEqual(["ABC-123"]);
  });
});
