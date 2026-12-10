import "server-only";

// M15.1 — dados e ações da tela de administração "Leitura da caixa":
// domínios de resposta dos brokers, sugestões de domínio, falhas de leitura e
// últimas execuções. Leitura com o client do usuário (RLS: SELECT só para
// admin ativo nas tabelas novas); escrita pelas RPCs de service_role, que
// conferem de novo que o ator é admin ativo e gravam a auditoria na mesma
// transação (migration 20261210120400).

import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

type TypedClient = SupabaseClient<Database>;

export const esquemaDominios = z.object({
  dominios: z.array(z.string().trim().toLowerCase().max(253)).max(50),
});
export const esquemaDecisaoSugestao = z.object({ decisao: z.enum(["aprovado", "descartado"]) });
export const esquemaDecisaoFalha = z.object({ decisao: z.enum(["reprocessar", "descartar"]) });
export const esquemaId = z.string().uuid();

export async function carregarPainelLeitura(supabase: TypedClient) {
  const db = supabase.schema("reconfirmacao");
  const [brokers, sugestoes, falhas, execucoes] = await Promise.all([
    db.from("brokers").select("id, nome, email, dominios_resposta").order("nome"),
    db
      .from("broker_dominios_sugeridos")
      .select("id, broker_id, dominio, criterio, ocorrencias, created_at, brokers(nome)")
      .eq("situacao", "pendente")
      .order("created_at", { ascending: false })
      .limit(100),
    db
      .from("leitura_falhas")
      .select("id, recebido_em, tentativas, ultimo_erro, etapa, situacao, ultima_tentativa_em, reprocessar_solicitado_em, graph_message_id, reservations(localizador)")
      .in("situacao", ["pendente", "esgotada"])
      .order("recebido_em", { ascending: false })
      .limit(100),
    db.from("leitura_execucoes").select("id, modo, origem, iniciada_em, concluida_em, cursor_final, metricas").order("iniciada_em", { ascending: false }).limit(10),
  ]);
  const erro = brokers.error ?? sugestoes.error ?? falhas.error ?? execucoes.error;
  if (erro) throw erro;
  return {
    brokers: brokers.data ?? [],
    sugestoes: sugestoes.data ?? [],
    // Sem expor o id do Graph ao client: só se é reprocessável pela tela.
    falhas: (falhas.data ?? []).map(({ graph_message_id, ...resto }) => ({ ...resto, reprocessavel: graph_message_id !== null })),
    execucoes: execucoes.data ?? [],
  };
}

/** Mapeia o erro de uma RPC administrativa para a resposta HTTP, sem vazar detalhes internos. */
export function respostaDeErroRpc(erro: { code?: string; message?: string }): NextResponse {
  const mensagem = erro.message ?? "";
  if (erro.code === "42501") return NextResponse.json({ ok: false, erro: "Acesso restrito a administradores." }, { status: 403 });
  if (erro.code === "P0002") return NextResponse.json({ ok: false, erro: "Registro não encontrado." }, { status: 404 });
  if (erro.code === "22023") {
    const conhecidas = ["domínio inválido", "decisão inválida", "sugestão já decidida", "falha já resolvida", "falha sem id do Graph: reprocessar pelo script de recuperação"];
    const texto = conhecidas.find((m) => mensagem.includes(m)) ?? "Requisição inválida.";
    return NextResponse.json({ ok: false, erro: texto }, { status: 400 });
  }
  return NextResponse.json({ ok: false, erro: "Falha ao registrar a decisão." }, { status: 500 });
}
