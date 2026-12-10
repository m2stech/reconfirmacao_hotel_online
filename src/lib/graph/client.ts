import "server-only";

// Client Microsoft Graph via client credentials flow (app registration,
// permissões de aplicação Mail.Read/Mail.Send) — nunca login interativo.
// Ver CLAUDE.md "Microsoft Graph" e PRD §5/§10 item 1.

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";

// Codex (achado médio): nenhuma chamada externa tinha timeout. Uma única
// requisição ao Graph (ou ao token endpoint) travada podia consumir todo o
// orçamento de tempo de uma execução (prazo ~45s, lease de 90s) sem deixar
// margem para persistir o que já tinha sido decidido antes de travar —
// pior ainda, sem nem retornar controle para o catch de erro transitório
// (leitura_falhas) que assume uma falha RÁPIDA, não um fetch pendurado.
const TIMEOUT_MS = 20_000;

type TokenCache = { accessToken: string; expiresAt: number };
let tokenCache: TokenCache | null = null;

async function obterAccessToken(): Promise<string> {
  const agora = Date.now();
  if (tokenCache && tokenCache.expiresAt > agora + 60_000) {
    return tokenCache.accessToken;
  }

  const tenantId = process.env.MS_GRAPH_TENANT_ID!;
  const clientId = process.env.MS_GRAPH_CLIENT_ID!;
  const clientSecret = process.env.MS_GRAPH_CLIENT_SECRET!;

  const response = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!response.ok) {
    const corpo = await response.text();
    throw new Error(`Falha ao obter token do Microsoft Graph (HTTP ${response.status}): ${corpo}`);
  }

  const dados = (await response.json()) as { access_token: string; expires_in: number };
  tokenCache = {
    accessToken: dados.access_token,
    expiresAt: agora + dados.expires_in * 1000,
  };
  return dados.access_token;
}

export type GraphRequestInit = Omit<RequestInit, "headers"> & { headers?: Record<string, string> };

/**
 * Chamada autenticada à Graph API em nome da caixa configurada em
 * `MS_GRAPH_AUTHORIZED_EMAIL` — nunca conta individual de consultor
 * (CLAUDE.md, requisito mandatório do cliente Snow).
 *
 * `path` aceita tanto um caminho relativo (`/users/...`) quanto uma URL
 * absoluta já completa — necessário para seguir `@odata.nextLink` de
 * paginação, que a própria Graph API devolve como URL absoluta.
 */
export async function graphFetch(path: string, init: GraphRequestInit = {}): Promise<Response> {
  const accessToken = await obterAccessToken();
  const url = path.startsWith("http") ? path : `${GRAPH_BASE_URL}${path}`;
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
    signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
}

export function caixaAutorizada(): string {
  const email = process.env.MS_GRAPH_AUTHORIZED_EMAIL;
  if (!email) {
    throw new Error("MS_GRAPH_AUTHORIZED_EMAIL não configurado no .env.");
  }
  return email;
}
