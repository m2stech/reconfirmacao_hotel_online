import "server-only";

// M15.1 — leitura centralizada da caixa (PRD M15.1 §4.6 / plano §1, §4, §5).
//
// Substitui a leitura POR RESERVA (process-batch do M10–M15), que só lia
// reservas AGUARDANDO/REVISAR parcial, só o último envio de cada canal e
// paginava 20×50 em ordem decrescente — causas C1–C5 do diagnóstico de
// 09/12/2026. Agora: toda mensagem recebida na caixa é avaliada uma vez, em
// ordem de recebimento, contra TODOS os envios de todas as reservas.
//
// Este módulo é a orquestração, com dependências injetadas (fonte de
// mensagens, repositório de leitura, destino de gravação, interpretação,
// relógio): testável com dublês e executável em SIMULAÇÃO (destino em
// memória, zero escrita). As implementações reais ficam em
// `mailbox-data.ts` (Supabase/RPCs) e `@/lib/graph/read-mail` (Graph).
//
// Garantias:
// - cursor só avança sobre um PREFIXO CONTÍNUO de mensagens decididas; a
//   primeira adiada (tempo, orçamento de IA, erro transitório) o segura;
// - cada mensagem é gravada numa transação única (RPC) com resposta,
//   notificação, auditoria e reencadeamento — que exige o lease vigente;
// - lease perdido aborta a execução sem nenhuma gravação adicional;
// - mensagens anteriores ao corte de implantação nunca são gravadas pela
//   leitura automática (ficam para a recuperação com lista aprovada).

import type { MensagemGraph } from "@/lib/graph/correspondencia";
import { compararInstantes, dominioCompativel, dominioDoEmail } from "@/lib/graph/correspondencia";
import { chaveDaMensagem, ErroListagemParcial, ordenarPorRecebimento } from "@/lib/graph/read-mail";
import type { DadosReservaParaIA } from "@/lib/openai/client";
import { FalhaOpenAI } from "@/lib/openai/client";
import { escapeHtml } from "@/lib/graph/email-template";
import {
  candidatasNoIndice,
  candidatasPorLocalizadorExterno,
  dentroDaJanela,
  descreverCandidatas,
  ehVinculoForte,
  envioVigente,
  resolverCandidatas,
  type Candidata,
  type EnvioIndexado,
  type IndicioDominioNaoReconhecido,
  type ReservaComLocalizadorExterno,
} from "./correlation";
import { determinarOrigem, type ContatosParaOrigem } from "./origin";
import { classificarMensagem, type ClassificacaoMensagem } from "./message-classifier";
import { InterpretacaoExigeIA, type ResultadoInterpretacao } from "./interpret";
import { htmlParaTexto } from "./text";
import {
  conflitoUmaAcomodacao,
  reencadearEstados,
  type AtualizacaoReencadeada,
  type ConflitoCronologico,
  type RespostaGravada,
} from "./chronology";
import { descreverEstadoParaIA, ehMultiacomodacaoParaIA, estadoInicial, lerEstadoAcumulado, type AcomodacaoParaIA, type EstadoAcomodacao } from "./acomodacoes";
import { simNaoParaBooleano } from "./mapping";

// ---------------------------------------------------------------------------
// Tipos das dependências
// ---------------------------------------------------------------------------

export type EnvioHotelIndexado = { id: string; dataEnvio: string; tipo: string; createdBy: string | null };

export type ReservaIndexada = {
  reservationId: string;
  localizador: string;
  dataCheckin: string | null;
  dataCheckout: string | null;
  enviosHotel: EnvioHotelIndexado[];
  /** Datas de todos os envios bem-sucedidos (hotel e broker) — janela de monitoramento. */
  datasEnviosSucesso: string[];
  /** brokerSendId → domínios autorizados (sugestão de domínio). */
  dominiosPorEnvioBroker: Map<string, { brokerId: string | null; dominios: string[] }>;
  /**
   * Codex A1: envios ao broker bem-sucedidos desta reserva, indexados para
   * servir de âncora quando não existe NENHUM envio bem-sucedido ao hotel —
   * sem isto, uma resposta a um envio só ao broker (ex. o envio ao hotel
   * falhou) era descartada em silêncio (`sem_envio_vigente`).
   */
  enviosBroker: EnvioHotelIndexado[];
  /**
   * Único envio ao hotel (QUALQUER status, o mais recente) — só usado como
   * âncora de `email_send_id` (FK obrigatória) quando a resposta se
   * correlacionou com um envio ao broker e não existe envio ao hotel
   * bem-sucedido. Nunca usado para decidir origem/correlação.
   */
  ultimoEnvioHotelQualquerStatus: EnvioHotelIndexado | null;
};

export type IndiceLeitura = {
  envios: EnvioIndexado[];
  reservasExternas: ReservaComLocalizadorExterno[];
  reservas: Map<string, ReservaIndexada>;
};

/** Contexto completo de uma reserva para interpretar e gravar. */
export type ContextoReserva = {
  reservationId: string;
  localizador: string;
  statusManual: string | null;
  dadosParaIA: DadosReservaParaIA;
  acomodacoes: AcomodacaoParaIA[];
  contatosParaOrigem: ContatosParaOrigem;
  /** Respostas já gravadas (todas), para posicionar e reencadear. */
  respostas: (RespostaGravada & { metodo: string; numeros: string[] })[];
  /** E-mail do responsável por envio (created_by → profiles.email). */
  emailPorUsuario: Map<string, string>;
};

export interface FonteMensagens {
  listar(params: {
    desde: Date;
    ate?: Date;
    prazo: number;
    /** Codex C1: entrega cada página assim que chega, para processar intercalado com a listagem. */
    aoPagina?: (pagina: readonly MensagemGraph[]) => Promise<void>;
  }): Promise<{ mensagens: MensagemGraph[]; completa: boolean; limiteCursorSeguro: string | null }>;
  /** Uma mensagem pelo id imutável (reprocessamento de falha reaberta); null = não existe mais. */
  buscarPorId?(id: string): Promise<MensagemGraph | null>;
}

/** Falha reaberta pelo administrador (reprocessar_solicitado_em). */
export type FalhaParaReprocessar = { internetMessageId: string; graphMessageId: string };

export interface RepositorioLeitura {
  carregarIndice(): Promise<IndiceLeitura>;
  /** hotel_replies + respostas_ambiguas + falhas esgotadas/descartadas. */
  carregarIdsConhecidos(): Promise<Set<string>>;
  carregarContexto(reservationId: string): Promise<ContextoReserva | null>;
  /** Falhas pendentes reabertas pelo administrador, mais antigas primeiro. */
  listarFalhasParaReprocessar?(limite: number): Promise<FalhaParaReprocessar[]>;
}

export type PayloadResposta = Record<string, unknown> & { internet_message_id: string; email_send_id: string; recebido_em: string };

export type NotificacaoLeitura = {
  tipo: "revisao_humana" | "nova_comunicacao" | "falha_leitura";
  mensagem: string;
  reservation_id: string | null;
  chave: string;
  email?: { assunto: string; corpo: string; destinatarios: string[] };
};

export interface DestinoLeitura {
  registrarResposta(args: {
    resposta: PayloadResposta;
    reencadeamento: AtualizacaoReencadeada[];
    notificacao: NotificacaoLeitura | null;
    auditoria: { action: string; metadata: Record<string, unknown> } | null;
  }): Promise<{ situacao: "registrada" | "ja_registrada"; id: string }>;
  registrarAmbigua(args: { ambigua: Record<string, unknown>; notificacao: NotificacaoLeitura | null }): Promise<{ situacao: "registrada" | "ja_registrada" }>;
  registrarFalha(args: { falha: Record<string, unknown>; notificacao: NotificacaoLeitura | null }): Promise<{ situacao: string; tentativas: number }>;
  resolverFalha(internetMessageId: string): Promise<void>;
  sugerirDominio(args: { brokerId: string; dominio: string; internetMessageId: string; reservationId: string; criterio: string }): Promise<void>;
  avancarCursor(recebidoEm: string, chave: string): Promise<boolean>;
  renovarLease(): Promise<boolean>;
}

export type Interpretador = (
  mensagem: { assunto: string | null; remetente: string; cabecalhoAutoSubmitted: string | null; cabecalhoPrecedence: string | null; corpoHtmlOuPreview: string },
  reserva: DadosReservaParaIA,
  estadoAnterior: EstadoAcomodacao[] | null,
  opcoes: { classificacao: ClassificacaoMensagem; permitirIA: boolean; aoChamarIA: () => void }
) => Promise<ResultadoInterpretacao>;

// ---------------------------------------------------------------------------
// Decisões e métricas
// ---------------------------------------------------------------------------

export type TipoDecisao =
  | "nossa"
  | "conhecida"
  | "sem_correspondencia"
  | "fora_janela"
  | "anterior_ao_corte"
  | "sem_envio_vigente"
  | "registrada"
  | "ja_registrada"
  | "ambigua"
  | "dominio_nao_reconhecido"
  | "fora_da_lista"
  | "adiada"
  | "falha_pendente"
  | "falha_esgotada";

const NAO_DECIDIDAS: ReadonlySet<TipoDecisao> = new Set(["adiada", "falha_pendente"]);

/** Detalhe por mensagem — base do relatório de simulação/recuperação (sem corpo, sem e-mail completo). */
export type DecisaoMensagem = {
  tipo: TipoDecisao;
  internetMessageId: string;
  recebidoEm: string | null;
  dominioRemetente: string | null;
  reservationId?: string;
  localizador?: string;
  criterio?: string;
  forte?: boolean;
  origem?: string;
  envioVigenteId?: string;
  envioCorrelacionadoId?: string | null;
  brokerSendId?: string | null;
  classe?: string;
  metodo?: string;
  usouIA?: boolean;
  precisariaIA?: boolean;
  reservaConfirmada?: boolean | null;
  alteraAcumulo?: boolean;
  reencadeadas?: number;
  conflitos?: ConflitoCronologico[];
  candidatas?: string[];
  motivo?: string;
};

export type MetricasLeitura = {
  encontradas: number;
  processadas: number;
  conhecidas: number;
  nossas: number;
  registradas: number;
  avisosAutomaticos: number;
  falhasEntrega: number;
  ambiguas: number;
  dominioNaoReconhecido: number;
  semCorrespondencia: number;
  foraJanela: number;
  anterioresAoCorte: number;
  semEnvioVigente: number;
  adiadas: number;
  falhas: number;
  falhasEsgotadas: number;
  chamadasIA: number;
  /** Custo das chamadas de IA desta execução (inclui as que falharam depois de gerar tokens). */
  custoIAUsd: number;
  reencadeadas: number;
  conflitos: number;
  sugestoesDominio: number;
  listagemCompleta: boolean;
};

export function metricasVazias(): MetricasLeitura {
  return {
    encontradas: 0,
    processadas: 0,
    conhecidas: 0,
    nossas: 0,
    registradas: 0,
    avisosAutomaticos: 0,
    falhasEntrega: 0,
    ambiguas: 0,
    dominioNaoReconhecido: 0,
    semCorrespondencia: 0,
    foraJanela: 0,
    anterioresAoCorte: 0,
    semEnvioVigente: 0,
    adiadas: 0,
    falhas: 0,
    falhasEsgotadas: 0,
    chamadasIA: 0,
    custoIAUsd: 0,
    reencadeadas: 0,
    conflitos: 0,
    sugestoesDominio: 0,
    listagemCompleta: true,
  };
}

/** Lease perdido: abortar sem nenhuma gravação adicional. */
export class LeasePerdido extends Error {
  constructor() {
    super("Lease da leitura perdido.");
    this.name = "LeasePerdido";
  }
}

export function ehLeasePerdido(erro: unknown): boolean {
  if (erro instanceof LeasePerdido) return true;
  const texto = erro instanceof Error ? erro.message : typeof erro === "object" && erro ? JSON.stringify(erro) : String(erro);
  return /lease_perdido/.test(texto);
}

/** Erro permanente (não adianta tentar de novo): validação de schema/dados. */
export function ehErroPermanente(erro: unknown): boolean {
  if (!(erro instanceof Error)) return false;
  if (erro instanceof FalhaOpenAI) return erro.permanente;
  return erro.name === "ZodError" || erro.name === "SyntaxError" || /invalid input syntax|violates check constraint|Schema|schema/.test(erro.message);
}

function descreverErro(erro: unknown): string {
  if (erro instanceof Error) return `${erro.name}: ${erro.message}`.slice(0, 500);
  try {
    return JSON.stringify(erro).slice(0, 500);
  } catch {
    return String(erro).slice(0, 500);
  }
}

// ---------------------------------------------------------------------------
// Execução sobre uma lista de mensagens
// ---------------------------------------------------------------------------

export type OrcamentoIA = { restantes: number; aoConsumir?: () => void };

export function criarOrcamentoIA(limite: number, aoConsumir?: () => void): OrcamentoIA {
  return { restantes: Math.max(0, limite), aoConsumir };
}

export type OpcoesExecucao = {
  caixa: string;
  /** Corte de implantação: mensagens antes dele não são gravadas (null = sem corte, só recuperação). */
  corte: Date | null;
  /**
   * Limite de chamadas de IA desta execução. 0 = sem IA (adiada/“precisaria
   * IA”). Ignorado quando `orcamentoIA` é informado.
   */
  limiteChamadasIA?: number;
  /**
   * Orçamento compartilhado entre chamadas de processarMensagens da mesma
   * execução (incremental + reconciliação + reprocessamento) — nenhuma etapa
   * reinicia a contagem. Quando ausente, um orçamento próprio é criado a
   * partir de `limiteChamadasIA`. `aoConsumir` roda a cada TENTATIVA de
   * chamada (sucesso ou falha), não só no sucesso — a recuperação persiste o
   * contador ali.
   */
  orcamentoIA?: OrcamentoIA;
  /** epoch ms: depois disso, nenhuma mensagem nova é iniciada. */
  prazo: number;
  /** Recuperação: só estes internetMessageIds são gravados; sem notificação. */
  listaAprovada?: ReadonlySet<string>;
  silenciosa?: boolean;
  /** Auditoria por mensagem (recuperação). */
  auditoria?: { action: string; lote: string };
  /** Simulação: não adia por falta de IA — registra “precisaria IA” e segue. */
  simulacao?: boolean;
  equipeEmail?: string | null;
  /**
   * Domínios da própria empresa (env DOMINIOS_INTERNOS + domínio da caixa).
   * Mensagem de remetente interno nunca é resposta de hotel/broker — discussão
   * interna citando o localizador no assunto não pode ser associada. Exceção:
   * devolução (postmaster do próprio Exchange), que preserva o fluxo de
   * correção de e-mail (21.6).
   */
  dominiosInternos?: readonly string[];
  agora?: () => number;
};

export type ResultadoExecucao = {
  decisoes: DecisaoMensagem[];
  metricas: MetricasLeitura;
  /** Última mensagem do prefixo contínuo de decididas (para o cursor). */
  ultimaDecidida: { recebidoEm: string; chave: string } | null;
  /** Execução interrompida (prazo) antes do fim da lista. */
  interrompida: boolean;
  /**
   * Codex C1: o prefixo continuou aberto (todas as mensagens deste lote
   * decididas, nenhuma retida) até o FIM deste lote — usado pelo chamador
   * para acumular `ultimaDecidida` corretamente entre lotes/páginas
   * processados em chamadas separadas (uma vez fechado, lotes seguintes já
   * decididos não podem "reabrir" o prefixo geral).
   */
  prefixoAberto: boolean;
};

type Dependencias = {
  repositorio: RepositorioLeitura;
  destino: DestinoLeitura;
  interpretar: Interpretador;
};

/** Força do critério para escolher o critério gravado (mais forte primeiro). */
function rankCriterio(c: Candidata): number {
  if (c.criterio === "conversa") return 0;
  if (c.criterio === "cabecalho") return 1;
  if (c.criterio === "localizador_externo" && c.forte) return 2;
  if (c.criterio === "assunto") return 3;
  return 4;
}

function estadoAnteriorCronologico(contexto: ContextoReserva, recebidoEm: string): EstadoAcomodacao[] | null {
  if (!ehMultiacomodacaoParaIA(contexto.acomodacoes)) return null;
  const anteriores = contexto.respostas
    .filter((r) => compararInstantes(r.recebidoEm, recebidoEm) <= 0 && r.confirmacoesAcomodacoes != null)
    .sort((a, b) => compararInstantes(a.recebidoEm, b.recebidoEm) || compararInstantes(a.createdAt, b.createdAt));
  const base = anteriores[anteriores.length - 1];
  return base ? lerEstadoAcumulado(base.confirmacoesAcomodacoes, contexto.acomodacoes) : estadoInicial(contexto.acomodacoes);
}

function destinatariosNotificacao(contexto: ContextoReserva, createdBy: string | null, equipe: string | null): string[] {
  const destinatarios = new Set<string>();
  if (equipe) destinatarios.add(equipe);
  const responsavel = createdBy ? contexto.emailPorUsuario.get(createdBy) : undefined;
  if (responsavel) destinatarios.add(responsavel);
  return [...destinatarios];
}

/**
 * Processa as mensagens (já em ordem de recebimento) e devolve as decisões.
 * Nunca lança por erro de uma mensagem (vira falha registrada); lança
 * `LeasePerdido` quando o destino recusa por lease — o chamador aborta.
 */
export async function processarMensagens(
  mensagensBrutas: readonly MensagemGraph[],
  conhecidas: Set<string>,
  indice: IndiceLeitura,
  deps: Dependencias,
  opcoes: OpcoesExecucao
): Promise<ResultadoExecucao> {
  const agora = opcoes.agora ?? Date.now;
  const metricas = metricasVazias();
  const orcamento = opcoes.orcamentoIA ?? criarOrcamentoIA(opcoes.limiteChamadasIA ?? 0);
  const decisoes: DecisaoMensagem[] = [];
  const contextos = new Map<string, ContextoReserva | null>();
  const caixa = opcoes.caixa.toLowerCase();
  const mensagens = ordenarPorRecebimento(mensagensBrutas);
  metricas.encontradas = mensagens.length;

  let ultimaDecidida: ResultadoExecucao["ultimaDecidida"] = null;
  let prefixoAberto = true;
  let interrompida = false;
  let ultimaRenovacao = agora();

  const carregarContexto = async (id: string) => {
    if (!contextos.has(id)) contextos.set(id, await deps.repositorio.carregarContexto(id));
    return contextos.get(id) ?? null;
  };

  for (const mensagem of mensagens) {
    if (agora() > opcoes.prazo) {
      interrompida = true;
      break;
    }
    if (agora() - ultimaRenovacao > 20_000) {
      if (!(await deps.destino.renovarLease())) throw new LeasePerdido();
      ultimaRenovacao = agora();
    }

    const chave = chaveDaMensagem(mensagem);
    const base: DecisaoMensagem = {
      tipo: "sem_correspondencia",
      internetMessageId: chave,
      recebidoEm: mensagem.receivedDateTime,
      dominioRemetente: dominioDoEmail(mensagem.remetente),
    };

    let decisao: DecisaoMensagem;
    try {
      decisao = await decidir(mensagem, base);
    } catch (erro) {
      if (ehLeasePerdido(erro)) throw new LeasePerdido();
      decisao = await registrarFalha(mensagem, base, erro);
    }

    decisoes.push(decisao);
    contabilizar(metricas, decisao);
    if (prefixoAberto && !NAO_DECIDIDAS.has(decisao.tipo)) {
      if (mensagem.receivedDateTime) ultimaDecidida = { recebidoEm: mensagem.receivedDateTime, chave };
    } else {
      prefixoAberto = false;
    }
  }

  return { decisoes, metricas, ultimaDecidida, interrompida, prefixoAberto };

  // -------------------------------------------------------------------------

  function remetenteInterno(mensagem: MensagemGraph): boolean {
    const dominio = dominioDoEmail(mensagem.remetente);
    const internos = [...(opcoes.dominiosInternos ?? []), dominioDoEmail(caixa)].filter((d): d is string => Boolean(d));
    if (!dominio || !internos.some((interno) => dominioCompativel(dominio, [interno]))) return false;
    const classe = classificarMensagem({
      assunto: mensagem.subject,
      remetente: mensagem.remetente,
      cabecalhos: {
        autoSubmitted: mensagem.cabecalhoAutoSubmitted,
        precedence: mensagem.cabecalhoPrecedence,
        contentType: mensagem.cabecalhoContentType ?? null,
        exchangeNdr: mensagem.cabecalhoExchangeNdr ?? null,
        autoReply: mensagem.cabecalhoAutoReply ?? null,
      },
      textoNovo: htmlParaTexto(mensagem.bodyContent ?? mensagem.bodyPreview),
    }).classe;
    return classe !== "falha_entrega";
  }

  async function registrarFalha(mensagem: MensagemGraph, base: DecisaoMensagem, erro: unknown): Promise<DecisaoMensagem> {
    const permanente = ehErroPermanente(erro);
    const notificacao: NotificacaoLeitura = {
      tipo: "falha_leitura",
      mensagem: `Falha ao processar uma mensagem recebida em ${mensagem.receivedDateTime ?? "data desconhecida"} (remetente do domínio ${base.dominioRemetente ?? "desconhecido"}). Ela pode ser reprocessada na tela de falhas de leitura.`,
      reservation_id: null,
      chave: `falha:${base.internetMessageId}`,
      email: opcoes.equipeEmail
        ? {
            assunto: "[Reconfirmação] Falha na leitura de uma mensagem",
            corpo: `<p>Uma mensagem recebida em ${escapeHtml(mensagem.receivedDateTime ?? "data desconhecida")} não pôde ser processada após as tentativas automáticas.</p><p>Verifique a tela de falhas de leitura (administração) e reprocesse.</p>`,
            destinatarios: [opcoes.equipeEmail],
          }
        : undefined,
    };
    const r = await deps.destino.registrarFalha({
      falha: {
        internet_message_id: base.internetMessageId,
        graph_message_id: mensagem.id,
        recebido_em: mensagem.receivedDateTime,
        erro: descreverErro(erro),
        etapa: "processamento",
        permanente,
        reservation_id_candidata: base.reservationId ?? null,
      },
      notificacao: opcoes.silenciosa ? null : notificacao,
    });
    return { ...base, tipo: r.situacao === "esgotada" ? "falha_esgotada" : "falha_pendente", motivo: descreverErro(erro) };
  }

  async function decidir(mensagem: MensagemGraph, base: DecisaoMensagem): Promise<DecisaoMensagem> {
    if (!mensagem.remetente || mensagem.remetente === caixa) return { ...base, tipo: "nossa" };
    if (remetenteInterno(mensagem)) return { ...base, tipo: "nossa", motivo: "remetente interno" };
    if (conhecidas.has(base.internetMessageId)) return { ...base, tipo: "conhecida" };
    if (opcoes.listaAprovada && !opcoes.listaAprovada.has(base.internetMessageId)) return { ...base, tipo: "fora_da_lista" };

    const textoNovo = htmlParaTexto(mensagem.bodyContent ?? mensagem.bodyPreview);
    const porEnvio = candidatasNoIndice(mensagem, indice.envios);
    const porExterno = candidatasPorLocalizadorExterno(mensagem, textoNovo, indice.reservasExternas);
    const naJanela = (reservationId: string) => {
      const reserva = indice.reservas.get(reservationId);
      return reserva && mensagem.receivedDateTime ? dentroDaJanela(reserva, mensagem.receivedDateTime) : false;
    };
    // Candidata FRACA fora da janela não participa (reserva antiga com o
    // mesmo localizador não gera ambiguidade por assunto). Vínculo FORTE
    // participa sempre: nunca se reatribui a outra reserva uma mensagem da
    // conversa de uma reserva encerrada — ela vence e fica fora da janela.
    const candidatas = [...porEnvio, ...porExterno.candidatas].filter((c) => ehVinculoForte(c) || naJanela(c.reservationId));
    const resolucao = resolverCandidatas(candidatas);

    if (resolucao.tipo === "nenhuma") {
      const indicios = porExterno.dominioNaoReconhecido.filter((i) => naJanela(i.reservationId));
      if (indicios.length > 0) return registrarDominioNaoReconhecido(mensagem, base, indicios);
      const foraDaJanela = [...porEnvio, ...porExterno.candidatas].length > 0;
      return { ...base, tipo: foraDaJanela ? "fora_janela" : "sem_correspondencia" };
    }

    if (resolucao.tipo === "ambigua") return registrarAmbigua(mensagem, base, resolucao.candidatas);

    // C2 (Codex): localizador externo de domínio não reconhecido apontando
    // para OUTRA reserva não pode ser ofuscado por uma correspondência FRACA
    // (só assunto) resolvida para esta reserva — resolve os dois indícios
    // juntos antes de aceitar a associação por assunto.
    const indiciosConflitantes = porExterno.dominioNaoReconhecido.filter(
      (i) => naJanela(i.reservationId) && i.reservationId !== resolucao.reservationId
    );
    if (indiciosConflitantes.length > 0 && !resolucao.correspondencias.some((c) => c.forte)) {
      return registrarDominioNaoReconhecido(mensagem, base, indiciosConflitantes);
    }

    const reservationId = resolucao.reservationId;
    const reserva = indice.reservas.get(reservationId);
    if (!reserva) return { ...base, tipo: "sem_correspondencia" };
    if (!naJanela(reservationId)) return { ...base, tipo: "fora_janela", reservationId, localizador: reserva.localizador };
    const daReserva = candidatas.filter((c) => c.reservationId === reservationId).sort((a, b) => rankCriterio(a) - rankCriterio(b));
    const principal = daReserva[0];
    const recebidoEm = mensagem.receivedDateTime ?? new Date(agora()).toISOString();
    const comReserva: DecisaoMensagem = {
      ...base,
      reservationId,
      localizador: reserva.localizador,
      criterio: principal.criterio,
      forte: ehVinculoForte(principal),
    };

    if (opcoes.corte && Date.parse(recebidoEm) < opcoes.corte.getTime()) return { ...comReserva, tipo: "anterior_ao_corte" };

    const contexto = await carregarContexto(reservationId);
    if (!contexto) return { ...comReserva, tipo: "sem_correspondencia", motivo: "reserva sem contexto" };
    const { origem, brokerSendId } = determinarOrigem(resolucao.correspondencias, mensagem.remetente, contexto.contatosParaOrigem);

    // Codex A1 (revisão final): `envioVigente` já considera a SITUAÇÃO da
    // reserva NO INSTANTE do recebimento (`created_at`/`sent_at_graph` <=
    // `recebidoEm`) — por isso `vigenteHotel` dá null tanto quando NUNCA
    // houve envio bem-sucedido ao hotel quanto quando o primeiro sucesso ao
    // hotel aconteceu DEPOIS desta mensagem (ex.: o consultor só corrigiu o
    // e-mail e reenviou depois de o broker já ter respondido). Em ambos os
    // casos, a origem BROKER (`origem === "broker"`) é preservada como
    // âncora de correlação/histórico, e `ultimoEnvioHotelQualquerStatus`
    // (sempre disponível para reservas com envio ao broker, independente de
    // quando o hotel teve sucesso) só preenche a FK obrigatória.
    const vigenteHotel = envioVigente(reserva.enviosHotel, recebidoEm);
    const vigenteBroker = !vigenteHotel && origem === "broker" && brokerSendId ? reserva.enviosBroker.find((e) => e.id === brokerSendId) ?? null : null;
    if (!vigenteHotel && !vigenteBroker) return { ...comReserva, tipo: "sem_envio_vigente" };
    if (vigenteBroker && !reserva.ultimoEnvioHotelQualquerStatus) return { ...comReserva, tipo: "sem_envio_vigente", motivo: "sem envio ao hotel para ancorar a FK" };
    const vigente = vigenteHotel ?? { id: reserva.ultimoEnvioHotelQualquerStatus!.id, dataEnvio: reserva.ultimoEnvioHotelQualquerStatus!.dataEnvio, tipo: reserva.ultimoEnvioHotelQualquerStatus!.tipo, createdBy: vigenteBroker!.createdBy };

    const classificacao = classificarMensagem({
      assunto: mensagem.subject,
      remetente: mensagem.remetente,
      cabecalhos: {
        autoSubmitted: mensagem.cabecalhoAutoSubmitted,
        precedence: mensagem.cabecalhoPrecedence,
        contentType: mensagem.cabecalhoContentType ?? null,
        exchangeNdr: mensagem.cabecalhoExchangeNdr ?? null,
        autoReply: mensagem.cabecalhoAutoReply ?? null,
      },
      textoNovo,
    });

    const estadoAnterior = estadoAnteriorCronologico(contexto, recebidoEm);
    const dadosParaIA: DadosReservaParaIA =
      estadoAnterior && estadoAnterior.some((e) => e.situacao !== "PENDENTE")
        ? { ...contexto.dadosParaIA, confirmacoesRegistradas: descreverEstadoParaIA(estadoAnterior) }
        : { ...contexto.dadosParaIA, confirmacoesRegistradas: null };

    // Simulação nunca chama IA, independentemente do limite recebido.
    const permitirIA = !opcoes.simulacao && orcamento.restantes > 0;
    let tentouIA = false;
    const aoChamarIA = () => {
      tentouIA = true;
      orcamento.restantes -= 1;
      metricas.chamadasIA += 1;
      orcamento.aoConsumir?.();
    };
    let resultado: ResultadoInterpretacao;
    try {
      resultado = await deps.interpretar(
        {
          assunto: mensagem.subject,
          remetente: mensagem.remetente,
          cabecalhoAutoSubmitted: mensagem.cabecalhoAutoSubmitted,
          cabecalhoPrecedence: mensagem.cabecalhoPrecedence,
          corpoHtmlOuPreview: mensagem.bodyContent ?? htmlParaTexto(mensagem.bodyPreview),
        },
        dadosParaIA,
        estadoAnterior,
        { classificacao, permitirIA, aoChamarIA }
      );
    } catch (erro) {
      if (erro instanceof FalhaOpenAI) metricas.custoIAUsd += erro.consumo.custoUsd;
      if (erro instanceof InterpretacaoExigeIA) {
        if (opcoes.simulacao) return { ...comReserva, tipo: "registrada", origem, brokerSendId, envioVigenteId: vigente.id, classe: classificacao.classe, precisariaIA: true, motivo: "simulação sem IA" };
        return { ...comReserva, tipo: "adiada", classe: classificacao.classe, precisariaIA: true, motivo: "orçamento de IA" };
      }
      throw erro;
    }
    const usouIA = resultado.analise._metodoInterpretacao === "OPENAI";
    // Interpretador que não sinalizou a tentativa (ex.: dublê de teste) ainda conta.
    if (usouIA && !tentouIA) aoChamarIA();
    if (usouIA) metricas.custoIAUsd += resultado.analise._consumo?.custoUsd ?? 0;

    const correlacionadoHotel = daReserva.find((c) => c.origem === "hotel" && c.emailSendId)?.emailSendId ?? null;

    // Sugestão de domínio (nunca altera o cadastro): vínculo forte por
    // conversa/cabeçalho com um envio ao broker, remetente fora dos domínios.
    for (const c of daReserva) {
      if (c.origem !== "broker" || !c.brokerSendId || (c.criterio !== "conversa" && c.criterio !== "cabecalho")) continue;
      const autorizados = reserva.dominiosPorEnvioBroker.get(c.brokerSendId);
      const dominio = dominioDoEmail(mensagem.remetente);
      if (autorizados?.brokerId && dominio && !dominioCompativel(dominio, autorizados.dominios)) {
        await deps.destino.sugerirDominio({
          brokerId: autorizados.brokerId,
          dominio,
          internetMessageId: base.internetMessageId,
          reservationId,
          criterio: c.criterio,
        });
        metricas.sugestoesDominio += 1;
      }
    }

    // Posição cronológica, reencadeamento e conflitos.
    let reencadeamento: AtualizacaoReencadeada[] = [];
    let conflitos: ConflitoCronologico[] = [];
    let estadoGravado: EstadoAcomodacao[] | null = resultado.estadoAcomodacoes;
    let reservaConfirmada = simNaoParaBooleano(resultado.analise.reserva_confirmada);
    let regime = simNaoParaBooleano(resultado.analise.regime_alimentar_confirmado);
    let pendencias = resultado.analise.pendencia;
    if (resultado.contribuicao) {
      const r = reencadearEstados({
        respostas: contexto.respostas,
        acomodacoes: contexto.acomodacoes,
        recebidoEm,
        contribuicao: resultado.contribuicao,
      });
      reencadeamento = r.atualizacoes;
      conflitos = r.conflitos;
      estadoGravado = r.estadoNovo.estado;
      reservaConfirmada = simNaoParaBooleano(r.estadoNovo.reservaConfirmada);
      regime = simNaoParaBooleano(r.estadoNovo.regimeAlimentarConfirmado);
      pendencias = r.estadoNovo.pendencia;
    } else if (classificacao.classe === "relevante") {
      const relevantes = contexto.respostas
        .filter((r) => r.metodo !== "aviso_automatico" && compararInstantes(r.recebidoEm, recebidoEm) > 0)
        .sort((a, b) => compararInstantes(b.recebidoEm, a.recebidoEm));
      const maisRecente = relevantes[0];
      const numeros = resultado.analise.confirmacoes_multiplas.map((c) => c.numero_confirmacao).filter(Boolean);
      if (resultado.analise.numero_confirmacao_hotel) numeros.push(resultado.analise.numero_confirmacao_hotel);
      const conflito = conflitoUmaAcomodacao(
        { numeros, reservaConfirmada },
        maisRecente ? { id: maisRecente.id, numeros: maisRecente.numeros, reservaConfirmada: maisRecente.reservaConfirmada } : null
      );
      if (conflito) conflitos = [conflito];
    }

    const metodo =
      classificacao.classe === "aviso_automatico"
        ? "aviso_automatico"
        : classificacao.classe === "falha_entrega"
          ? "falha_entrega"
          : usouIA
            ? "ia"
            : "regex";

    const analise = resultado.analise;
    const payload: PayloadResposta = {
      email_send_id: vigente.id,
      email_send_correlacionado_id: correlacionadoHotel,
      criterio_correspondencia: principal.criterio,
      internet_message_id: base.internetMessageId,
      recebido_em: recebidoEm,
      remetente_email: mensagem.remetente || null,
      remetente_nome: mensagem.remetenteNome,
      assunto: mensagem.subject,
      origem,
      broker_send_id: origem === "broker" ? brokerSendId : null,
      corpo_texto: resultado.corpoTexto,
      metodo_interpretacao: metodo,
      reserva_confirmada: reservaConfirmada,
      regime_alimentar_confirmado: regime,
      numeros_confirmacao:
        analise.confirmacoes_multiplas.length > 0
          ? analise.confirmacoes_multiplas
          : analise.numero_confirmacao_hotel
            ? [{ hospede: "NAO_INFORMADO", numero_confirmacao: analise.numero_confirmacao_hotel }]
            : [],
      confirmacoes_acomodacoes: estadoGravado,
      acomodacoes_da_mensagem: resultado.contribuicao,
      status_pagamento: analise.status_pagamento,
      divergencias: analise.divergencias.length > 0 ? analise.divergencias.join("; ") : null,
      pendencias,
      resumo: analise.resumo_resposta,
      confianca: usouIA ? analise.confianca : null,
      openai_tokens_input: analise._consumo.inputTokens || null,
      openai_tokens_output: analise._consumo.outputTokens || null,
      openai_custo_usd: analise._consumo.custoUsd || null,
      gerada_automaticamente: classificacao.geradaAutomaticamente,
      processado_em: new Date(agora()).toISOString(),
    };

    const notificacao = opcoes.silenciosa ? null : montarNotificacao(contexto, vigente, resultado, classificacao, base.internetMessageId);

    const detalhe: DecisaoMensagem = {
      ...comReserva,
      tipo: "registrada",
      origem,
      envioVigenteId: vigente.id,
      envioCorrelacionadoId: correlacionadoHotel,
      brokerSendId: origem === "broker" ? brokerSendId : null,
      classe: classificacao.classe,
      metodo,
      usouIA,
      reservaConfirmada,
      alteraAcumulo: resultado.contribuicao !== null && resultado.contribuicao.itens.length > 0,
      reencadeadas: reencadeamento.length,
      conflitos,
    };

    if (opcoes.simulacao) return detalhe;

    const r = await deps.destino.registrarResposta({
      resposta: payload,
      reencadeamento,
      notificacao,
      auditoria: opcoes.auditoria
        ? { action: opcoes.auditoria.action, metadata: { lote: opcoes.auditoria.lote, criterio: principal.criterio, classe: classificacao.classe, internet_message_id: base.internetMessageId } }
        : null,
    });
    conhecidas.add(base.internetMessageId);
    if (r.situacao === "registrada") {
      // Mantém o contexto em memória coerente para as próximas mensagens da reserva.
      for (const a of reencadeamento) {
        const existente = contexto.respostas.find((x) => x.id === a.id);
        if (existente) {
          existente.confirmacoesAcomodacoes = a.confirmacoes_acomodacoes;
          existente.reservaConfirmada = a.reserva_confirmada;
          existente.regimeAlimentarConfirmado = a.regime_alimentar_confirmado;
          existente.pendencias = a.pendencias;
        }
      }
      contexto.respostas.push({
        id: r.id,
        recebidoEm,
        createdAt: new Date(agora()).toISOString(),
        confirmacoesAcomodacoes: estadoGravado,
        acomodacoesDaMensagem: resultado.contribuicao,
        reservaConfirmada,
        regimeAlimentarConfirmado: regime,
        pendencias,
        metodo,
        numeros: (payload.numeros_confirmacao as { numero_confirmacao: string }[]).map((n) => n.numero_confirmacao),
      });
    }
    return { ...detalhe, tipo: r.situacao === "registrada" ? "registrada" : "ja_registrada" };
  }

  function montarNotificacao(
    contexto: ContextoReserva,
    vigente: EnvioHotelIndexado,
    resultado: ResultadoInterpretacao,
    classificacao: ClassificacaoMensagem,
    internetMessageId: string
  ): NotificacaoLeitura | null {
    if (classificacao.classe === "aviso_automatico") return null;
    const destinatarios = destinatariosNotificacao(contexto, vigente.createdBy, opcoes.equipeEmail ?? null);
    const localizador = escapeHtml(contexto.localizador);
    if (contexto.statusManual) {
      return {
        tipo: "nova_comunicacao",
        reservation_id: contexto.reservationId,
        chave: `resposta:${internetMessageId}:nova_comunicacao`,
        mensagem: `Reserva ${contexto.localizador}: nova comunicação recebida após o status definido manualmente.`,
        email:
          destinatarios.length > 0
            ? {
                assunto: `[Reconfirmação] Nova comunicação — ${contexto.localizador}`,
                corpo: `<p>A reserva <strong>${localizador}</strong> recebeu uma nova comunicação depois de o status ter sido definido manualmente. Abra o detalhe da reserva para avaliar.</p>`,
                destinatarios,
              }
            : undefined,
      };
    }
    if (resultado.statusInterpretacao !== "REVISAR") return null;
    return {
      tipo: "revisao_humana",
      reservation_id: contexto.reservationId,
      chave: `resposta:${internetMessageId}:revisao_humana`,
      mensagem: `Reserva ${contexto.localizador}: resposta do hotel precisa de revisão humana.`,
      email:
        destinatarios.length > 0
          ? {
              assunto: `[Reconfirmação] Revisão humana pendente — ${contexto.localizador}`,
              corpo: `<p>Uma resposta do hotel para a reserva <strong>${localizador}</strong> foi interpretada, mas precisa de revisão humana antes de ser considerada confirmada.</p>`,
              destinatarios,
            }
          : undefined,
    };
  }

  async function registrarAmbigua(mensagem: MensagemGraph, base: DecisaoMensagem, candidatas: Candidata[]): Promise<DecisaoMensagem> {
    const descricao = descreverCandidatas(candidatas).join(", ");
    const detalhe: DecisaoMensagem = { ...base, tipo: "ambigua", candidatas: descreverCandidatas(candidatas) };
    if (opcoes.corte && mensagem.receivedDateTime && Date.parse(mensagem.receivedDateTime) < opcoes.corte.getTime()) {
      return { ...detalhe, tipo: "anterior_ao_corte" };
    }
    if (opcoes.simulacao) return detalhe;
    const primeira = candidatas[0];
    const notificacao: NotificacaoLeitura | null = opcoes.silenciosa
      ? null
      : {
          tipo: "revisao_humana",
          reservation_id: primeira.reservationId,
          chave: `ambigua:${base.internetMessageId}`,
          mensagem: `Resposta recebida não associada automaticamente: corresponde a mais de uma reserva (${descricao}). Remetente ${mensagem.remetente || "desconhecido"}, assunto "${mensagem.subject ?? ""}", recebida em ${mensagem.receivedDateTime ?? "data desconhecida"}.`,
          email: opcoes.equipeEmail
            ? {
                assunto: `[Reconfirmação] Resposta ambígua — ${descricao}`,
                // Assunto/remetente vêm de fora (e-mail recebido): sempre escapados no HTML.
                corpo: `<p>Uma resposta recebida corresponde a mais de uma reserva e <strong>não foi associada automaticamente</strong> a nenhuma delas: ${escapeHtml(descricao)}.</p><p>Remetente: ${escapeHtml(mensagem.remetente || "desconhecido")}<br>Assunto: ${escapeHtml(mensagem.subject ?? "")}<br>Recebida em: ${escapeHtml(mensagem.receivedDateTime ?? "data desconhecida")}</p><p>Verifique a mensagem na caixa de reconfirmação e registre o retorno na reserva correta.</p>`,
                destinatarios: [opcoes.equipeEmail],
              }
            : undefined,
        };
    await deps.destino.registrarAmbigua({
      ambigua: {
        internet_message_id: base.internetMessageId,
        graph_message_id: mensagem.id,
        graph_conversation_id: mensagem.conversationId,
        remetente_email: mensagem.remetente || null,
        assunto: mensagem.subject,
        recebido_em: mensagem.receivedDateTime,
        motivo: "multiplas_reservas",
        candidatas: candidatas.map((c) => ({
          reservation_id: c.reservationId,
          localizador: c.localizador,
          email_send_id: c.emailSendId,
          broker_send_id: c.brokerSendId,
          origem: c.origem,
          criterio: c.criterio,
        })),
      },
      notificacao,
    });
    conhecidas.add(base.internetMessageId);
    return detalhe;
  }

  async function registrarDominioNaoReconhecido(
    mensagem: MensagemGraph,
    base: DecisaoMensagem,
    indicios: IndicioDominioNaoReconhecido[]
  ): Promise<DecisaoMensagem> {
    const reservas = [...new Map(indicios.map((i) => [i.reservationId, i])).values()];
    const detalhe: DecisaoMensagem = {
      ...base,
      tipo: "dominio_nao_reconhecido",
      reservationId: reservas.length === 1 ? reservas[0].reservationId : undefined,
      localizador: reservas.map((r) => r.localizador).join(", "),
      criterio: "localizador_externo",
      forte: reservas.some((r) => r.ondeApareceu === "assunto"),
      motivo: `domínio ${base.dominioRemetente ?? "desconhecido"} não autorizado para o broker`,
    };
    if (opcoes.corte && mensagem.receivedDateTime && Date.parse(mensagem.receivedDateTime) < opcoes.corte.getTime()) {
      return { ...detalhe, tipo: "anterior_ao_corte" };
    }
    if (opcoes.simulacao) return detalhe;
    const descricao = reservas.map((r) => r.localizador).join(", ");
    const notificacao: NotificacaoLeitura | null = opcoes.silenciosa
      ? null
      : {
          tipo: "revisao_humana",
          reservation_id: reservas[0].reservationId,
          chave: `ambigua:${base.internetMessageId}`,
          mensagem: `Mensagem com o localizador do fornecedor da reserva ${descricao} recebida de um domínio não reconhecido para o broker (${base.dominioRemetente ?? "desconhecido"}). Não foi associada automaticamente — verifique e, se for do broker, peça ao administrador para autorizar o domínio.`,
          email: opcoes.equipeEmail
            ? {
                assunto: `[Reconfirmação] Mensagem de domínio não reconhecido — ${descricao}`,
                corpo: `<p>Uma mensagem citando o localizador do fornecedor da reserva <strong>${escapeHtml(descricao)}</strong> chegou de um domínio não autorizado para o broker (${escapeHtml(base.dominioRemetente ?? "desconhecido")}) e <strong>não foi associada automaticamente</strong>.</p><p>Assunto: ${escapeHtml(mensagem.subject ?? "")}<br>Recebida em: ${escapeHtml(mensagem.receivedDateTime ?? "data desconhecida")}</p>`,
                destinatarios: [opcoes.equipeEmail],
              }
            : undefined,
        };
    await deps.destino.registrarAmbigua({
      ambigua: {
        internet_message_id: base.internetMessageId,
        graph_message_id: mensagem.id,
        graph_conversation_id: mensagem.conversationId,
        remetente_email: mensagem.remetente || null,
        assunto: mensagem.subject,
        recebido_em: mensagem.receivedDateTime,
        motivo: reservas.length === 1 ? "dominio_nao_reconhecido" : "multiplas_reservas",
        candidatas: indicios.map((i) => ({
          reservation_id: i.reservationId,
          localizador: i.localizador,
          email_send_id: null,
          broker_send_id: i.brokerSendId,
          origem: "broker",
          criterio: "localizador_externo",
        })),
      },
      notificacao,
    });
    conhecidas.add(base.internetMessageId);
    return reservas.length === 1 ? detalhe : { ...detalhe, tipo: "ambigua" };
  }
}

// ---------------------------------------------------------------------------
// Codex C1 — listagem + processamento intercalados, com acúmulo do prefixo
// contínuo entre PÁGINAS/LOTES de uma mesma listagem (não só dentro de um
// único array de mensagens). Extraído para ser testável sem Supabase: só
// depende de `FonteMensagens`/`Dependencias`, os mesmos dublês de
// `processarMensagens`. `mailbox-run.ts` usa isto para o passo incremental
// (e pode reusar para a reconciliação) em vez de só chamar
// `fonte.listar` e depois `processarMensagens` sobre o resultado completo —
// que esperava a listagem terminar antes de processar qualquer mensagem e
// podia consumir todo o `prazo` sem decidir nada (cursor retido
// indefinidamente, C1 do diagnóstico Codex).
// ---------------------------------------------------------------------------

export type ResultadoListagemProcessada = ResultadoExecucao & { listagemCompleta: boolean };

export async function listarEProcessarIntercalado(
  fonte: Pick<FonteMensagens, "listar">,
  params: { desde: Date; ate?: Date; prazo: number },
  conhecidas: Set<string>,
  indice: IndiceLeitura,
  deps: Dependencias,
  opcoesBase: Omit<OpcoesExecucao, "prazo">
): Promise<ResultadoListagemProcessada> {
  const acumulado: ResultadoExecucao = { decisoes: [], metricas: metricasVazias(), ultimaDecidida: null, interrompida: false, prefixoAberto: true };
  let listagemCompleta = true;

  const processarPagina = async (pagina: readonly MensagemGraph[]) => {
    const r = await processarMensagens(pagina, conhecidas, indice, deps, { ...opcoesBase, prazo: params.prazo });
    acumulado.decisoes.push(...r.decisoes);
    acumulado.metricas = somarMetricas(acumulado.metricas, r.metricas);
    if (acumulado.prefixoAberto) {
      if (r.ultimaDecidida) acumulado.ultimaDecidida = r.ultimaDecidida;
      acumulado.prefixoAberto = r.prefixoAberto;
    }
    if (r.interrompida) acumulado.interrompida = true;
  };

  // `undefined` = desconhecido (fonte de teste que não embrulha o erro em
  // `ErroListagemParcial` — nenhum clamp é aplicado, preserva o
  // comportamento anterior). `null` = conhecido e NADA está confirmado
  // seguro ainda (grupo empatado único, sem nenhum instante anterior
  // distinto visto). string = o instante até onde é seguro avançar.
  let limiteCursorSeguro: string | null | undefined;
  try {
    const listagem = await fonte.listar({ desde: params.desde, ate: params.ate, prazo: params.prazo, aoPagina: processarPagina });
    listagemCompleta = listagem.completa;
    limiteCursorSeguro = listagem.limiteCursorSeguro;
  } catch (erro) {
    // Página de listagem falhou (ex. erro HTTP do Graph): as páginas
    // anteriores já foram processadas por `processarPagina` e contam no
    // acumulado. Só a listagem a partir daqui fica incompleta — a próxima
    // execução retoma de onde o cursor ficou (nunca perde o processado).
    listagemCompleta = false;
    acumulado.interrompida = true;
    limiteCursorSeguro = erro instanceof ErroListagemParcial ? erro.parcial.limiteCursorSeguro : undefined;
  }

  // Codex C1 (revisão final): nunca avançar o cursor além do que a listagem
  // confirma completo. Com `completa: true` (ou pelo menos um instante
  // distinto já fechado antes do grupo final), `limiteCursorSeguro` cobre o
  // que `ultimaDecidida` normalmente já aponta — o CLAMP só muda algo no
  // caso extremo em que a execução terminou (prazo/erro) com um grupo de
  // `receivedDateTime` empatado ainda em aberto: as mensagens desse grupo já
  // foram processadas e gravadas por `processarPagina` (nunca descartadas),
  // mas o cursor só avança até a mensagem anterior ao grupo aberto — a
  // sobreposição de 60 min da próxima execução reencontra o resto do grupo
  // (dedup por id conhecido evita reprocessar o que já foi decidido).
  if (acumulado.ultimaDecidida && listagemCompleta === false && limiteCursorSeguro !== undefined) {
    if (limiteCursorSeguro === null || compararInstantes(acumulado.ultimaDecidida.recebidoEm, limiteCursorSeguro) > 0) {
      const seguro = limiteCursorSeguro
        ? [...acumulado.decisoes].reverse().find((d) => !NAO_DECIDIDAS.has(d.tipo) && d.recebidoEm && compararInstantes(d.recebidoEm, limiteCursorSeguro!) <= 0)
        : undefined;
      acumulado.ultimaDecidida = seguro ? { recebidoEm: seguro.recebidoEm!, chave: seguro.internetMessageId } : null;
    }
  }

  return { ...acumulado, listagemCompleta };
}

function somarMetricas(a: MetricasLeitura, b: MetricasLeitura): MetricasLeitura {
  const r = metricasVazias();
  for (const chave of Object.keys(r) as (keyof MetricasLeitura)[]) {
    if (chave === "listagemCompleta") r.listagemCompleta = a.listagemCompleta && b.listagemCompleta;
    else (r[chave] as number) = (a[chave] as number) + (b[chave] as number);
  }
  return r;
}

function contabilizar(m: MetricasLeitura, d: DecisaoMensagem): void {
  switch (d.tipo) {
    case "nossa":
      m.nossas += 1;
      return;
    case "conhecida":
    case "ja_registrada":
      m.conhecidas += 1;
      return;
    case "fora_da_lista":
      return;
    case "sem_correspondencia":
      m.semCorrespondencia += 1;
      break;
    case "fora_janela":
      m.foraJanela += 1;
      break;
    case "anterior_ao_corte":
      m.anterioresAoCorte += 1;
      break;
    case "sem_envio_vigente":
      m.semEnvioVigente += 1;
      break;
    case "registrada":
      m.registradas += 1;
      if (d.classe === "aviso_automatico") m.avisosAutomaticos += 1;
      if (d.classe === "falha_entrega") m.falhasEntrega += 1;
      m.reencadeadas += d.reencadeadas ?? 0;
      m.conflitos += d.conflitos?.length ?? 0;
      break;
    case "ambigua":
      m.ambiguas += 1;
      break;
    case "dominio_nao_reconhecido":
      m.dominioNaoReconhecido += 1;
      break;
    case "adiada":
      m.adiadas += 1;
      break;
    case "falha_pendente":
      m.falhas += 1;
      break;
    case "falha_esgotada":
      m.falhas += 1;
      m.falhasEsgotadas += 1;
      break;
  }
  m.processadas += 1;
}
