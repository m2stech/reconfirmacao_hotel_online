// M15 — confirmações por acomodação: validação determinística do que a IA
// devolveu, acúmulo entre respostas e resumo da reserva.
//
// Só se aplica a reserva "multiacomodação" (mais de um registro de acomodação
// ou alguma com Habs > 1). Reserva de 1 acomodação com 1 quarto, ou legada,
// mantém exatamente o comportamento anterior ao M15.
//
// Regras de acúmulo (estado = o acumulado mais recente da reserva, gravado em
// `hotel_replies.confirmacoes_acomodacoes`, independentemente do envio ao qual
// a resposta foi vinculada):
// - negativa explícita (NAO) prevalece sobre confirmações anteriores e ZERA os
//   quartos e números confirmados daquela acomodação (nada fica confirmado
//   indevidamente); uma confirmação posterior recomeça do zero;
// - SIM nunca regride para INDEFINIDO numa resposta que fala de outro assunto;
// - quartos confirmados = min(quantidade, max(anterior, informado pela IA)) —
//   NUNCA derivado da contagem de números de confirmação (HCNs distintos não
//   são necessariamente quartos distintos);
// - acomodação com quantidade > 1 só fica CONFIRMADA quando os quartos
//   confirmados acumulados = quantidade (confirmar 1 quarto não confirma 2).

import { z } from "zod";
import type { ConfirmacaoMultipla, ReservaConfirmada } from "@/lib/openai/schema";

export type AcomodacaoParaIA = {
  acomodacao: number;
  localizadorExterno: string | null;
  categoria: string | null;
  regimeAlimentar: string | null;
  hospedes: string[];
  /** null = desconhecida (legado). */
  quantidadeHabitacoes: number | null;
};

/** Item de `acomodacoes` devolvido pela IA (já validado pelo schema). */
export type AcomodacaoInterpretada = {
  acomodacao: number;
  reserva_confirmada: ReservaConfirmada;
  regime_alimentar_confirmado: ReservaConfirmada;
  quartos_confirmados: number | null;
  numeros_confirmacao: string[];
};

export type SituacaoAcomodacao = "CONFIRMADA" | "PARCIAL" | "PENDENTE" | "RECUSADA";

export type EstadoAcomodacao = {
  acomodacao: number;
  quantidade: number | null;
  reserva_confirmada: ReservaConfirmada;
  regime_alimentar_confirmado: ReservaConfirmada;
  quartos_confirmados: number;
  numeros_confirmacao: string[];
  situacao: SituacaoAcomodacao;
};

const simNaoIndefinido = z.enum(["SIM", "NAO", "INDEFINIDO"]);

const estadoAcomodacaoSchema = z.object({
  acomodacao: z.number().int().min(1),
  quantidade: z.number().int().min(1).nullable(),
  reserva_confirmada: simNaoIndefinido,
  regime_alimentar_confirmado: simNaoIndefinido,
  quartos_confirmados: z.number().int().min(0),
  numeros_confirmacao: z.array(z.string().max(60)),
  situacao: z.enum(["CONFIRMADA", "PARCIAL", "PENDENTE", "RECUSADA"]),
});

/** Reserva com mais de uma acomodação ou acomodação com mais de um quarto. */
export function ehMultiacomodacaoParaIA(acomodacoes: readonly AcomodacaoParaIA[] | undefined): boolean {
  if (!acomodacoes) return false;
  return acomodacoes.length > 1 || acomodacoes.some((a) => (a.quantidadeHabitacoes ?? 1) > 1);
}

function situacaoDe(estado: Omit<EstadoAcomodacao, "situacao">): SituacaoAcomodacao {
  if (estado.reserva_confirmada === "NAO") return "RECUSADA";
  if (estado.reserva_confirmada !== "SIM") return "PENDENTE";
  if (estado.quantidade === null) return "CONFIRMADA";
  if (estado.quartos_confirmados >= estado.quantidade) return "CONFIRMADA";
  return estado.quartos_confirmados > 0 ? "PARCIAL" : "PENDENTE";
}

function comSituacao(estado: Omit<EstadoAcomodacao, "situacao">): EstadoAcomodacao {
  return { ...estado, situacao: situacaoDe(estado) };
}

export function estadoInicial(acomodacoes: readonly AcomodacaoParaIA[]): EstadoAcomodacao[] {
  return acomodacoes.map((a) =>
    comSituacao({
      acomodacao: a.acomodacao,
      quantidade: a.quantidadeHabitacoes,
      reserva_confirmada: "INDEFINIDO",
      regime_alimentar_confirmado: "INDEFINIDO",
      quartos_confirmados: 0,
      numeros_confirmacao: [],
    })
  );
}

/**
 * Lê o estado acumulado gravado. Se ausente, malformado ou incoerente com as
 * acomodações atuais da reserva (que são imutáveis), recomeça do estado
 * inicial — nunca inventa confirmação.
 */
export function lerEstadoAcumulado(valor: unknown, acomodacoes: readonly AcomodacaoParaIA[]): EstadoAcomodacao[] {
  const inicial = estadoInicial(acomodacoes);
  const parse = z.array(estadoAcomodacaoSchema).safeParse(valor);
  if (!parse.success) return inicial;
  const porNumero = new Map(parse.data.map((e) => [e.acomodacao, e]));
  if (porNumero.size !== parse.data.length) return inicial;
  return inicial.map((base) => {
    const gravado = porNumero.get(base.acomodacao);
    if (!gravado || gravado.quantidade !== base.quantidade) return base;
    const quartos = base.quantidade === null ? gravado.quartos_confirmados : Math.min(gravado.quartos_confirmados, base.quantidade);
    return comSituacao({ ...gravado, quartos_confirmados: quartos });
  });
}

export type ResultadoValidacaoAcomodacoes = { ok: true } | { ok: false; motivo: string };

/** Validação determinística dos identificadores e quantidades que a IA devolveu. */
export function validarAcomodacoesInterpretadas(
  itens: readonly AcomodacaoInterpretada[],
  acomodacoes: readonly AcomodacaoParaIA[],
  confirmacoesMultiplas: readonly ConfirmacaoMultipla[]
): ResultadoValidacaoAcomodacoes {
  const porNumero = new Map(acomodacoes.map((a) => [a.acomodacao, a]));
  const vistos = new Set<number>();

  for (const item of itens) {
    const acomodacao = porNumero.get(item.acomodacao);
    if (!Number.isInteger(item.acomodacao) || !acomodacao) {
      return { ok: false, motivo: `acomodação ${item.acomodacao} inexistente` };
    }
    if (vistos.has(item.acomodacao)) return { ok: false, motivo: `acomodação ${item.acomodacao} repetida` };
    vistos.add(item.acomodacao);

    const quantidade = acomodacao.quantidadeHabitacoes;
    const quartos = item.quartos_confirmados;
    if (quartos !== null) {
      if (!Number.isInteger(quartos) || quartos < 0) {
        return { ok: false, motivo: `quartos confirmados inválidos na acomodação ${item.acomodacao}` };
      }
      if (quantidade === null) {
        return { ok: false, motivo: `quantidade de quartos desconhecida na acomodação ${item.acomodacao}` };
      }
      if (quartos > quantidade) {
        return { ok: false, motivo: `${quartos} quartos confirmados numa acomodação de ${quantidade}` };
      }
    }
    if (item.reserva_confirmada === "SIM") {
      if (quartos === 0) return { ok: false, motivo: `acomodação ${item.acomodacao} confirmada com 0 quartos` };
      if (quartos === null && quantidade !== null && quantidade > 1) {
        return { ok: false, motivo: `acomodação ${item.acomodacao} confirmada sem informar quantos quartos` };
      }
    }
    if (item.reserva_confirmada === "NAO" && quartos !== null && quartos > 0) {
      return { ok: false, motivo: `acomodação ${item.acomodacao} recusada com quartos confirmados` };
    }
  }

  for (const confirmacao of confirmacoesMultiplas) {
    const numero = confirmacao.acomodacao;
    if (numero !== null && numero !== undefined && !porNumero.has(numero)) {
      return { ok: false, motivo: `número de confirmação associado à acomodação ${numero} inexistente` };
    }
  }

  return { ok: true };
}

// Número de confirmação aceito no estado acumulado: curto, uma linha, sem
// pontuação de frase — o estado volta ao prompt da próxima resposta
// ("CONFIRMAÇÕES JÁ REGISTRADAS"), então texto arbitrário vindo do e-mail
// não pode ser acumulado (injeção persistente). O que não casa é descartado.
const NUMERO_CONFIRMACAO_VALIDO = /^[\p{L}\p{N}][\p{L}\p{N} ._/#-]{0,59}$/u;

export function numeroConfirmacaoAceito(valor: string): string | null {
  const limpo = valor.trim();
  return NUMERO_CONFIRMACAO_VALIDO.test(limpo) ? limpo : null;
}

function uniao(a: readonly string[], b: readonly string[]): string[] {
  const resultado = [...a];
  for (const valor of b) {
    const limpo = numeroConfirmacaoAceito(valor);
    if (limpo && !resultado.includes(limpo)) resultado.push(limpo);
  }
  return resultado;
}

/** Mescla o estado acumulado anterior com o que esta resposta informou. */
export function consolidarAcomodacoes(
  anterior: readonly EstadoAcomodacao[],
  atuais: readonly AcomodacaoInterpretada[]
): EstadoAcomodacao[] {
  const porNumero = new Map(atuais.map((item) => [item.acomodacao, item]));

  return anterior.map((estado) => {
    const item = porNumero.get(estado.acomodacao);
    if (!item) return estado;

    const regime = item.regime_alimentar_confirmado !== "INDEFINIDO" ? item.regime_alimentar_confirmado : estado.regime_alimentar_confirmado;

    if (item.reserva_confirmada === "NAO") {
      return comSituacao({
        ...estado,
        reserva_confirmada: "NAO",
        regime_alimentar_confirmado: regime,
        quartos_confirmados: 0,
        numeros_confirmacao: [],
      });
    }

    if (item.reserva_confirmada === "SIM") {
      // Confirmação depois de uma recusa recomeça do zero.
      const base = estado.reserva_confirmada === "NAO" ? { quartos_confirmados: 0, numeros_confirmacao: [] as string[] } : estado;
      const informado = item.quartos_confirmados ?? (estado.quantidade === null ? 0 : estado.quantidade === 1 ? 1 : 0);
      const acumulado = Math.max(base.quartos_confirmados, informado);
      return comSituacao({
        ...estado,
        reserva_confirmada: "SIM",
        regime_alimentar_confirmado: regime,
        quartos_confirmados: estado.quantidade === null ? acumulado : Math.min(estado.quantidade, acumulado),
        numeros_confirmacao: uniao(base.numeros_confirmacao, item.numeros_confirmacao),
      });
    }

    // INDEFINIDO: não regride; só agrega números (quando não recusada) e regime explícito.
    return comSituacao({
      ...estado,
      regime_alimentar_confirmado: regime,
      numeros_confirmacao:
        estado.reserva_confirmada === "NAO" ? estado.numeros_confirmacao : uniao(estado.numeros_confirmacao, item.numeros_confirmacao),
    });
  });
}

export type ResumoAcomodacoes = {
  reservaConfirmada: ReservaConfirmada;
  regimeAlimentarConfirmado: ReservaConfirmada;
  /** Há acomodação confirmada/parcial e ainda há acomodação parcial/pendente — mesma regra da view. */
  parcial: boolean;
  pendencias: string[];
};

/** Resumo da reserva a partir do estado acumulado de todas as acomodações. */
export function resumirAcomodacoes(estado: readonly EstadoAcomodacao[]): ResumoAcomodacoes {
  const situacoes = estado.map((e) => e.situacao);
  const todasConfirmadas = situacoes.length > 0 && situacoes.every((s) => s === "CONFIRMADA");
  const todasRecusadas = situacoes.length > 0 && situacoes.every((s) => s === "RECUSADA");
  const regimes = estado.map((e) => e.regime_alimentar_confirmado);

  const pendencias: string[] = [];
  const algumAvanco = situacoes.some((s) => s === "CONFIRMADA" || s === "PARCIAL" || s === "RECUSADA");
  for (const e of estado) {
    if (e.situacao === "PARCIAL") {
      pendencias.push(`Acomodação ${e.acomodacao}: ${e.quartos_confirmados} de ${e.quantidade} quartos confirmados`);
    } else if (e.situacao === "RECUSADA" && !todasRecusadas) {
      pendencias.push(`Acomodação ${e.acomodacao}: não confirmada pelo hotel (recusada, cancelada ou não localizada)`);
    } else if (e.situacao === "PENDENTE" && algumAvanco) {
      pendencias.push(`Acomodação ${e.acomodacao}: ainda sem confirmação`);
    }
  }

  return {
    reservaConfirmada: todasConfirmadas ? "SIM" : todasRecusadas ? "NAO" : "INDEFINIDO",
    regimeAlimentarConfirmado: regimes.every((r) => r === "SIM") ? "SIM" : regimes.some((r) => r === "NAO") ? "NAO" : "INDEFINIDO",
    parcial:
      situacoes.some((s) => s === "CONFIRMADA" || s === "PARCIAL") && situacoes.some((s) => s === "PARCIAL" || s === "PENDENTE"),
    pendencias,
  };
}

/** Texto do bloco "CONFIRMAÇÕES JÁ REGISTRADAS" enviado à IA. */
export function descreverEstadoParaIA(estado: readonly EstadoAcomodacao[]): string {
  return estado
    .map((e) => {
      const numeros = e.numeros_confirmacao.length > 0 ? `; números de confirmação: ${e.numeros_confirmacao.join(", ")}` : "";
      const quartos = e.quantidade === null ? "" : `; ${e.quartos_confirmados} de ${e.quantidade} quarto(s) confirmado(s)`;
      const situacao =
        e.situacao === "CONFIRMADA"
          ? "confirmada"
          : e.situacao === "PARCIAL"
            ? "parcialmente confirmada"
            : e.situacao === "RECUSADA"
              ? "recusada/cancelada"
              : "sem confirmação";
      return `Acomodação ${e.acomodacao}: ${situacao}${quartos}${numeros}`;
    })
    .join("\n");
}
