import "server-only";
import { NextResponse } from "next/server";
import type { ResultadoLeituraProducao } from "./mailbox-run";

/** Resposta HTTP comum às duas rotas da leitura (sem dados pessoais: só contadores). */
export function respostaDaLeitura(resultado: ResultadoLeituraProducao): NextResponse {
  switch (resultado.situacao) {
    case "bloqueada":
      return NextResponse.json({ ok: false, erro: "Leitura de respostas em manutenção." }, { status: 503 });
    case "nao_inicializada":
      return NextResponse.json({ ok: false, erro: "Leitura de respostas não inicializada." }, { status: 503 });
    case "ocupada":
      return NextResponse.json({ ok: false, erro: "Leitura em andamento. Tente novamente em instantes." }, { status: 409 });
    case "lease_perdido":
      return NextResponse.json({ ok: false, erro: "Leitura interrompida (outra execução assumiu).", resumo: resultado.metricas }, { status: 409 });
    case "concluida":
      return NextResponse.json({
        ok: true,
        resumo: {
          ...resultado.metricas,
          reconciliacao: resultado.reconciliacao ? { tipo: resultado.reconciliacao.tipo, concluida: resultado.reconciliacao.concluida, registradas: resultado.reconciliacao.metricas.registradas } : null,
          outbox: resultado.outbox,
          cursorAvancou: resultado.cursorAvancou,
        },
      });
  }
}
