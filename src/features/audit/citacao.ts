// RF08.3/8.4 do PRD do M16: evitar repetir, no histórico do PDF, uma
// mensagem citada que já apareceu antes — mas de forma conservadora: só
// quando o final do corpo atual é uma cópia EXATA (substring idêntica) de
// uma mensagem já exibida. Qualquer caso incerto preserva o texto completo
// (nunca corta por heurística de marcador — isso é tarefa da interpretação
// em hotel-replies/text.ts, não da exportação de histórico).

const TAMANHO_MINIMO_PARA_DEDUPE = 40;

export type ResultadoRemocaoCitacao = {
  texto: string;
  referenciaSequencial: number | null;
};

/**
 * Remove de `corpoAtual` o trecho final que é cópia exata de uma mensagem já
 * exibida (`mensagensAnteriores`, na ordem cronológica em que aparecem no
 * PDF). Mensagens anteriores curtas (< TAMANHO_MINIMO_PARA_DEDUPE) nunca
 * disparam a remoção, para não cortar coincidências triviais ("Obrigado.").
 */
export function removerCitacaoExata(
  corpoAtual: string,
  mensagensAnteriores: { sequencial: number; texto: string }[]
): ResultadoRemocaoCitacao {
  for (const anterior of [...mensagensAnteriores].reverse()) {
    const textoAnterior = anterior.texto.trim();
    if (textoAnterior.length < TAMANHO_MINIMO_PARA_DEDUPE) continue;
    if (!corpoAtual.includes(textoAnterior)) continue;

    const indice = corpoAtual.lastIndexOf(textoAnterior);
    const restanteDepois = corpoAtual.slice(indice + textoAnterior.length).trim();
    // Só remove quando a cópia está "no final" (nada relevante depois dela)
    // — preserva integralmente quando há conteúdo novo abaixo do bloco citado.
    if (restanteDepois.length > 0) continue;

    const textoNovo = corpoAtual.slice(0, indice).trim();
    if (textoNovo.length === 0) {
      // O corpo inteiro é idêntico à mensagem anterior — mantém uma
      // referência explícita em vez de um documento vazio.
      return { texto: "", referenciaSequencial: anterior.sequencial };
    }
    return { texto: textoNovo, referenciaSequencial: anterior.sequencial };
  }
  return { texto: corpoAtual, referenciaSequencial: null };
}
