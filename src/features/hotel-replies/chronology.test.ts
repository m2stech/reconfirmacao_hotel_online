// M15.1 — consistência cronológica (§6). Sintético.
import { describe, expect, it } from "vitest";
import type { AcomodacaoParaIA, AcomodacaoInterpretada, EstadoAcomodacao } from "./acomodacoes";
import { estadoInicial } from "./acomodacoes";
import {
  aplicarContribuicao,
  conflitoUmaAcomodacao,
  lerContribuicao,
  reencadearEstados,
  type ContribuicaoMensagem,
  type RespostaGravada,
} from "./chronology";

const ACOMODACOES: AcomodacaoParaIA[] = [
  { acomodacao: 1, localizadorExterno: null, categoria: "Std", regimeAlimentar: "BB", hospedes: ["Hóspede Um"], quantidadeHabitacoes: 1 },
  { acomodacao: 2, localizadorExterno: null, categoria: "Std", regimeAlimentar: "BB", hospedes: ["Hóspede Dois"], quantidadeHabitacoes: 1 },
];

function item(acomodacao: number, reserva: "SIM" | "NAO" | "INDEFINIDO", numeros: string[] = []): AcomodacaoInterpretada {
  return { acomodacao, reserva_confirmada: reserva, regime_alimentar_confirmado: reserva === "SIM" ? "SIM" : "INDEFINIDO", quartos_confirmados: null, numeros_confirmacao: numeros };
}

function contrib(itens: AcomodacaoInterpretada[]): ContribuicaoMensagem {
  return { versao: 1, itens, pendenciasExtras: [], pendenciaBase: null, tipoPendenciaBase: "NENHUMA" };
}

let seq = 0;
function gravada(recebidoEm: string, c: ContribuicaoMensagem | null, estado: EstadoAcomodacao[] | null, metodo = "ia"): RespostaGravada {
  seq += 1;
  return {
    id: `r${seq}`,
    recebidoEm,
    createdAt: `2026-12-31T00:00:${String(seq).padStart(2, "0")}Z`,
    confirmacoesAcomodacoes: estado,
    acomodacoesDaMensagem: c,
    reservaConfirmada: null,
    regimeAlimentarConfirmado: null,
    pendencias: null,
    metodo,
  };
}

const inicial = () => estadoInicial(ACOMODACOES);

describe("reencadearEstados", () => {
  it("recuperada ANTERIOR a uma confirmação parcial do M15.1: posterior recalculada e completa a reserva", () => {
    const cAcom2 = contrib([item(2, "SIM", ["HCN2"])]);
    const estadoPosterior = aplicarContribuicao(inicial(), cAcom2).estado;
    const posterior = gravada("2026-12-05T10:00:00Z", cAcom2, estadoPosterior);

    const r = reencadearEstados({
      respostas: [posterior],
      acomodacoes: ACOMODACOES,
      recebidoEm: "2026-12-03T10:00:00Z",
      contribuicao: contrib([item(1, "SIM", ["HCN1"])]),
    });
    expect(r.ehAPonta).toBe(false);
    expect(r.atualizacoes).toHaveLength(1);
    expect(r.atualizacoes[0].reserva_confirmada).toBe(true);
    expect(r.atualizacoes[0].confirmacoes_acomodacoes.map((e) => e.situacao)).toEqual(["CONFIRMADA", "CONFIRMADA"]);
    expect(r.conflitos).toEqual([]);
  });

  it("recuperada nunca apaga confirmação posterior (negativa antiga antes de confirmação total)", () => {
    const cTotal = contrib([item(1, "SIM", ["A"]), item(2, "SIM", ["B"])]);
    const posterior = gravada("2026-12-05T10:00:00Z", cTotal, aplicarContribuicao(inicial(), cTotal).estado);
    const r = reencadearEstados({
      respostas: [posterior],
      acomodacoes: ACOMODACOES,
      recebidoEm: "2026-12-02T10:00:00Z",
      contribuicao: contrib([item(1, "NAO"), item(2, "NAO")]),
    });
    // A confirmação total posterior continua valendo (SIM após NAO recomeça do zero).
    const recalculada = r.atualizacoes[0] ?? null;
    const estadoFinal = recalculada ? recalculada.confirmacoes_acomodacoes : (posterior.confirmacoesAcomodacoes as EstadoAcomodacao[]);
    expect(estadoFinal.map((e) => e.situacao)).toEqual(["CONFIRMADA", "CONFIRMADA"]);
  });

  it("ponto fixo legado no meio: reencadeamento para nele e conflito é reportado", () => {
    const cAcom2 = contrib([item(2, "SIM", ["HCN2"])]);
    const legado = gravada("2026-12-04T10:00:00Z", null, aplicarContribuicao(inicial(), cAcom2).estado);
    const depoisDoLegado = gravada("2026-12-06T10:00:00Z", contrib([]), aplicarContribuicao(inicial(), cAcom2).estado);
    const r = reencadearEstados({
      respostas: [depoisDoLegado, legado],
      acomodacoes: ACOMODACOES,
      recebidoEm: "2026-12-03T10:00:00Z",
      contribuicao: contrib([item(1, "SIM", ["HCN1"])]),
    });
    expect(r.atualizacoes).toEqual([]);
    expect(r.conflitos).toEqual([expect.objectContaining({ pontoFixoId: legado.id })]);
    expect(r.conflitos[0].motivo).toMatch(/HCN1/);
  });

  it("Codex A3: aviso automático (M15.1) entre uma recuperação e uma confirmação posterior é PULADO, não tratado como ponto fixo", () => {
    const cAcom2 = contrib([item(2, "SIM", ["HCN2"])]);
    const estadoComAcom2 = aplicarContribuicao(inicial(), cAcom2).estado;
    // Aviso automático sem contribuição (null), mas NÃO é ponto fixo legado.
    const aviso = gravada("2026-12-04T10:00:00Z", null, null, "aviso_automatico");
    const confirmacaoPosterior = gravada("2026-12-06T10:00:00Z", cAcom2, estadoComAcom2);
    const r = reencadearEstados({
      respostas: [confirmacaoPosterior, aviso],
      acomodacoes: ACOMODACOES,
      recebidoEm: "2026-12-03T10:00:00Z",
      contribuicao: contrib([item(1, "SIM", ["HCN1"])]),
    });
    // Sem conflito (o aviso não bloqueia) e a confirmação posterior É
    // recalculada com a acomodação 1 recuperada incorporada.
    expect(r.conflitos).toEqual([]);
    expect(r.atualizacoes).toHaveLength(1);
    expect(r.atualizacoes[0].id).toBe(confirmacaoPosterior.id);
    const estado = r.atualizacoes[0].confirmacoes_acomodacoes;
    expect(estado.find((e) => e.acomodacao === 1)?.situacao).toBe("CONFIRMADA");
    expect(estado.find((e) => e.acomodacao === 2)?.situacao).toBe("CONFIRMADA");
  });

  it("parte do estado da resposta anterior mais recente (posição cronológica)", () => {
    const c1 = contrib([item(1, "SIM", ["A"])]);
    const anterior = gravada("2026-12-01T10:00:00Z", c1, aplicarContribuicao(inicial(), c1).estado);
    const r = reencadearEstados({ respostas: [anterior], acomodacoes: ACOMODACOES, recebidoEm: "2026-12-02T10:00:00Z", contribuicao: contrib([item(2, "SIM", ["B"])]) });
    expect(r.ehAPonta).toBe(true);
    expect(r.estadoNovo.reservaConfirmada).toBe("SIM");
  });

  it("parcial do M15 preservada (1 de 2 quartos → REVISAR com pendência)", () => {
    const umaComDois: AcomodacaoParaIA[] = [{ ...ACOMODACOES[0], quantidadeHabitacoes: 2 }];
    const r = reencadearEstados({
      respostas: [],
      acomodacoes: umaComDois,
      recebidoEm: "2026-12-02T10:00:00Z",
      contribuicao: contrib([{ ...item(1, "SIM", ["A"]), quartos_confirmados: 1 }]),
    });
    expect(r.estadoNovo.estado[0].situacao).toBe("PARCIAL");
    expect(r.estadoNovo.reservaConfirmada).toBe("INDEFINIDO");
    expect(r.estadoNovo.pendencia).toMatch(/1 de 2 quartos/);
  });

  it("para cedo quando a posterior não muda", () => {
    const c = contrib([item(1, "SIM", ["A"])]);
    const calculado = aplicarContribuicao(inicial(), c);
    const p1 = { ...gravada("2026-12-05T10:00:00Z", c, calculado.estado), reservaConfirmada: null, regimeAlimentarConfirmado: null, pendencias: calculado.pendencia };
    const r = reencadearEstados({ respostas: [p1], acomodacoes: ACOMODACOES, recebidoEm: "2026-12-03T10:00:00Z", contribuicao: contrib([]) });
    expect(r.atualizacoes).toEqual([]);
  });
});

describe("lerContribuicao / conflitoUmaAcomodacao", () => {
  it("formato desconhecido = ponto fixo", () => {
    expect(lerContribuicao(null)).toBeNull();
    expect(lerContribuicao({ itens: [] })).toBeNull();
    expect(lerContribuicao(contrib([]))).not.toBeNull();
  });

  it("1 acomodação: HCN ou veredito ausentes da mais recente viram conflito", () => {
    expect(conflitoUmaAcomodacao({ numeros: ["X1"], reservaConfirmada: true }, { id: "m", numeros: [], reservaConfirmada: null })?.motivo).toMatch(/X1/);
    expect(conflitoUmaAcomodacao({ numeros: ["X1"], reservaConfirmada: true }, { id: "m", numeros: ["X1"], reservaConfirmada: true })).toBeNull();
    expect(conflitoUmaAcomodacao({ numeros: [], reservaConfirmada: null }, null)).toBeNull();
  });
});
