// M15.1 — recuperação histórica das respostas não capturadas (PRD M15.1 RF12,
// plano §10). SÓ é executada depois do deploy homologado e com autorização
// explícita.
//
// Modos:
//
//   --simular --desde <ISO> --ate <ISO corte> --saida <prefixo>
//     Somente leitura (Graph só GET; banco por client que recusa tudo que não
//     é GET), sem IA. Gera <prefixo>.json e <prefixo>.csv por mensagem:
//     reserva, critério, origem, classe, envio vigente, "altera acúmulo",
//     "precisa de IA". As candidatas (decisão `registrada`) formam a lista
//     para aprovação. Ambíguas, sem correspondência e domínio não reconhecido
//     aparecem no relatório e NUNCA entram na execução.
//
//   --executar --lista <arquivo aprovado> --desde <ISO> --ate <ISO> --lote <nome>
//     Grava SÓ os internetMessageIds da lista, pela RPC registrar_resposta
//     (lease da leitura, origem 'recuperacao'), silenciosa (sem notificação,
//     sem e-mail), auditoria `correcao_captura_resposta_nao_registrada` por
//     mensagem, regex primeiro e IA limitada a 30 chamadas no total (contador
//     persistido em <lista>.progresso.json). Não move o cursor. Idempotente:
//     mensagem já registrada é pulada e relatada. Status manual preservado.
//
// Uso: npx tsx --conditions=react-server src/lib/jobs/__integration__/recuperar-respostas-ignoradas.manual.ts <modo> ...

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
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { interpretarResposta } from "@/features/hotel-replies/interpret";
import { criarDestinoRpc, criarDestinoSimulacao, criarRepositorioLeitura, dominiosInternosConfigurados } from "@/features/hotel-replies/mailbox-data";
import { criarOrcamentoIA, processarMensagens, type DecisaoMensagem, type Interpretador } from "@/features/hotel-replies/mailbox-reader";
import { criarClientSomenteLeitura } from "./somente-leitura";

const LIMITE_TOTAL_IA = 30;
const ACAO_AUDITORIA = "correcao_captura_resposta_nao_registrada";

function argumento(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function obrigatorio(nome: string): string {
  const v = argumento(nome);
  if (!v) {
    console.error(`Parâmetro --${nome} obrigatório.`);
    process.exit(2);
  }
  return v;
}

// Codex A4: grava em arquivo + rename (atômico no mesmo filesystem), nunca
// write direto no arquivo final. Uma queda no meio de um writeFileSync
// direto podia truncar o .progresso.json; na retomada isso é lido como JSON
// inválido (falha dura) OU, se o truncamento parar exatamente num limite que
// ainda parseia, como um contador menor que o real — gastando de novo
// chamadas de IA que já tinham sido consumidas (o orçamento de 30 é por
// LOTE, para sempre).
export function salvarArquivoAtomico(caminho: string, conteudo: string): void {
  const temporario = `${caminho}.tmp-${process.pid}`;
  fs.writeFileSync(temporario, conteudo);
  fs.renameSync(temporario, caminho);
}

// Codex A4 ("entre diferentes execuções e diretórios"): o arquivo de
// progresso do orçamento de IA NÃO pode depender do diretório de `--lista`
// nem do diretório de TRABALHO de cada execução (process.cwd() varia com de
// onde o operador chama `npx tsx`) — um operador que rode o script de um
// diretório diferente, ou mova/copie o arquivo da lista para outro lugar
// entre duas execuções do MESMO lote, não pode por isso resetar
// silenciosamente o contador já consumido. A única referência estável é a
// posição deste ARQUIVO no repositório (import.meta.dirname), não o cwd do
// processo. A única chave variável é o nome do `--lote`. O arquivo fica numa
// pasta fixa do repositório (nunca em /tmp, que pode ser limpo entre
// execuções), igual para `recuperar-respostas-ignoradas.manual.ts` e
// `reinterpretar-legado-m151.manual.ts` — ambos consomem o MESMO orçamento
// total de 30 chamadas da recuperação histórica.
const DIR_PROGRESSO_RECUPERACAO = path.join(import.meta.dirname, "..", "..", "..", "..", ".recuperacao-m151");

export function arquivoProgressoDoLote(lote: string): string {
  fs.mkdirSync(DIR_PROGRESSO_RECUPERACAO, { recursive: true });
  return path.join(DIR_PROGRESSO_RECUPERACAO, `${lote}.progresso.json`);
}

export function arquivoResultadoDoLote(prefixo: string, lote: string): string {
  fs.mkdirSync(DIR_PROGRESSO_RECUPERACAO, { recursive: true });
  return path.join(DIR_PROGRESSO_RECUPERACAO, `${prefixo}-${lote}.resultado-${Date.now()}.json`);
}

const SEM_IA: Interpretador = (m, r, e, o) => interpretarResposta(m, r, e, { ...o, permitirIA: false });
const COM_IA: Interpretador = (m, r, e, o) => interpretarResposta(m, r, e, o);

function csv(decisoes: DecisaoMensagem[]): string {
  const colunas = ["tipo", "internetMessageId", "recebidoEm", "localizador", "reservationId", "criterio", "forte", "origem", "classe", "envioVigenteId", "alteraAcumulo", "precisariaIA", "dominioRemetente", "motivo"] as const;
  const escapar = (v: unknown) => {
    const t = v === undefined || v === null ? "" : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [colunas.join(","), ...decisoes.map((d) => colunas.map((c) => escapar(d[c])).join(","))].join("\n");
}

async function simular() {
  const desde = new Date(obrigatorio("desde"));
  const ate = new Date(obrigatorio("ate"));
  const saida = obrigatorio("saida");
  const { supabase, contagem } = await criarClientSomenteLeitura({ preM151: process.argv.includes("--pre-m151") });
  const repositorio = criarRepositorioLeitura(supabase);
  const listagem = await listarMensagensDesde({ desde, ate });
  const [indice, conhecidas] = await Promise.all([repositorio.carregarIndice(), repositorio.carregarIdsConhecidos()]);
  const r = await processarMensagens(listagem.mensagens, conhecidas, indice, { repositorio, destino: criarDestinoSimulacao(), interpretar: SEM_IA }, {
    caixa: caixaAutorizada(),
    corte: null,
    limiteChamadasIA: 0,
    prazo: Number.MAX_SAFE_INTEGER,
    simulacao: true,
    silenciosa: true,
    dominiosInternos: dominiosInternosConfigurados(),
  });
  const relevantes = r.decisoes.filter((d) => d.tipo !== "nossa" && d.tipo !== "conhecida");
  const candidatas = relevantes.filter((d) => d.tipo === "registrada");
  fs.writeFileSync(
    `${saida}.json`,
    JSON.stringify(
      {
        geradoEm: new Date().toISOString(),
        janela: { desde: desde.toISOString(), ate: ate.toISOString() },
        graph: { mensagens: listagem.mensagens.length, completa: listagem.completa },
        banco: { requisicoesGet: contagem.requisicoes, escritasBloqueadas: contagem.bloqueadas },
        metricas: r.metricas,
        candidatas: candidatas.map((d) => d.internetMessageId),
        decisoes: relevantes,
      },
      null,
      2
    )
  );
  fs.writeFileSync(`${saida}.csv`, csv(relevantes));
  console.log(JSON.stringify({ mensagens: listagem.mensagens.length, candidatas: candidatas.length, precisariamIA: candidatas.filter((d) => d.precisariaIA).length, saida }, null, 2));
}

async function executar() {
  const arquivoLista = obrigatorio("lista");
  const desde = new Date(obrigatorio("desde"));
  const ate = new Date(obrigatorio("ate"));
  const lote = obrigatorio("lote");
  const lista = new Set<string>(JSON.parse(fs.readFileSync(arquivoLista, "utf8")) as string[]);
  if (lista.size === 0) throw new Error("Lista aprovada vazia.");

  // Contador por LOTE (nunca pelo diretório do arquivo da lista, que pode
  // mudar entre execuções — ver arquivoProgressoDoLote): persistido a cada
  // TENTATIVA de chamada de IA, não só no fim da execução, para sobreviver a
  // uma queda no meio do processo.
  const arquivoProgresso = arquivoProgressoDoLote(lote);
  const progresso: { chamadasIA: number; execucoes: { em: string; metricas: unknown }[] } = fs.existsSync(arquivoProgresso)
    ? JSON.parse(fs.readFileSync(arquivoProgresso, "utf8"))
    : { chamadasIA: 0, execucoes: [] };
  const restanteIA = Math.max(0, LIMITE_TOTAL_IA - progresso.chamadasIA);
  const salvarProgresso = () => salvarArquivoAtomico(arquivoProgresso, JSON.stringify(progresso, null, 2));
  const orcamentoIA = criarOrcamentoIA(restanteIA, () => {
    progresso.chamadasIA += 1;
    salvarProgresso();
  });

  const ator = (process.env.CRON_SYSTEM_USER_ID ?? "").trim();
  if (!ator) throw new Error("CRON_SYSTEM_USER_ID não configurado.");
  const supabase = createServiceRoleClient();
  const rpc = supabase.schema("reconfirmacao");
  const { data: lease, error: erroLease } = await rpc.rpc("tomar_lease_leitura", { p_origem: "recuperacao", p_duracao_segundos: 300 });
  if (erroLease) throw erroLease;
  const concedido = lease as { situacao: string; token?: string };
  if (concedido.situacao !== "concedido" || !concedido.token) throw new Error(`Lease não concedido (${concedido.situacao}). Rode fora da janela dos jobs.`);

  try {
    const repositorio = criarRepositorioLeitura(supabase);
    const destino = criarDestinoRpc(supabase, concedido.token, ator, 300);
    const [indice, conhecidas] = await Promise.all([repositorio.carregarIndice(), repositorio.carregarIdsConhecidos()]);

    // Codex A4: antes de gastar orçamento de IA e tempo buscando a janela
    // inteira no Graph, reporta quais ids da lista aprovada JÁ estão
    // conhecidos (registrados, ambíguos ou em leitura_falhas esgotada/
    // descartada) — eles serão pulados silenciosamente por decidir()
    // (conhecidas.has), e o operador precisa saber ANTES do resultado final
    // se a lista aprovada está desatualizada (ex.: a leitura automática ou
    // uma execução anterior desta recuperação já capturou parte dela por
    // outro caminho).
    const idsJaConhecidos = [...conhecidas].filter((id) => lista.has(id));
    if (idsJaConhecidos.length > 0) {
      console.warn(JSON.stringify({ aviso: "ids_ja_conhecidos_serao_pulados", quantidade: idsJaConhecidos.length, ids: idsJaConhecidos }, null, 2));
    }

    const listagem = await listarMensagensDesde({ desde, ate });
    const r = await processarMensagens(listagem.mensagens, conhecidas, indice, { repositorio, destino, interpretar: COM_IA }, {
      caixa: caixaAutorizada(),
      corte: null,
      orcamentoIA,
      prazo: Number.MAX_SAFE_INTEGER,
      listaAprovada: lista,
      silenciosa: true,
      auditoria: { action: ACAO_AUDITORIA, lote },
      dominiosInternos: dominiosInternosConfigurados(),
    });
    // chamadasIA já foi persistida tentativa a tentativa por orcamentoIA.aoConsumir;
    // aqui só registramos o resumo da execução.
    progresso.execucoes.push({ em: new Date().toISOString(), metricas: r.metricas });
    salvarProgresso();
    const daLista = r.decisoes.filter((d) => lista.has(d.internetMessageId));
    const naoEncontradas = [...lista].filter((id) => !daLista.some((d) => d.internetMessageId === id));
    // Codex A4: um id da lista aprovada que não resolveu como `registrada`
    // (ex.: ambígua, sem_envio_vigente, fora_da_janela) é um CONFLITO com o
    // relatório de simulação que a aprovou — os dados mudaram entre a
    // simulação e a execução (nova reserva, novo envio, domínio de broker
    // alterado etc.). Isso tem que ser reportado explicitamente, não só
    // somado como mais uma linha de `porTipo`, porque o operador aprovou
    // essa mensagem esperando um resultado específico.
    const conflitosLista = daLista.filter((d) => d.tipo !== "registrada").map((d) => ({ internetMessageId: d.internetMessageId, tipo: d.tipo, motivo: d.motivo ?? null }));
    // Codex A4 (achado médio — NDR/confirmações): conflito CRONOLÓGICO
    // (chronology.ts: ponto fixo legado que não reflete a informação
    // recuperada) é relatado por mensagem recuperada, nunca só como a
    // contagem agregada de `metricas.conflitos` — o operador precisa saber
    // EXATAMENTE qual ponto fixo ficou divergente e por quê, para decidir se
    // corrige manualmente.
    const conflitosCronologicos = daLista
      .filter((d) => d.tipo === "registrada" && d.conflitos && d.conflitos.length > 0)
      .map((d) => ({ internetMessageId: d.internetMessageId, reservationId: d.reservationId, conflitos: d.conflitos }));
    const resultado = {
      em: new Date().toISOString(),
      porTipo: Object.fromEntries(Object.entries(Object.groupBy(daLista, (d) => d.tipo)).map(([t, v]) => [t, v?.length ?? 0])),
      naoEncontradas,
      conflitosLista,
      conflitosCronologicos,
      chamadasIATotal: progresso.chamadasIA,
    };
    const arquivoResultado = arquivoResultadoDoLote("recuperacao", lote);
    salvarArquivoAtomico(arquivoResultado, JSON.stringify(resultado, null, 2));
    console.log(JSON.stringify({ ...resultado, arquivoResultado }, null, 2));
  } finally {
    await rpc.rpc("liberar_lease_leitura", { p_token: concedido.token });
  }
}

// Guarda de execução (igual a replay-caixa.manual.ts): sem ela, importar este
// módulo num teste (para exercitar salvarArquivoAtomico, por exemplo)
// disparava process.exit(2) no load, porque nenhum --simular/--executar está
// presente no argv do test runner.
if (process.argv[1]?.endsWith("recuperar-respostas-ignoradas.manual.ts")) {
  const modo = process.argv.includes("--executar") ? executar : process.argv.includes("--simular") ? simular : null;
  if (!modo) {
    console.error("Informe --simular ou --executar.");
    process.exit(2);
  }
  modo().catch((erro) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
}
