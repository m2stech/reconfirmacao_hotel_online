"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Contadores devolvidos pela leitura centralizada (M15.1). */
type ResumoVerificacao = {
  encontradas: number;
  registradas: number;
  avisosAutomaticos: number;
  ambiguas: number;
  dominioNaoReconhecido: number;
  adiadas: number;
  falhas: number;
};

/**
 * Dispara manualmente a mesma leitura centralizada do job (M15.1) — para o
 * consultor não precisar esperar o próximo disparo agendado.
 */
export function VerificarRespostasButton() {
  const router = useRouter();
  const [verificando, setVerificando] = useState(false);

  async function verificar() {
    setVerificando(true);
    try {
      const resposta = await fetch("/api/audit/verificar-respostas", { method: "POST" });
      const dados = (await resposta.json()) as { ok: boolean; erro?: string; resumo?: ResumoVerificacao };

      if (!dados.ok) {
        toast.error(dados.erro ?? "Falha ao verificar respostas.");
        return;
      }

      const resumo = dados.resumo!;
      const relevantes = resumo.registradas - resumo.avisosAutomaticos;
      const paraRevisar = resumo.ambiguas + resumo.dominioNaoReconhecido;
      if (resumo.registradas === 0 && paraRevisar === 0) {
        toast.info("Nenhuma resposta nova encontrada.");
      } else {
        const partes = [`${relevantes} resposta(s) registrada(s)`];
        if (resumo.avisosAutomaticos > 0) partes.push(`${resumo.avisosAutomaticos} aviso(s) automático(s)`);
        if (paraRevisar > 0) partes.push(`${paraRevisar} mensagem(ns) para revisão manual`);
        toast.success(`${partes.join(", ")}.`);
      }

      if (resumo.adiadas > 0 || resumo.falhas > 0) {
        toast.info("Algumas mensagens ficaram para a próxima verificação automática.");
      }

      router.refresh();
    } catch {
      toast.error("Falha ao verificar respostas.");
    } finally {
      setVerificando(false);
    }
  }

  return (
    <Button variant="outline" onClick={verificar} disabled={verificando}>
      {verificando ? "Verificando..." : "Verificar respostas agora"}
    </Button>
  );
}
