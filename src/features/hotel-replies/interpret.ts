import "server-only";

// Orquestração da interpretação de uma resposta de hotel — portado de
// respostas.py (`processar_mensagem`). Ordem: filtro de mensagem automática
// -> fallback regex -> IA (PRD §12.5, reduz custo de IA). Pós-processamento
// (fallback de número, correção de divergência, mapeamento de confirmação
// múltipla) sempre aplicado, independente do método.

import { interpretarRespostaIA, type DadosReservaParaIA } from "@/lib/openai/client";
import { ehMensagemAutomatica, type MensagemGraphParaFiltro } from "./automatic-message";
import { interpretarRespostaRegex, type InterpretacaoComMetadados } from "./regex-fallback";
import { aplicarFallbackExtracao, corrigirDivergenciaDeIdentificadores, mapearConfirmacaoCorreta } from "./postprocess";
import { analiseMensagemAutomatica, determinarStatusInterpretacao, type StatusInterpretacao } from "./status";
import { htmlParaTexto } from "./text";
import {
  consolidarAcomodacoes,
  ehMultiacomodacaoParaIA,
  estadoInicial,
  resumirAcomodacoes,
  validarAcomodacoesInterpretadas,
  type EstadoAcomodacao,
} from "./acomodacoes";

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
};

const PENDENCIA_ACOMODACOES_INCONSISTENTES = "IA retornou acomodações inconsistentes — revisar manualmente";
const PENDENCIA_ACOMODACOES_DIVERGENTE = "Resposta pode não se referir a esta reserva — confirmações por acomodação não registradas";
const PENDENCIA_ACOMODACOES_CONTRADITORIA = "IA indicou acomodações confirmadas sem confirmar a reserva — confirmações não registradas, revisar manualmente";
const PENDENCIA_ACOMODACOES_NAO_DETALHADAS = "Resposta confirma a reserva sem detalhar as acomodações/quartos — revisar manualmente";

/**
 * M15 — aplica o acúmulo por acomodação (só reserva multiacomodação). A
 * reserva só fica SIM quando todas as acomodações (e todos os quartos de
 * cada uma) estiverem confirmadas no estado acumulado; parcial vira
 * pendência → REVISAR. Nada é inventado: qualquer incoerência da IA zera a
 * contribuição desta resposta (estado anterior mantido) e vira pendência.
 */
function aplicarAcomodacoes(
  analise: InterpretacaoComMetadados,
  reserva: DadosReservaParaIA,
  estadoAnterior: EstadoAcomodacao[] | null | undefined
): { analise: InterpretacaoComMetadados; estado: EstadoAcomodacao[] | null } {
  const acomodacoes = reserva.acomodacoes ?? [];
  if (!ehMultiacomodacaoParaIA(acomodacoes)) return { analise, estado: null };

  const anterior = estadoAnterior ?? estadoInicial(acomodacoes);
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

  const estado = consolidarAcomodacoes(anterior, itens);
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
  const pendencias = [analise.pendencia, ...pendenciasExtras, ...resumo.pendencias].filter(
    (texto): texto is string => Boolean(texto && texto.trim())
  );
  const temPendenciaNova = pendenciasExtras.length > 0 || resumo.pendencias.length > 0;

  return {
    estado,
    analise: {
      ...analise,
      // Problema nesta resposta (bloco inconsistente, contraditório, divergente
      // ou conclusão sem evidência) nunca deixa a reserva CONFIRMADA na view.
      reserva_confirmada: pendenciasExtras.length > 0 && resumo.reservaConfirmada === "SIM" ? "INDEFINIDO" : resumo.reservaConfirmada,
      regime_alimentar_confirmado: resumo.regimeAlimentarConfirmado,
      pendencia: pendencias.length > 0 ? pendencias.join("; ") : null,
      tipo_pendencia: temPendenciaNova && analise.tipo_pendencia === "NENHUMA" ? "INFORMACAO_INCOMPLETA" : analise.tipo_pendencia,
    },
  };
}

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
  estadoAcomodacoesAnterior?: EstadoAcomodacao[] | null
): Promise<ResultadoInterpretacao> {
  if (ehMensagemAutomatica(mensagem)) {
    const { analise, estado } = aplicarAcomodacoes(analiseMensagemAutomatica(), reserva, estadoAcomodacoesAnterior);
    const corpoTexto = htmlParaTexto(mensagem.corpoHtmlOuPreview);
    return { analise, corpoTexto, statusInterpretacao: determinarStatusInterpretacao(analise), estadoAcomodacoes: estado };
  }

  const corpoTexto = htmlParaTexto(mensagem.corpoHtmlOuPreview);

  const analiseRegex = interpretarRespostaRegex(corpoTexto);
  let analise: InterpretacaoComMetadados;
  if (analiseRegex !== null) {
    analise = analiseRegex;
  } else {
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
  };
}
