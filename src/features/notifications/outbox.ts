import "server-only";

// M15.1 — envio por e-mail das notificações gravadas pela leitura (outbox,
// PRD M15.1 §7 / 21.7). A notificação in-app já existe desde a transação
// que gravou a resposta; aqui só o e-mail, com retomada segura:
//   reivindicar (conta tentativa) → rascunho (id persistido ANTES do envio)
//   → enviar → marcar enviado.
// Retomada de uma notificação presa em 'enviando': se o rascunho já não é
// rascunho (isDraft=false) ou sumiu, o Graph já enviou → marca enviado SEM
// reenviar. Duplicidade só na janela estreita entre o Graph aceitar o envio
// e a consulta seguinte. Sem promessa de "exatamente uma vez"; 3 tentativas.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { criarRascunhoNotificacao, enviarRascunho, situacaoDoRascunho } from "@/lib/graph/send-mail";

type TypedClient = SupabaseClient<Database>;
type Notificacao = Database["reconfirmacao"]["Tables"]["notificacoes"]["Row"];

export type GraphOutbox = {
  criarRascunho: typeof criarRascunhoNotificacao;
  situacao: typeof situacaoDoRascunho;
  enviar: typeof enviarRascunho;
};

const GRAPH_REAL: GraphOutbox = { criarRascunho: criarRascunhoNotificacao, situacao: situacaoDoRascunho, enviar: enviarRascunho };

export type ResumoOutbox = { reivindicadas: number; enviadas: number; erros: number };

export async function enviarNotificacoesPendentes(
  supabase: TypedClient,
  token: string,
  opcoes: { limite?: number; prazo?: number; graph?: GraphOutbox } = {}
): Promise<ResumoOutbox> {
  const graph = opcoes.graph ?? GRAPH_REAL;
  const rpc = supabase.schema("reconfirmacao");
  const resumo: ResumoOutbox = { reivindicadas: 0, enviadas: 0, erros: 0 };

  const { data, error } = await rpc.rpc("reivindicar_notificacoes_email", { p_token: token, p_limite: opcoes.limite ?? 10 });
  if (error) throw error;
  const pendentes = (data ?? []) as Notificacao[];
  resumo.reivindicadas = pendentes.length;

  const atualizar = async (id: string, situacao: "rascunho" | "enviado" | "erro", extra: { rascunho?: string; erro?: string } = {}) => {
    const { error: erroAtualizacao } = await rpc.rpc("atualizar_notificacao_email", {
      p_token: token,
      p_id: id,
      p_situacao: situacao,
      p_rascunho_id: extra.rascunho ?? null,
      p_erro: extra.erro ?? null,
    });
    if (erroAtualizacao) throw erroAtualizacao;
  };

  for (const n of pendentes) {
    if (opcoes.prazo !== undefined && Date.now() > opcoes.prazo) break;
    try {
      if (n.destinatarios.length === 0 || !n.assunto_email || !n.corpo_email) {
        await atualizar(n.id, "erro", { erro: "notificação sem destinatário/conteúdo de e-mail" });
        resumo.erros += 1;
        continue;
      }
      let rascunho = n.email_rascunho_id;
      if (rascunho && (await graph.situacao(rascunho)) === "enviado") {
        await atualizar(n.id, "enviado");
        resumo.enviadas += 1;
        continue;
      }
      if (!rascunho) {
        rascunho = await graph.criarRascunho({ destinatarios: n.destinatarios, assunto: n.assunto_email, corpoHtml: n.corpo_email });
        await atualizar(n.id, "rascunho", { rascunho });
      }
      await graph.enviar(rascunho);
      await atualizar(n.id, "enviado");
      resumo.enviadas += 1;
    } catch (erro) {
      resumo.erros += 1;
      if (/lease_perdido/.test(erro instanceof Error ? erro.message : JSON.stringify(erro))) throw erro;
      try {
        await atualizar(n.id, "erro", { erro: erro instanceof Error ? erro.message : "erro desconhecido" });
      } catch {
        // A notificação fica 'enviando' e é retomada após o prazo.
      }
    }
  }
  return resumo;
}
