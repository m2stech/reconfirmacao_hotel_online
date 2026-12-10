// M15.1 — REPLAY SOMENTE LEITURA da caixa real (PRD M15.1 §17.1, plano §11.2).
//
// Lê o histórico da caixa autorizada pelo Graph (só GET, ids imutáveis; nunca
// marca como lida, nunca move/apaga), carrega o índice de envios do banco por
// um client que RECUSA qualquer requisição que não seja GET, e passa cada
// mensagem pelo mesmo pipeline da leitura de produção em modo `simulacao`:
// destino em memória, sem IA (regex apenas; "precisaria IA" é relatado), sem
// notificação, sem e-mail, sem cursor.
//
// Uso:
//   npx tsx -r ./scratch-server-only-noop.js src/lib/jobs/__integration__/replay-caixa.manual.ts \
//     --desde 2026-10-21 [--ate 2026-12-09T23:59:59Z] --saida <arquivo.json> [--pre-m151]
//
// `--pre-m151`: o banco ainda não tem as migrations do M15.1 (ver
// somente-leitura.ts). O relatório não contém corpo de mensagem nem endereço
// de e-mail — só domínio do remetente, localizador e decisão.

import { loadEnvFile } from "node:process";
import fs from "node:fs";
import path from "node:path";

try {
  loadEnvFile(path.join(process.cwd(), ".env"));
} catch {
  // noop
}

import { listarMensagensDesde } from "@/lib/graph/read-mail";
import { caixaAutorizada } from "@/lib/graph/client";
import { interpretarResposta } from "@/features/hotel-replies/interpret";
import { criarDestinoSimulacao, criarRepositorioLeitura, dominiosInternosConfigurados } from "@/features/hotel-replies/mailbox-data";
import { processarMensagens, type DecisaoMensagem, type Interpretador } from "@/features/hotel-replies/mailbox-reader";
import { criarClientSomenteLeitura } from "./somente-leitura";

function argumento(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// Nunca IA no replay: força permitirIA = false (o interpretador lança
// InterpretacaoExigeIA, que a simulação relata como "precisaria IA").
const SEM_IA: Interpretador = (mensagem, reserva, estado, opcoes) =>
  interpretarResposta(mensagem, reserva, estado, { ...opcoes, permitirIA: false });

export async function executarReplay(params: { desde: Date; ate?: Date; preM151: boolean }) {
  const { supabase, contagem } = await criarClientSomenteLeitura({ preM151: params.preM151 });
  const repositorio = criarRepositorioLeitura(supabase);
  const destino = criarDestinoSimulacao();

  const inicio = Date.now();
  const listagem = await listarMensagensDesde({ desde: params.desde, ate: params.ate });
  const tempoListagemMs = Date.now() - inicio;
  const [indice, conhecidas] = await Promise.all([repositorio.carregarIndice(), repositorio.carregarIdsConhecidos()]);

  const inicioProcessamento = Date.now();
  const r = await processarMensagens(
    listagem.mensagens,
    conhecidas,
    indice,
    { repositorio, destino, interpretar: SEM_IA },
    {
      caixa: caixaAutorizada(),
      corte: null,
      limiteChamadasIA: 0,
      prazo: Number.MAX_SAFE_INTEGER,
      simulacao: true,
      silenciosa: true,
      dominiosInternos: dominiosInternosConfigurados(),
    }
  );
  const tempoProcessamentoMs = Date.now() - inicioProcessamento;

  const escritas = destino.chamadas.filter((c) => c.tipo !== "renovar").length;
  return {
    geradoEm: new Date().toISOString(),
    janela: { desde: params.desde.toISOString(), ate: params.ate?.toISOString() ?? null },
    graph: { mensagens: listagem.mensagens.length, paginas: listagem.paginas, completa: listagem.completa, tempoListagemMs },
    banco: { requisicoesGet: contagem.requisicoes, escritasBloqueadas: contagem.bloqueadas, preM151: params.preM151 },
    tempoProcessamentoMs,
    metricas: r.metricas,
    // Intenções de gravação capturadas em memória (nada foi gravado).
    intencoesEmMemoria: escritas,
    decisoes: r.decisoes.filter((d) => d.tipo !== "nossa"),
  };
}

function resumoPorTipo(decisoes: DecisaoMensagem[]): Record<string, number> {
  const contagem: Record<string, number> = {};
  for (const d of decisoes) contagem[d.tipo] = (contagem[d.tipo] ?? 0) + 1;
  return contagem;
}

async function main() {
  const desde = argumento("desde");
  const saida = argumento("saida");
  if (!desde || !saida) {
    console.error("Uso: --desde <ISO> --saida <arquivo.json> [--ate <ISO>] [--pre-m151]");
    process.exit(2);
  }
  const ate = argumento("ate");
  const relatorio = await executarReplay({
    desde: new Date(desde),
    ate: ate ? new Date(ate) : undefined,
    preM151: process.argv.includes("--pre-m151"),
  });
  fs.writeFileSync(saida, JSON.stringify(relatorio, null, 2));
  console.log(
    JSON.stringify(
      { graph: relatorio.graph, banco: relatorio.banco, tempoProcessamentoMs: relatorio.tempoProcessamentoMs, porTipo: resumoPorTipo(relatorio.decisoes), saida },
      null,
      2
    )
  );
}

if (process.argv[1]?.endsWith("replay-caixa.manual.ts")) {
  main().catch((erro) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
}
