// M15.1 — client Supabase SOMENTE LEITURA para os scripts manuais de
// homologação (replay da caixa, simulação da recuperação).
//
// Garantias:
// 1. qualquer requisição ao Supabase que não seja GET/HEAD é RECUSADA antes
//    de sair da máquina (inclui RPC, que é POST) — nada é gravado;
// 2. modo de compatibilidade `preM151`: o banco ainda NÃO tem as migrations do
//    M15.1 (antes do deploy). As colunas novas que o repositório da leitura
//    seleciona são retiradas da consulta e devolvidas como `null`; tabelas
//    novas respondem vazio; `brokers.dominios_resposta` vem do seed da
//    migration 20261210120400 (mesmos valores), por nome do broker.
//
// Não registra corpo de mensagem, e-mail completo nem credencial.

import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

/** Mesmo seed da migration 20261210120400 (por nome exato do broker). */
export const SEED_DOMINIOS_POR_NOME: Record<string, string[]> = {
  "Expedia Group Partner Solutions": ["expediagroup.com"],
  "Hotelbeds Hoteis": ["hotelbeds.com"],
  HotelDo: ["hoteldo.com"],
};

const COLUNAS_NOVAS = ["dominios_resposta", "acomodacoes_da_mensagem", "solicita_resposta", "gerada_automaticamente", "email_send_correlacionado_id", "criterio_correspondencia", "processado_em", "sent_at_graph"];
const TABELAS_NOVAS = ["leitura_falhas", "leitura_caixa", "leitura_execucoes", "broker_dominios_sugeridos"];

export class EscritaBloqueada extends Error {
  constructor(metodo: string, caminho: string) {
    super(`Escrita bloqueada no modo somente leitura: ${metodo} ${caminho}`);
    this.name = "EscritaBloqueada";
  }
}

function retirarColunas(select: string): { select: string; retiradas: string[] } {
  const retiradas: string[] = [];
  let resultado = select;
  for (const coluna of COLUNAS_NOVAS) {
    const re = new RegExp(`\\s*,\\s*${coluna}\\b|\\b${coluna}\\s*,\\s*`, "g");
    if (re.test(resultado)) {
      retiradas.push(coluna);
      resultado = resultado.replace(re, "");
    }
  }
  return { select: resultado, retiradas };
}

function preencher(valor: unknown, retiradas: string[], dominiosPorBroker: Map<string, string[]>): void {
  if (Array.isArray(valor)) {
    for (const item of valor) preencher(item, retiradas, dominiosPorBroker);
    return;
  }
  if (!valor || typeof valor !== "object") return;
  const obj = valor as Record<string, unknown>;
  for (const [chave, filho] of Object.entries(obj)) {
    if (filho && typeof filho === "object") preencher(filho, retiradas, dominiosPorBroker);
    void chave;
  }
  for (const coluna of retiradas) {
    if (coluna === "dominios_resposta") {
      // Só objetos de broker (têm id + email) recebem domínios.
      if ("email" in obj && typeof obj.id === "string") obj.dominios_resposta = dominiosPorBroker.get(obj.id) ?? [];
    } else if (!(coluna in obj) && ("id" in obj || "internet_message_id" in obj)) {
      obj[coluna] = null;
    }
  }
}

export async function criarClientSomenteLeitura(opcoes: { preM151: boolean }) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) throw new Error("NEXT_PUBLIC_SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY ausentes no .env.");

  const dominiosPorBroker = new Map<string, string[]>();
  const contagem = { requisicoes: 0, bloqueadas: 0 };

  const fetchSeguro: typeof fetch = async (entrada, init) => {
    const pedido = new Request(entrada as RequestInfo, init);
    const metodo = pedido.method.toUpperCase();
    const alvo = new URL(pedido.url);
    if (metodo !== "GET" && metodo !== "HEAD") {
      contagem.bloqueadas += 1;
      throw new EscritaBloqueada(metodo, alvo.pathname);
    }
    contagem.requisicoes += 1;
    if (!opcoes.preM151) return fetch(pedido);

    const tabela = alvo.pathname.split("/").pop() ?? "";
    if (TABELAS_NOVAS.includes(tabela)) {
      return new Response("[]", { status: 200, headers: { "content-type": "application/json", "content-range": "*/0" } });
    }
    const select = alvo.searchParams.get("select");
    if (!select) return fetch(pedido);
    const { select: novo, retiradas } = retirarColunas(select);
    if (retiradas.length === 0) return fetch(pedido);
    alvo.searchParams.set("select", novo);
    const resposta = await fetch(new Request(alvo.toString(), pedido));
    if (!resposta.ok) return resposta;
    const dados = (await resposta.json()) as unknown;
    preencher(dados, retiradas, dominiosPorBroker);
    return new Response(JSON.stringify(dados), { status: resposta.status, headers: resposta.headers });
  };

  const supabase = createClient<Database>(url, chave, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: fetchSeguro },
  });

  if (opcoes.preM151) {
    const { data, error } = await supabase.schema("reconfirmacao").from("brokers").select("id, nome");
    if (error) throw error;
    for (const b of data ?? []) dominiosPorBroker.set(b.id, SEED_DOMINIOS_POR_NOME[b.nome] ?? []);
  }

  return { supabase, contagem };
}
