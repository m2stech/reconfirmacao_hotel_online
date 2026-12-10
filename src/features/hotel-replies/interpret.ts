import "server-only";

// Orquestração da interpretação de uma resposta de hotel — portado de
// respostas.py (`processar_mensagem`). Ordem: filtro de mensagem automática
// -> fallback regex -> IA (PRD §12.5, reduz custo de IA). Pós-processamento
// (fallback de número, correção de divergência, mapeamento de confirmação
// múltipla) sempre aplicado, independente do método.

import { interpretarRespostaIA, type DadosReservaParaIA } from "@/lib/openai/client";
import type { MensagemGraphParaFiltro } from "./automatic-message";
import { interpretarRespostaRegex, type InterpretacaoComMetadados } from "./regex-fallback";
import { aplicarFallbackExtracao, corrigirDivergenciaDeIdentificadores, mapearConfirmacaoCorreta } from "./postprocess";
import { analiseAvisoAutomatico, analiseMensagemAutomatica, determinarStatusInterpretacao, type StatusInterpretacao } from "./status";
import { htmlParaTexto } from "./text";
import type { EstadoAcomodacao } from "./acomodacoes";
import { aplicarAcomodacoes, type ContribuicaoMensagem } from "./chronology";
import { classificarMensagem, type ClassificacaoMensagem } from "./message-classifier";

export type ResultadoInterpretacao = {
  analise: InterpretacaoComMetadados;
  corpoTexto: string;
  statusInterpretacao: StatusInterpretacao;
  /**
   * M15: estado ACUMULADO das confirmações por acomodação após esta resposta
   * (gravado em hotel_replies.confirmacoes_acomodacoes). null = reserva de 1
   * acomodação com 1 quarto ou legada (comportamento anterior preservado).
   */
  estadoAcomodacoes: EstadoAcomodacao[] | null;
  /** M15.1: contribuição desta mensagem (antes do acúmulo) — base do reencadeamento cronológico. */
  contribuicao: ContribuicaoMensagem | null;
  /** M15.1: classe da mensagem (aviso automático, falha de entrega, relevante). */
  classificacao: ClassificacaoMensagem;
};

/**
 * M15.1: a interpretação precisaria da IA, mas o chamador não permitiu
 * (orçamento esgotado ou simulação sem IA). A leitura ADIA a mensagem — não
 * é falha e não conta tentativa.
 */
export class InterpretacaoExigeIA extends Error {
  constructor() {
    super("Interpretação exige IA, não permitida nesta execução.");
    this.name = "InterpretacaoExigeIA";
  }
}

export type OpcoesInterpretacao = {
  /** Classe já calculada pela leitura (com todos os cabeçalhos). Ausente = calculada aqui com os cabeçalhos disponíveis. */
  classificacao?: ClassificacaoMensagem;
  /** false = nunca chama a IA (lança InterpretacaoExigeIA se o regex não bastar). Padrão true. */
  permitirIA?: boolean;
  /**
   * Chamado imediatamente antes de cada chamada à OpenAI: o orçamento conta a
   * tentativa, não o sucesso (chamada que falha depois de gerar tokens também
   * é cobrada).
   */
  aoChamarIA?: () => void;
};

/**
 * Interpreta uma mensagem recebida do hotel, já decidindo e aplicando o
 * método correto (automática / regex / IA) e todo o pós-processamento.
 * Nunca chama a IA para mensagem automática nem quando o regex reconhece o
 * formato estruturado — só o estritamente necessário.
 */
export async function interpretarResposta(
  mensagem: MensagemGraphParaFiltro & { corpoHtmlOuPreview: string },
  reserva: DadosReservaParaIA,
  /** M15: estado acumulado mais recente da reserva (null/ausente = nenhuma confirmação ainda). */
  estadoAcomodacoesAnterior?: EstadoAcomodacao[] | null,
  opcoes: OpcoesInterpretacao = {}
): Promise<ResultadoInterpretacao> {
  const corpoTexto = htmlParaTexto(mensagem.corpoHtmlOuPreview);
  const classificacao =
    opcoes.classificacao ??
    classificarMensagem({
      assunto: mensagem.assunto,
      remetente: mensagem.remetente,
      cabecalhos: { autoSubmitted: mensagem.cabecalhoAutoSubmitted, precedence: mensagem.cabecalhoPrecedence },
      textoNovo: corpoTexto,
    });

  if (classificacao.classe === "aviso_automatico") {
    // Sem IA, sem acúmulo, sem efeito no status (a view ignora o método).
    const analise = analiseAvisoAutomatico();
    return { analise, corpoTexto, statusInterpretacao: "OK", estadoAcomodacoes: null, contribuicao: null, classificacao };
  }

  if (classificacao.classe === "falha_entrega") {
    // Comportamento anterior preservado: REVISAR + revisão humana, sem IA.
    const { analise, estado, contribuicao } = aplicarAcomodacoes(analiseMensagemAutomatica(), reserva, estadoAcomodacoesAnterior);
    return { analise, corpoTexto, statusInterpretacao: determinarStatusInterpretacao(analise), estadoAcomodacoes: estado, contribuicao, classificacao };
  }

  const analiseRegex = interpretarRespostaRegex(corpoTexto);
  let analise: InterpretacaoComMetadados;
  if (analiseRegex !== null) {
    analise = analiseRegex;
  } else {
    if (opcoes.permitirIA === false) throw new InterpretacaoExigeIA();
    opcoes.aoChamarIA?.();
    const { analise: analiseIA, consumo } = await interpretarRespostaIA(reserva, corpoTexto);
    analise = { ...analiseIA, _metodoInterpretacao: "OPENAI", _consumo: consumo };
  }

  analise = { ...corrigirDivergenciaDeIdentificadores(aplicarFallbackExtracao(analise, corpoTexto)), _metodoInterpretacao: analise._metodoInterpretacao, _consumo: analise._consumo };

  const numeroFinal = mapearConfirmacaoCorreta(analise, reserva.hospedes);
  if (numeroFinal !== analise.numero_confirmacao_hotel) {
    analise = { ...analise, numero_confirmacao_hotel: numeroFinal };
  }

  const comAcomodacoes = aplicarAcomodacoes(analise, reserva, estadoAcomodacoesAnterior);
  analise = comAcomodacoes.analise;

  return {
    analise,
    corpoTexto,
    statusInterpretacao: determinarStatusInterpretacao(analise),
    estadoAcomodacoes: comAcomodacoes.estado,
    contribuicao: comAcomodacoes.contribuicao,
    classificacao,
  };
}
