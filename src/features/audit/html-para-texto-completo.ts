// Conversão de HTML para texto legível para o histórico completo do PDF
// (M16, PRD RF08.2). Ao contrário de `hotel-replies/text.ts` (que também
// corta histórico citado para fins de INTERPRETAÇÃO da resposta), esta
// função nunca remove conteúdo — preserva parágrafos, quebras de linha,
// listas, texto de tabelas e entidades especiais. O corpo já armazenado no
// banco (email_sends/broker_sends.corpo_html) nunca é modificado; só a
// apresentação no PDF é derivada aqui.

// Entidades nomeadas mais comuns em corpos de e-mail PT/ES/EN (acentos
// latinos e tipografia). Emails gerados pelo próprio sistema usam caracteres
// UTF-8 diretos (não entidades), mas um corpo citado de outro cliente de
// e-mail pode trazer qualquer uma destas — nunca deixar "&ccedil;" literal
// no PDF em vez de "ç".
const ENTIDADES_NOMEADAS: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  aacute: "á", Aacute: "Á", agrave: "à", Agrave: "À", acirc: "â", Acirc: "Â", atilde: "ã", Atilde: "Ã", auml: "ä", Auml: "Ä",
  eacute: "é", Eacute: "É", egrave: "è", Egrave: "È", ecirc: "ê", Ecirc: "Ê", euml: "ë", Euml: "Ë",
  iacute: "í", Iacute: "Í", igrave: "ì", Igrave: "Ì", icirc: "î", Icirc: "Î", iuml: "ï", Iuml: "Ï",
  oacute: "ó", Oacute: "Ó", ograve: "ò", Ograve: "Ò", ocirc: "ô", Ocirc: "Ô", otilde: "õ", Otilde: "Õ", ouml: "ö", Ouml: "Ö",
  uacute: "ú", Uacute: "Ú", ugrave: "ù", Ugrave: "Ù", ucirc: "û", Ucirc: "Û", uuml: "ü", Uuml: "Ü",
  ccedil: "ç", Ccedil: "Ç", ntilde: "ñ", Ntilde: "Ñ",
  euro: "€", copy: "©", reg: "®", trade: "™",
  hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·",
};

function decodificarEntidadesHtml(valor: string): string {
  return valor
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (match, nome: string) => ENTIDADES_NOMEADAS[nome] ?? match);
}

const TAGS_QUEBRA_LINHA = new Set(["br", "p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const TAGS_ITEM_LISTA = new Set(["li"]);
const TAGS_CELULA = new Set(["td", "th"]);

/**
 * Remove apenas tags `<script>`/`<style>` por completo (conteúdo não
 * textual) — todo o resto do HTML é preservado como texto, incluindo o que
 * estiver dentro de `<blockquote>` (ao contrário da interpretação, aqui o
 * histórico citado faz parte do que foi efetivamente enviado/recebido).
 */
function removerBlocosNaoTextuais(html: string): string {
  return html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "");
}

export function htmlParaTextoCompleto(valor: string | null | undefined): string {
  if (valor == null) return "";
  const html = removerBlocosNaoTextuais(String(valor).replace(/_x000D_/g, ""));

  let resultado = "";
  let indice = 0;
  while (indice < html.length) {
    const abreTag = html.indexOf("<", indice);
    if (abreTag === -1) {
      resultado += html.slice(indice);
      break;
    }
    resultado += html.slice(indice, abreTag);
    const fechaTag = html.indexOf(">", abreTag);
    if (fechaTag === -1) {
      // "<" sem fechamento — não é uma tag válida, preserva como texto.
      resultado += html.slice(abreTag);
      break;
    }
    const tag = html.slice(abreTag + 1, fechaTag).trim();
    const nomeTag = tag.replace(/^\//, "").split(/\s/)[0]?.toLowerCase() ?? "";
    const ehFechamento = tag.startsWith("/");
    if (TAGS_QUEBRA_LINHA.has(nomeTag)) {
      resultado += "\n";
    } else if (TAGS_ITEM_LISTA.has(nomeTag) && !ehFechamento) {
      resultado += "\n- ";
    } else if (TAGS_CELULA.has(nomeTag)) {
      resultado += ehFechamento ? " | " : "";
    }
    indice = fechaTag + 1;
  }

  const texto = decodificarEntidadesHtml(resultado).replace(/\r/g, "");
  return texto
    .split("\n")
    .map((linha) => linha.replace(/[ \t]+/g, " ").replace(/\s*\|\s*$/, "").trim())
    .filter((linha, posicao, linhas) => linha.length > 0 || (posicao > 0 && linhas[posicao - 1].length > 0))
    .join("\n")
    .trim();
}
