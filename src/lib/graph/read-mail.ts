import "server-only";

// Leitura de mensagens recebidas via Graph. Até o M15 a busca era POR
// CONVERSA de cada reserva pendente (teto de 20 páginas, só o último envio
// de cada canal); no M15.1 virou a listagem centralizada da caixa
// (`listarMensagensDesde`), avaliada contra todos os envios pela leitura em
// `features/hotel-replies/mailbox-reader.ts`.

import { graphFetch, caixaAutorizada } from "./client";
import { compararInstantes } from "./correspondencia";
import type { MensagemGraph } from "./correspondencia";

export {
  compararInstantes,
  criterioDeCorrespondencia,
  criterioPorAssunto,
  mensagemEPosterior,
  normalizarAssuntoRecebido,
  type CriterioCorrespondencia,
  type EnvioParaBuscaDeResposta,
  type MensagemEncontrada,
  type MensagemGraph,
} from "./correspondencia";

const CAMPOS_GRAPH =
  "id,conversationId,internetMessageId,subject,from,toRecipients,receivedDateTime,body,bodyPreview,internetMessageHeaders";

type MensagemGraphBruta = {
  id: string;
  conversationId?: string;
  internetMessageId?: string;
  subject?: string;
  receivedDateTime?: string;
  body?: { content?: string };
  bodyPreview?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  internetMessageHeaders?: { name?: string; value?: string }[];
};

function extrairCabecalhos(mensagem: MensagemGraphBruta): Record<string, string> {
  const cabecalhos: Record<string, string> = {};
  for (const cabecalho of mensagem.internetMessageHeaders ?? []) {
    if (cabecalho.name) cabecalhos[cabecalho.name.toLowerCase()] = cabecalho.value ?? "";
  }
  return cabecalhos;
}

function normalizarMensagem(bruta: MensagemGraphBruta): MensagemGraph {
  const cabecalhos = extrairCabecalhos(bruta);
  return {
    id: bruta.id,
    conversationId: bruta.conversationId ?? null,
    internetMessageId: bruta.internetMessageId ?? null,
    subject: bruta.subject ?? null,
    receivedDateTime: bruta.receivedDateTime ?? null,
    bodyContent: bruta.body?.content ?? null,
    bodyPreview: bruta.bodyPreview ?? null,
    remetente: (bruta.from?.emailAddress?.address ?? "").toLowerCase(),
    remetenteNome: bruta.from?.emailAddress?.name?.trim() || null,
    cabecalhoAutoSubmitted: cabecalhos["auto-submitted"] ?? null,
    cabecalhoPrecedence: cabecalhos["precedence"] ?? null,
    cabecalhoInReplyTo: cabecalhos["in-reply-to"] ?? null,
    cabecalhoReferences: cabecalhos["references"] ?? null,
    cabecalhoContentType: cabecalhos["content-type"] ?? null,
    cabecalhoExchangeNdr: cabecalhos["x-ms-exchange-message-is-ndr"] ?? null,
    cabecalhoAutoReply: cabecalhos["x-autoreply"] ?? cabecalhos["x-autorespond"] ?? cabecalhos["x-auto-response-suppress"] ?? null,
  };
}

// ---------------------------------------------------------------------------
// M15.1 — leitura centralizada da caixa
// ---------------------------------------------------------------------------

/** Formato aceito pelo $filter do Graph (sem milissegundos). */
function isoGraph(data: Date): string {
  return data.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export type ListagemDaCaixa = {
  /** Em ordem crescente de recebimento (desempate: internetMessageId/id). */
  mensagens: MensagemGraph[];
  /** false = o prazo acabou (ou uma página falhou) antes da última página; as mensagens devolvidas são um prefixo. */
  completa: boolean;
  paginas: number;
};

/**
 * Todas as mensagens recebidas na caixa autorizada em [desde, ate), em ordem
 * CRESCENTE de recebimento, seguindo `@odata.nextLink` sem teto de páginas
 * (o teto antigo, 20 × 50 em ordem decrescente, cortava as mais novas — C5 do
 * diagnóstico). A paginação para no `prazo` (epoch ms) e devolve o prefixo já
 * lido com `completa: false`: como a ordem é crescente, o que ficou de fora é
 * sempre o final, e a próxima execução retoma pelo cursor.
 *
 * Codex C1: com `aoPagina`, cada página é entregue ao chamador IMEDIATAMENTE
 * (antes de buscar a próxima), para que o processamento aconteça intercalado
 * com a listagem — sem isto, uma janela grande/lenta podia consumir todo o
 * `prazo` só listando, devolvendo zero mensagens processadas e retendo o
 * cursor indefinidamente (a próxima execução relia a mesma janela do zero).
 * Mensagens com o MESMO `receivedDateTime` na borda de duas páginas são
 * retidas e entregues junto com a próxima página (nunca divididas), para que
 * o desempate por chave funcione mesmo quando o Graph as separa.
 * Um erro numa página NÃO descarta as páginas anteriores já entregues a
 * `aoPagina` — só interrompe a listagem a partir dali (`completa: false`).
 *
 * Ids imutáveis (`Prefer: IdType="ImmutableId"`): não mudam quando a
 * mensagem é movida de pasta. Somente GET — nunca marca como lida.
 */
export async function listarMensagensDesde(params: {
  desde: Date;
  ate?: Date;
  prazo?: number;
  aoPagina?: (pagina: readonly MensagemGraph[]) => Promise<void>;
}): Promise<ListagemDaCaixa> {
  const caixa = caixaAutorizada();
  const filtros = [`receivedDateTime ge ${isoGraph(params.desde)}`];
  if (params.ate) filtros.push(`receivedDateTime lt ${isoGraph(params.ate)}`);
  const query = new URLSearchParams({
    $select: CAMPOS_GRAPH,
    $top: "50",
    $orderby: "receivedDateTime asc",
    $filter: filtros.join(" and "),
  });

  const mensagens: MensagemGraph[] = [];
  let pendentes: MensagemGraph[] = [];
  let proximaUrl: string | null = `/users/${caixa}/messages?${query.toString()}`;
  let paginas = 0;
  let completa = true;

  const entregar = async (pagina: MensagemGraph[]) => {
    if (pagina.length === 0) return;
    mensagens.push(...pagina);
    if (params.aoPagina) await params.aoPagina(pagina);
  };

  try {
    while (proximaUrl) {
      if (params.prazo !== undefined && Date.now() > params.prazo) {
        completa = false;
        break;
      }
      const resposta: Response = await graphFetch(proximaUrl, { headers: { Prefer: 'IdType="ImmutableId"' } });
      if (!resposta.ok) {
        const corpo = await resposta.text();
        throw new ErroGraph(resposta.status, `Falha ao listar mensagens (HTTP ${resposta.status}): ${corpo.slice(0, 300)}`);
      }
      const dados = (await resposta.json()) as { value?: MensagemGraphBruta[]; "@odata.nextLink"?: string };
      const temProximaPagina = Boolean(dados["@odata.nextLink"]);
      const paginaOrdenada = ordenarPorRecebimento([...pendentes, ...(dados.value ?? []).map(normalizarMensagem)]);
      pendentes = [];
      if (temProximaPagina && paginaOrdenada.length > 0) {
        const ultimoTempo = paginaOrdenada[paginaOrdenada.length - 1].receivedDateTime;
        if (ultimoTempo) {
          const indiceCorte = paginaOrdenada.findIndex((m) => m.receivedDateTime === ultimoTempo);
          pendentes = paginaOrdenada.splice(indiceCorte);
        }
      }
      await entregar(paginaOrdenada);
      proximaUrl = dados["@odata.nextLink"] ?? null;
      paginas += 1;
    }
  } catch (erro) {
    // Páginas já entregues a `aoPagina` (e já processadas pelo chamador) não
    // são descartadas — só a listagem a partir daqui é interrompida. O erro
    // é sempre relançado (o chamador decide: mailbox-run.ts trata como
    // listagem incompleta, sem perder o que já foi processado).
    await entregar(pendentes);
    throw erro;
  }
  await entregar(pendentes);
  return { mensagens, completa, paginas };
}

/**
 * Busca UMA mensagem pelo id imutável (reprocessamento de falha reaberta pelo
 * administrador). Somente GET. `null` quando a mensagem não existe mais (404).
 */
export async function buscarMensagemPorId(id: string): Promise<MensagemGraph | null> {
  const caixa = caixaAutorizada();
  const query = new URLSearchParams({ $select: CAMPOS_GRAPH });
  const resposta = await graphFetch(`/users/${caixa}/messages/${encodeURIComponent(id)}?${query.toString()}`, {
    headers: { Prefer: 'IdType="ImmutableId"' },
  });
  if (resposta.status === 404) return null;
  if (!resposta.ok) {
    const corpo = await resposta.text();
    throw new ErroGraph(resposta.status, `Falha ao buscar mensagem (HTTP ${resposta.status}): ${corpo.slice(0, 300)}`);
  }
  return normalizarMensagem((await resposta.json()) as MensagemGraphBruta);
}

/** Chave de desempate estável entre mensagens com o mesmo horário. */
export function chaveDaMensagem(m: Pick<MensagemGraph, "internetMessageId" | "id">): string {
  return m.internetMessageId ?? m.id;
}

export function ordenarPorRecebimento<T extends Pick<MensagemGraph, "receivedDateTime" | "internetMessageId" | "id">>(mensagens: readonly T[]): T[] {
  return [...mensagens].sort(
    (a, b) => compararInstantes(a.receivedDateTime ?? "", b.receivedDateTime ?? "") || chaveDaMensagem(a).localeCompare(chaveDaMensagem(b))
  );
}

/** Erro HTTP do Graph com status (base da distinção transitório × permanente). */
export class ErroGraph extends Error {
  constructor(
    readonly status: number,
    mensagem: string
  ) {
    super(mensagem);
    this.name = "ErroGraph";
  }
}
