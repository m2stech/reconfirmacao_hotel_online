// M15.1 — consistência cronológica das confirmações por acomodação
// (PRD M15.1 §6 / RF08 / 21.5).
//
// O acúmulo do M15 (`aplicarAcomodacoes`) foi separado em duas etapas:
// 1. `extrairContribuicao` — o que ESTA mensagem informa, validado, sem
//    depender do estado anterior (gravado em hotel_replies.acomodacoes_da_mensagem);
// 2. `aplicarContribuicao` — consolida a contribuição sobre o estado anterior.
// A composição das duas é exatamente o comportamento do M15.
//
// Com a contribuição guardada, uma mensagem recuperada fora de ordem pode ser
// inserida na posição correta (ordem de RECEBIMENTO) e as respostas
// posteriores recalculadas (`reencadearEstados`). Respostas anteriores ao
// M15.1 não têm contribuição separada: são PONTOS FIXOS — o estado gravado
// nelas já refletia tudo o que o fornecedor dissera até ali; nunca são
// recalculadas, e o reencadeamento para nelas. Informação recuperada que um
// ponto fixo posterior impede de refletir vira CONFLITO no relatório da
// recuperação — nunca é descartada em silêncio.
//
// Puro (sem banco/rede).

import type { DadosReservaParaIA } from "@/lib/openai/client";
import type { ReservaConfirmada, TipoPendencia } from "@/lib/openai/schema";
import type { InterpretacaoComMetadados } from "./regex-fallback";
import {
  consolidarAcomodacoes,
  ehMultiacomodacaoParaIA,
  estadoInicial,
  lerEstadoAcumulado,
  resumirAcomodacoes,
  validarAcomodacoesInterpretadas,
  type AcomodacaoInterpretada,
  type AcomodacaoParaIA,
  type EstadoAcomodacao,
} from "./acomodacoes";
import { simNaoParaBooleano } from "./mapping";
import { compararInstantes } from "@/lib/graph/correspondencia";

const PENDENCIA_ACOMODACOES_INCONSISTENTES = "IA retornou acomodações inconsistentes — revisar manualmente";
const PENDENCIA_ACOMODACOES_DIVERGENTE = "Resposta pode não se referir a esta reserva — confirmações por acomodação não registradas";
const PENDENCIA_ACOMODACOES_CONTRADITORIA = "IA indicou acomodações confirmadas sem confirmar a reserva — confirmações não registradas, revisar manualmente";
const PENDENCIA_ACOMODACOES_NAO_DETALHADAS = "Resposta confirma a reserva sem detalhar as acomodações/quartos — revisar manualmente";

/** Contribuição de UMA mensagem (gravada em `acomodacoes_da_mensagem`). */
export type ContribuicaoMensagem = {
  versao: 1;
  itens: AcomodacaoInterpretada[];
  pendenciasExtras: string[];
  /** Pendência própria da interpretação (antes do acúmulo). */
  pendenciaBase: string | null;
  tipoPendenciaBase: TipoPendencia;
};

/** Etapa 1 — independente do estado anterior. null = reserva de 1 acomodação/1 quarto. */
export function extrairContribuicao(analise: InterpretacaoComMetadados, reserva: DadosReservaParaIA): ContribuicaoMensagem | null {
  const acomodacoes = reserva.acomodacoes ?? [];
  if (!ehMultiacomodacaoParaIA(acomodacoes)) return null;

  const pendenciasExtras: string[] = [];
  let itens = analise.acomodacoes ?? [];

  const validacao = validarAcomodacoesInterpretadas(itens, acomodacoes, analise.confirmacoes_multiplas);
  if (validacao.ok && analise.correspondencia_reserva === "DIVERGENTE" && itens.length > 0) {
    // Resposta que pode ser de outra reserva nunca avança o estado acumulado.
    itens = [];
    pendenciasExtras.push(PENDENCIA_ACOMODACOES_DIVERGENTE);
  } else if (validacao.ok && analise.reserva_confirmada !== "SIM" && itens.some((item) => item.reserva_confirmada === "SIM")) {
    // Veredito geral contradiz as acomodações: confirmações descartadas (recusas mantidas).
    itens = itens.filter((item) => item.reserva_confirmada !== "SIM");
    pendenciasExtras.push(PENDENCIA_ACOMODACOES_CONTRADITORIA);
  }
  if (!validacao.ok) {
    itens = [];
    pendenciasExtras.push(`${PENDENCIA_ACOMODACOES_INCONSISTENTES} (${validacao.motivo})`);
  } else if (itens.length === 0 && analise._metodoInterpretacao !== "AUTOMATICA") {
    if (analise.reserva_confirmada === "NAO") {
      // Recusa/cancelamento genérico da reserva vale para todas as acomodações.
      itens = acomodacoes.map((a) => ({
        acomodacao: a.acomodacao,
        reserva_confirmada: "NAO" as const,
        regime_alimentar_confirmado: "INDEFINIDO" as const,
        quartos_confirmados: null,
        numeros_confirmacao: [],
      }));
    } else if (analise.reserva_confirmada === "SIM") {
      pendenciasExtras.push(PENDENCIA_ACOMODACOES_NAO_DETALHADAS);
    }
  }

  return {
    versao: 1,
    itens: itens.map((i) => ({ ...i, numeros_confirmacao: [...i.numeros_confirmacao] })),
    pendenciasExtras,
    pendenciaBase: analise.pendencia,
    tipoPendenciaBase: analise.tipo_pendencia,
  };
}

export type ResultadoAplicacao = {
  estado: EstadoAcomodacao[];
  reservaConfirmada: ReservaConfirmada;
  regimeAlimentarConfirmado: ReservaConfirmada;
  pendencia: string | null;
  tipoPendencia: TipoPendencia;
};

/** Etapa 2 — consolida a contribuição sobre o estado anterior. */
export function aplicarContribuicao(
  anterior: readonly EstadoAcomodacao[],
  contribuicao: ContribuicaoMensagem
): ResultadoAplicacao {
  const estado = consolidarAcomodacoes(anterior, contribuicao.itens);
  const pendenciasExtras = [...contribuicao.pendenciasExtras];
  // Conclusão de uma acomodação parcial (ex. 1 de 2 → 2 de 2) exige evidência
  // nova (número de confirmação ainda não registrado): a IA informa o
  // acumulado e poderia contar duas vezes uma reconfirmação do mesmo quarto.
  for (const novo of estado) {
    const antes = anterior.find((e) => e.acomodacao === novo.acomodacao);
    if (antes?.situacao !== "PARCIAL" || novo.situacao !== "CONFIRMADA") continue;
    const numerosNovos = novo.numeros_confirmacao.filter((n) => !antes.numeros_confirmacao.includes(n));
    if (numerosNovos.length === 0) {
      pendenciasExtras.push(`Acomodação ${novo.acomodacao}: confirmação dos quartos restantes sem número de confirmação novo — revisar`);
    }
  }
  const resumo = resumirAcomodacoes(estado);
  const pendencias = [contribuicao.pendenciaBase, ...pendenciasExtras, ...resumo.pendencias].filter(
    (texto): texto is string => Boolean(texto && texto.trim())
  );
  const temPendenciaNova = pendenciasExtras.length > 0 || resumo.pendencias.length > 0;

  return {
    estado,
    // Problema nesta resposta (bloco inconsistente, contraditório, divergente
    // ou conclusão sem evidência) nunca deixa a reserva CONFIRMADA na view.
    reservaConfirmada: pendenciasExtras.length > 0 && resumo.reservaConfirmada === "SIM" ? "INDEFINIDO" : resumo.reservaConfirmada,
    regimeAlimentarConfirmado: resumo.regimeAlimentarConfirmado,
    pendencia: pendencias.length > 0 ? pendencias.join("; ") : null,
    tipoPendencia: temPendenciaNova && contribuicao.tipoPendenciaBase === "NENHUMA" ? "INFORMACAO_INCOMPLETA" : contribuicao.tipoPendenciaBase,
  };
}

/** Composição das duas etapas = acúmulo do M15 (mesmo resultado). */
export function aplicarAcomodacoes(
  analise: InterpretacaoComMetadados,
  reserva: DadosReservaParaIA,
  estadoAnterior: EstadoAcomodacao[] | null | undefined
): { analise: InterpretacaoComMetadados; estado: EstadoAcomodacao[] | null; contribuicao: ContribuicaoMensagem | null } {
  const contribuicao = extrairContribuicao(analise, reserva);
  if (!contribuicao) return { analise, estado: null, contribuicao: null };
  const anterior = estadoAnterior ?? estadoInicial(reserva.acomodacoes ?? []);
  const r = aplicarContribuicao(anterior, contribuicao);
  return {
    estado: r.estado,
    contribuicao,
    analise: {
      ...analise,
      reserva_confirmada: r.reservaConfirmada,
      regime_alimentar_confirmado: r.regimeAlimentarConfirmado,
      pendencia: r.pendencia,
      tipo_pendencia: r.tipoPendencia,
    },
  };
}

// ---------------------------------------------------------------------------
// Reencadeamento
// ---------------------------------------------------------------------------

const contribuicaoSchemaMinimo = (valor: unknown): valor is ContribuicaoMensagem => {
  if (!valor || typeof valor !== "object") return false;
  const v = valor as Record<string, unknown>;
  return v.versao === 1 && Array.isArray(v.itens) && Array.isArray(v.pendenciasExtras);
};

/** Lê `acomodacoes_da_mensagem` gravado; null = ponto fixo (legado ou formato desconhecido). */
export function lerContribuicao(valor: unknown): ContribuicaoMensagem | null {
  return contribuicaoSchemaMinimo(valor) ? valor : null;
}

/** Resposta já gravada da reserva, como a leitura a carrega para reencadear. */
export type RespostaGravada = {
  id: string;
  recebidoEm: string;
  createdAt: string;
  confirmacoesAcomodacoes: unknown;
  acomodacoesDaMensagem: unknown;
  reservaConfirmada: boolean | null;
  regimeAlimentarConfirmado: boolean | null;
  pendencias: string | null;
  /**
   * Codex A3: um aviso automático (M15.1) grava `acomodacoesDaMensagem: null`
   * porque não tem NADA a contribuir — não porque é um ponto fixo legado
   * (pré-M15.1, que também grava null, mas porque o conceito não existia).
   * Sem distinguir os dois casos pelo método, o reencadeamento tratava um
   * aviso entre uma recuperação e uma confirmação posterior como uma parede
   * que impedia a informação recuperada de alcançar a confirmação — mesmo o
   * aviso não tendo NENHUMA informação própria para proteger.
   */
  metodo: string;
};

export type AtualizacaoReencadeada = {
  id: string;
  confirmacoes_acomodacoes: EstadoAcomodacao[];
  reserva_confirmada: boolean | null;
  regime_alimentar_confirmado: boolean | null;
  pendencias: string | null;
};

export type ConflitoCronologico = {
  /** Resposta posterior (ponto fixo) que impede refletir a informação recuperada. */
  pontoFixoId: string;
  motivo: string;
};

export type ResultadoReencadeamento = {
  /** Estado de partida da nova mensagem (posição cronológica correta). */
  estadoAnterior: EstadoAcomodacao[];
  /** Respostas posteriores recalculadas (só do M15.1, até o próximo ponto fixo). */
  atualizacoes: AtualizacaoReencadeada[];
  conflitos: ConflitoCronologico[];
  /** A nova mensagem é a mais recente da reserva (sem posteriores). */
  ehAPonta: boolean;
};

function ordenar(respostas: readonly RespostaGravada[]): RespostaGravada[] {
  return [...respostas].sort((a, b) => compararInstantes(a.recebidoEm, b.recebidoEm) || compararInstantes(a.createdAt, b.createdAt));
}

function mesmoEstado(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Posiciona uma nova mensagem (recebida em `recebidoEm`, com `contribuicao`)
 * entre as respostas já gravadas da reserva e recalcula as POSTERIORES do
 * M15.1 até o primeiro ponto fixo. Empate de recebimento: a nova entra depois
 * das existentes (que foram gravadas antes).
 */
export function reencadearEstados(params: {
  respostas: readonly RespostaGravada[];
  acomodacoes: readonly AcomodacaoParaIA[];
  recebidoEm: string;
  contribuicao: ContribuicaoMensagem;
}): ResultadoReencadeamento & { estadoNovo: ResultadoAplicacao } {
  const ordenadas = ordenar(params.respostas);
  const anteriores = ordenadas.filter((r) => compararInstantes(r.recebidoEm, params.recebidoEm) <= 0);
  const posteriores = ordenadas.filter((r) => compararInstantes(r.recebidoEm, params.recebidoEm) > 0);

  // Estado de partida: o gravado na resposta anterior mais recente que tenha
  // estado por acomodação (legado sem estado ⇒ estado inicial).
  const baseAnterior = [...anteriores].reverse().find((r) => r.confirmacoesAcomodacoes != null);
  const estadoAnterior = baseAnterior
    ? lerEstadoAcumulado(baseAnterior.confirmacoesAcomodacoes, params.acomodacoes)
    : estadoInicial(params.acomodacoes);

  const estadoNovo = aplicarContribuicao(estadoAnterior, params.contribuicao);
  const atualizacoes: AtualizacaoReencadeada[] = [];
  const conflitos: ConflitoCronologico[] = [];

  let corrente = estadoNovo.estado;
  let mudouAlgo = !mesmoEstado(estadoNovo.estado, estadoAnterior);
  for (const posterior of posteriores) {
    if (posterior.metodo === "aviso_automatico") {
      // Sem nenhuma contribuição própria: passa por ele sem recalcular NEM
      // tratar como parede — a recuperação precisa alcançar o próximo ponto
      // real (contribuição do M15.1 ou ponto fixo legado) através dele.
      continue;
    }
    const contribuicao = lerContribuicao(posterior.acomodacoesDaMensagem);
    if (!contribuicao) {
      // Ponto fixo (legado, pré-M15.1): não recalculado; se a informação
      // nova ainda não estava refletida no estado gravado nele, é conflito
      // (relatório).
      if (mudouAlgo && posterior.confirmacoesAcomodacoes != null) {
        const gravado = lerEstadoAcumulado(posterior.confirmacoesAcomodacoes, params.acomodacoes);
        const naoRefletida = informacaoNaoRefletida(corrente, gravado);
        if (naoRefletida.length > 0) {
          conflitos.push({ pontoFixoId: posterior.id, motivo: naoRefletida.join("; ") });
        }
      } else if (mudouAlgo) {
        conflitos.push({ pontoFixoId: posterior.id, motivo: "Resposta posterior anterior ao M15.1 sem estado por acomodação" });
      }
      break;
    }
    const r = aplicarContribuicao(corrente, contribuicao);
    const atualizacao: AtualizacaoReencadeada = {
      id: posterior.id,
      confirmacoes_acomodacoes: r.estado,
      reserva_confirmada: simNaoParaBooleano(r.reservaConfirmada),
      regime_alimentar_confirmado: simNaoParaBooleano(r.regimeAlimentarConfirmado),
      pendencias: r.pendencia,
    };
    const inalterada =
      mesmoEstado(r.estado, lerEstadoAcumulado(posterior.confirmacoesAcomodacoes, params.acomodacoes)) &&
      atualizacao.reserva_confirmada === posterior.reservaConfirmada &&
      atualizacao.regime_alimentar_confirmado === posterior.regimeAlimentarConfirmado &&
      (atualizacao.pendencias ?? null) === (posterior.pendencias ?? null);
    corrente = r.estado;
    if (inalterada) {
      // Determinístico: se esta não mudou, nenhuma posterior muda.
      mudouAlgo = false;
      break;
    }
    mudouAlgo = true;
    atualizacoes.push(atualizacao);
  }

  return { estadoAnterior, estadoNovo, atualizacoes, conflitos, ehAPonta: posteriores.length === 0 };
}

/** Itens do estado `recuperado` que o estado `gravado` (ponto fixo) não reflete. */
function informacaoNaoRefletida(recuperado: readonly EstadoAcomodacao[], gravado: readonly EstadoAcomodacao[]): string[] {
  const motivos: string[] = [];
  for (const r of recuperado) {
    const g = gravado.find((e) => e.acomodacao === r.acomodacao);
    if (!g) continue;
    const numerosAusentes = r.numeros_confirmacao.filter((n) => !g.numeros_confirmacao.includes(n));
    if (numerosAusentes.length > 0) motivos.push(`Acomodação ${r.acomodacao}: número(s) ${numerosAusentes.join(", ")} não refletido(s)`);
    if (r.reserva_confirmada !== "INDEFINIDO" && g.reserva_confirmada === "INDEFINIDO") {
      motivos.push(`Acomodação ${r.acomodacao}: veredito ${r.reserva_confirmada} não refletido`);
    }
  }
  return motivos;
}

/**
 * Reserva de 1 acomodação/1 quarto: uma resposta antiga recuperada nunca
 * vira a ponta (o status usa a mais recente por recebimento). Se ela traz
 * número de confirmação ou veredito ausentes da resposta relevante mais
 * recente, é conflito para o relatório (nunca descartado em silêncio).
 */
export function conflitoUmaAcomodacao(
  recuperada: { numeros: readonly string[]; reservaConfirmada: boolean | null },
  maisRecente: { id: string; numeros: readonly string[]; reservaConfirmada: boolean | null } | null
): ConflitoCronologico | null {
  if (!maisRecente) return null;
  const motivos: string[] = [];
  const ausentes = recuperada.numeros.filter((n) => !maisRecente.numeros.includes(n));
  if (ausentes.length > 0) motivos.push(`número(s) ${ausentes.join(", ")} ausente(s) da resposta mais recente`);
  if (recuperada.reservaConfirmada !== null && maisRecente.reservaConfirmada === null) {
    motivos.push(`veredito ${recuperada.reservaConfirmada ? "confirmada" : "não confirmada"} ausente da resposta mais recente`);
  }
  return motivos.length > 0 ? { pontoFixoId: maisRecente.id, motivo: motivos.join("; ") } : null;
}
