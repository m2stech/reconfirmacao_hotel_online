// M15.1 — núcleo da leitura centralizada com dublês (sintético; sem Graph,
// sem OpenAI, sem banco).
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { MensagemGraph } from "@/lib/graph/correspondencia";
import { CONSUMO_VAZIO } from "@/lib/openai/client";
import { InterpretacaoExigeIA, type ResultadoInterpretacao } from "./interpret";
import { analiseAvisoAutomatico, analiseMensagemAutomatica } from "./status";
import type { InterpretacaoComMetadados } from "./regex-fallback";
import { criarDestinoSimulacao } from "./mailbox-data";
import { reprocessarFalhasReabertas } from "./mailbox-run";
import {
  LeasePerdido,
  criarOrcamentoIA,
  processarMensagens,
  type ContextoReserva,
  type DestinoLeitura,
  type IndiceLeitura,
  type Interpretador,
  type OpcoesExecucao,
  type ReservaIndexada,
} from "./mailbox-reader";

const CAIXA = "caixa@empresa-ficticia.invalid";

beforeAll(() => {
  process.env.MS_GRAPH_AUTHORIZED_EMAIL = CAIXA;
});

// ---------------------------------------------------------------------------
// Construtores
// ---------------------------------------------------------------------------

function msg(over: Partial<MensagemGraph> & { id: string }): MensagemGraph {
  return {
    conversationId: null,
    internetMessageId: `<${over.id}@hotel-ficticio.invalid>`,
    subject: "RE: Reconfirmação LOCA01",
    receivedDateTime: "2026-12-05T10:00:00Z",
    bodyContent: "<p>Reserva confirmada.</p>",
    bodyPreview: "Reserva confirmada.",
    remetente: "reservas@hotel-ficticio.invalid",
    remetenteNome: null,
    cabecalhoAutoSubmitted: null,
    cabecalhoPrecedence: null,
    cabecalhoInReplyTo: null,
    cabecalhoReferences: null,
    ...over,
  };
}

function reservaIndexada(over: Partial<ReservaIndexada> & { reservationId: string; localizador: string }): ReservaIndexada {
  return {
    dataCheckin: "2026-12-20",
    dataCheckout: "2026-12-25",
    enviosHotel: [{ id: `${over.reservationId}-inicial`, dataEnvio: "2026-12-01T10:00:00Z", tipo: "reconfirmacao_inicial", createdBy: "u1" }],
    datasEnviosSucesso: ["2026-12-01T10:00:00Z"],
    dominiosPorEnvioBroker: new Map(),
    enviosBroker: [],
    ultimoEnvioHotelQualquerStatus: null,
    ...over,
  };
}

function indicePadrao(): IndiceLeitura {
  const a = reservaIndexada({ reservationId: "res-a", localizador: "LOCA01" });
  const b = reservaIndexada({
    reservationId: "res-b",
    localizador: "LOCB02",
    dominiosPorEnvioBroker: new Map([["bs-b1", { brokerId: "broker-1", dominios: ["broker-ficticio.example"] }]]),
    datasEnviosSucesso: ["2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z"],
  });
  return {
    envios: [
      {
        reservationId: "res-a",
        emailSendId: "res-a-inicial",
        destinatario: "reservas@hotel-ficticio.invalid",
        conversationId: "conv-a",
        internetMessageId: "<envio-a@empresa-ficticia.invalid>",
        graphMessageId: "g-envio-a",
        assunto: "Reconfirmação LOCA01",
        localizador: "LOCA01",
        dataEnvio: "2026-12-01T10:00:00Z",
        origem: "hotel",
      },
      {
        reservationId: "res-b",
        emailSendId: "res-b-inicial",
        destinatario: "reservas@hotel-b.invalid",
        conversationId: "conv-b",
        internetMessageId: "<envio-b@empresa-ficticia.invalid>",
        graphMessageId: "g-envio-b",
        assunto: "Reconfirmação LOCB02",
        localizador: "LOCB02",
        dataEnvio: "2026-12-01T10:00:00Z",
        origem: "hotel",
      },
      {
        reservationId: "res-b",
        emailSendId: null,
        brokerSendId: "bs-b1",
        destinatario: "ops@broker-ficticio.example",
        conversationId: "conv-broker-b",
        internetMessageId: "<broker-b@empresa-ficticia.invalid>",
        graphMessageId: "g-broker-b",
        assunto: "Reconfirmação LOCB02",
        localizador: "LOCB02",
        dataEnvio: "2026-12-02T10:00:00Z",
        origem: "broker",
      },
    ],
    reservasExternas: [
      {
        reservationId: "res-b",
        localizador: "LOCB02",
        dataCheckin: "2026-12-20",
        dataCheckout: "2026-12-25",
        codigosExternos: ["72345678"],
        enviosBroker: [{ brokerSendId: "bs-b1", brokerId: "broker-1", dataEnvio: "2026-12-02T10:00:00Z", dominiosAutorizados: ["broker-ficticio.example"] }],
      },
    ],
    reservas: new Map([
      ["res-a", a],
      ["res-b", b],
    ]),
  };
}

function contexto(reservationId: string, over: Partial<ContextoReserva> = {}): ContextoReserva {
  return {
    reservationId,
    localizador: reservationId === "res-a" ? "LOCA01" : "LOCB02",
    statusManual: null,
    dadosParaIA: { hotel: "Hotel Fictício", localizador: "L", hospedes: "Hóspede Um", dataCheckin: "", dataCheckout: "", regimeAlimentar: "", fornecedor: "" },
    acomodacoes: [{ acomodacao: 1, localizadorExterno: null, categoria: null, regimeAlimentar: null, hospedes: ["Hóspede Um"], quantidadeHabitacoes: 1 }],
    contatosParaOrigem: { emailsHotel: [], emailsBroker: ["ops@broker-ficticio.example"] },
    respostas: [],
    emailPorUsuario: new Map([["u1", "consultor@empresa-ficticia.invalid"]]),
    ...over,
  };
}

function analise(over: Partial<InterpretacaoComMetadados>): InterpretacaoComMetadados {
  return {
    reserva_confirmada: "SIM",
    regime_alimentar_confirmado: "SIM",
    numero_confirmacao_hotel: "HCN1",
    confirmacoes_multiplas: [],
    status_pagamento: "PAGO",
    correspondencia_reserva: "CONFIRMADA",
    divergencias: [],
    evidencias_confirmacao: [],
    tipo_pendencia: "NENHUMA",
    pendencia: null,
    resumo_resposta: "ok",
    confianca: 0.9,
    _metodoInterpretacao: "REGEX",
    _consumo: CONSUMO_VAZIO,
    ...over,
  };
}

/** Interpretador fake: aviso/devolução sem IA; "exige-ia" no corpo usa IA (ou recusa sem permissão). */
function interpretadorFake(chamadas: { ia: number } = { ia: 0 }): Interpretador {
  return async (mensagem, _reserva, _estado, { classificacao, permitirIA }) => {
    const corpoTexto = mensagem.corpoHtmlOuPreview.replace(/<[^>]+>/g, "");
    const base = { corpoTexto, estadoAcomodacoes: null, contribuicao: null, classificacao };
    if (classificacao.classe === "aviso_automatico") return { ...base, analise: analiseAvisoAutomatico(), statusInterpretacao: "OK" } as ResultadoInterpretacao;
    if (classificacao.classe === "falha_entrega") return { ...base, analise: analiseMensagemAutomatica(), statusInterpretacao: "REVISAR" } as ResultadoInterpretacao;
    if (corpoTexto.includes("exige-ia")) {
      if (!permitirIA) throw new InterpretacaoExigeIA();
      chamadas.ia += 1;
      return { ...base, analise: analise({ _metodoInterpretacao: "OPENAI" }), statusInterpretacao: "OK" } as ResultadoInterpretacao;
    }
    if (corpoTexto.includes("explode")) throw new Error("HTTP 503 do provedor");
    return { ...base, analise: analise({}), statusInterpretacao: "OK" } as ResultadoInterpretacao;
  };
}

function opcoes(over: Partial<OpcoesExecucao> = {}): OpcoesExecucao {
  return { caixa: CAIXA, corte: null, limiteChamadasIA: 20, prazo: Date.now() + 60_000, equipeEmail: "equipe@empresa-ficticia.invalid", ...over };
}

async function executar(mensagens: MensagemGraph[], over: Partial<OpcoesExecucao> = {}, extras: { destino?: DestinoLeitura; contextos?: Record<string, ContextoReserva>; ia?: { ia: number } } = {}) {
  const destino = (extras.destino ?? criarDestinoSimulacao()) as ReturnType<typeof criarDestinoSimulacao>;
  const repositorio = {
    carregarIndice: async () => indicePadrao(),
    carregarIdsConhecidos: async () => new Set<string>(),
    carregarContexto: async (id: string) => extras.contextos?.[id] ?? contexto(id),
  };
  const r = await processarMensagens(mensagens, new Set(), indicePadrao(), { repositorio, destino, interpretar: interpretadorFake(extras.ia) }, opcoes(over));
  return { ...r, destino };
}

// ---------------------------------------------------------------------------

describe("processarMensagens", () => {
  it("resposta por conversa é registrada com envio vigente, critério e notificação só quando necessário", async () => {
    const r = await executar([msg({ id: "m1", conversationId: "conv-a" })]);
    expect(r.decisoes[0]).toMatchObject({ tipo: "registrada", reservationId: "res-a", criterio: "conversa", envioVigenteId: "res-a-inicial", classe: "relevante" });
    const chamada = r.destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { resposta: Record<string, unknown>; notificacao: unknown };
    expect(chamada.resposta).toMatchObject({ email_send_id: "res-a-inicial", email_send_correlacionado_id: "res-a-inicial", criterio_correspondencia: "conversa", metodo_interpretacao: "regex" });
    expect(chamada.notificacao).toBeNull();
  });

  it("C1 — conversa nova do broker citando só o localizador externo é associada (origem broker)", async () => {
    const r = await executar([msg({ id: "m2", subject: "Itinerary 72345678 update", remetente: "a2a@broker-ficticio.example", receivedDateTime: "2026-12-06T10:00:00Z" })]);
    expect(r.decisoes[0]).toMatchObject({ tipo: "registrada", reservationId: "res-b", criterio: "localizador_externo", forte: true, origem: "broker", brokerSendId: "bs-b1" });
  });

  it("C2 — aviso automático do broker é registrado sem IA, sem notificação e sem efeito no status", async () => {
    const r = await executar([
      msg({
        id: "m3",
        conversationId: "conv-broker-b",
        remetente: "suporte@broker-ficticio.example",
        cabecalhoAutoSubmitted: "auto-generated",
        bodyContent: "Please be advised we have created a query 99887766.",
        receivedDateTime: "2026-12-03T10:00:00Z",
      }),
    ]);
    expect(r.decisoes[0]).toMatchObject({ tipo: "registrada", classe: "aviso_automatico", metodo: "aviso_automatico" });
    const chamada = r.destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { notificacao: unknown };
    expect(chamada.notificacao).toBeNull();
    expect(r.metricas.avisosAutomaticos).toBe(1);
  });

  it("C3 — reserva com status manual continua lida e gera 'nova comunicação'", async () => {
    const r = await executar([msg({ id: "m4", conversationId: "conv-a" })], {}, { contextos: { "res-a": contexto("res-a", { statusManual: "CONFIRMADA" }) } });
    const chamada = r.destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { notificacao: { tipo: string; reservation_id: string; email: { destinatarios: string[] } } };
    expect(chamada.notificacao).toMatchObject({ tipo: "nova_comunicacao", reservation_id: "res-a" });
    expect(chamada.notificacao.email.destinatarios).toEqual(["equipe@empresa-ficticia.invalid", "consultor@empresa-ficticia.invalid"]);
  });

  it("devolução preserva revisão humana", async () => {
    const r = await executar([msg({ id: "m5", conversationId: "conv-a", subject: "Undeliverable: Reconfirmação LOCA01", remetente: "postmaster@outlook-ficticio.example" })]);
    expect(r.decisoes[0]).toMatchObject({ classe: "falha_entrega", metodo: "falha_entrega" });
    const chamada = r.destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { notificacao: { tipo: string } };
    expect(chamada.notificacao.tipo).toBe("revisao_humana");
  });

  it("domínio não reconhecido → ambígua com motivo próprio, sem associação", async () => {
    const r = await executar([msg({ id: "m6", subject: "Itinerary 72345678", remetente: "x@outro-ficticio.example", receivedDateTime: "2026-12-06T10:00:00Z" })]);
    expect(r.decisoes[0].tipo).toBe("dominio_nao_reconhecido");
    const chamada = r.destino.chamadas.find((c) => c.tipo === "ambigua")!.dados as { ambigua: { motivo: string } };
    expect(chamada.ambigua.motivo).toBe("dominio_nao_reconhecido");
    expect(r.destino.chamadas.some((c) => c.tipo === "resposta")).toBe(false);
  });

  it("Codex C2: localizador externo de domínio não reconhecido de OUTRA reserva não é ofuscado por correspondência fraca (só assunto)", async () => {
    // Assunto bate (fraco) com res-a; corpo traz o código externo de res-b,
    // mas de um domínio não autorizado para o broker de res-b — antes da
    // correção, a resolução por assunto "ganhava" e registrava em res-a.
    const r = await executar([
      msg({
        id: "m-conflito",
        subject: "RE: Reconfirmação LOCA01",
        remetente: "alguem@dominio-desconhecido.example",
        bodyContent: "<p>Segue o código do fornecedor 72345678.</p>",
        receivedDateTime: "2026-12-03T10:00:00Z",
      }),
    ]);
    expect(r.decisoes[0].tipo).toBe("dominio_nao_reconhecido");
    expect(r.destino.chamadas.some((c) => c.tipo === "resposta")).toBe(false);
  });

  it("sugere domínio quando o broker responde na conversa de um domínio não autorizado (cadastro intocado)", async () => {
    const r = await executar([msg({ id: "m7", conversationId: "conv-broker-b", remetente: "agente@novo-dominio-broker.example", receivedDateTime: "2026-12-03T10:00:00Z" })]);
    expect(r.decisoes[0].tipo).toBe("registrada");
    expect(r.destino.chamadas.find((c) => c.tipo === "sugestao_dominio")!.dados).toMatchObject({ brokerId: "broker-1", dominio: "novo-dominio-broker.example" });
  });

  it("nossas mensagens e conhecidas são decididas sem processamento", async () => {
    const destino = criarDestinoSimulacao();
    const repositorio = { carregarIndice: async () => indicePadrao(), carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) };
    const r = await processarMensagens(
      [msg({ id: "nossa", remetente: CAIXA }), msg({ id: "conhecida", conversationId: "conv-a" })],
      new Set(["<conhecida@hotel-ficticio.invalid>"]),
      indicePadrao(),
      { repositorio, destino, interpretar: interpretadorFake() },
      opcoes()
    );
    // Mesmo horário: ordem estável pela chave.
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["conhecida", "nossa"]);
    expect(r.ultimaDecidida?.chave).toBe("<nossa@hotel-ficticio.invalid>");
  });

  it("corte de implantação: mensagem anterior não é gravada", async () => {
    const r = await executar([msg({ id: "m8", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" })], { corte: new Date("2026-12-06T00:00:00Z") });
    expect(r.decisoes[0].tipo).toBe("anterior_ao_corte");
    expect(r.destino.chamadas).toEqual([]);
  });

  it("fora da janela (check-out + 7 dias) não é gravada, independentemente de status", async () => {
    const r = await executar([msg({ id: "m9", conversationId: "conv-a", receivedDateTime: "2027-01-05T10:00:00Z" })]);
    expect(r.decisoes[0].tipo).toBe("fora_janela");
  });

  it("orçamento de IA esgotado: adia e segura o cursor; as seguintes sem IA continuam sendo gravadas", async () => {
    const ia = { ia: 0 };
    const r = await executar(
      [
        msg({ id: "a1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z", bodyContent: "exige-ia" }),
        msg({ id: "a2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z", bodyContent: "exige-ia" }),
        msg({ id: "a3", conversationId: "conv-a", receivedDateTime: "2026-12-05T12:00:00Z" }),
      ],
      { limiteChamadasIA: 1 },
      { ia }
    );
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["registrada", "adiada", "registrada"]);
    expect(ia.ia).toBe(1);
    expect(r.ultimaDecidida?.chave).toBe("<a1@hotel-ficticio.invalid>");
  });

  it("orçamento de IA é COMPARTILHADO entre chamadas de processarMensagens (incremental + reconciliação): não reinicia a cada etapa", async () => {
    const ia = { ia: 0 };
    const orcamentoIA = criarOrcamentoIA(1);
    // Etapa 1 (ex.: incremental): consome a única chamada disponível.
    const r1 = await executar([msg({ id: "o1", conversationId: "conv-a", bodyContent: "exige-ia" })], { orcamentoIA, limiteChamadasIA: 20 }, { ia });
    expect(r1.decisoes[0].tipo).toBe("registrada");
    expect(ia.ia).toBe(1);
    expect(orcamentoIA.restantes).toBe(0);
    // Etapa 2 (ex.: reconciliação), MESMO orcamentoIA: sem saldo, mesmo com limiteChamadasIA alto.
    const r2 = await executar([msg({ id: "o2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z", bodyContent: "exige-ia" })], { orcamentoIA, limiteChamadasIA: 20 }, { ia });
    expect(r2.decisoes[0].tipo).toBe("adiada");
    expect(ia.ia).toBe(1);
  });

  it("falha transitória vira falha pendente (segura o cursor) sem travar as seguintes", async () => {
    const r = await executar([
      msg({ id: "f1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z", bodyContent: "explode" }),
      msg({ id: "f2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z" }),
    ]);
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["falha_pendente", "registrada"]);
    expect(r.ultimaDecidida).toBeNull();
    expect((r.destino.chamadas.find((c) => c.tipo === "falha")!.dados as { falha: { permanente: boolean } }).falha.permanente).toBe(false);
  });

  it("falha esgotada libera o cursor", async () => {
    const destino = { ...criarDestinoSimulacao(), registrarFalha: async () => ({ situacao: "esgotada", tentativas: 3 }) };
    const r = await executar([msg({ id: "f3", conversationId: "conv-a", bodyContent: "explode" })], {}, { destino });
    expect(r.decisoes[0].tipo).toBe("falha_esgotada");
    expect(r.ultimaDecidida?.chave).toBe("<f3@hotel-ficticio.invalid>");
  });

  it("lease perdido aborta a execução sem gravações adicionais", async () => {
    const simulado = criarDestinoSimulacao();
    let gravacoes = 0;
    const destino: DestinoLeitura = {
      ...simulado,
      registrarResposta: async () => {
        gravacoes += 1;
        throw new Error('{"message":"lease_perdido"}');
      },
    };
    await expect(
      executar([msg({ id: "l1", conversationId: "conv-a" }), msg({ id: "l2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z" })], {}, { destino })
    ).rejects.toBeInstanceOf(LeasePerdido);
    expect(gravacoes).toBe(1);
  });

  it("prazo esgotado interrompe antes da próxima mensagem; cursor fica no prefixo processado", async () => {
    let estourou = false;
    const simulado = criarDestinoSimulacao();
    const destino: DestinoLeitura = {
      ...simulado,
      registrarResposta: async (args) => {
        estourou = true;
        return simulado.registrarResposta(args);
      },
    };
    const r = await executar(
      [msg({ id: "p1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" }), msg({ id: "p2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z" })],
      { prazo: 5, agora: () => (estourou ? 10 : 0) },
      { destino }
    );
    expect(r.interrompida).toBe(true);
    expect(r.decisoes).toHaveLength(1);
    expect(r.ultimaDecidida?.chave).toBe("<p1@hotel-ficticio.invalid>");
  });

  it("horários idênticos: ordem estável pela chave; mais de 1000 mensagens processadas", async () => {
    const muitas = Array.from({ length: 1200 }, (_, i) => msg({ id: `x${String(i).padStart(4, "0")}`, subject: "outro assunto", receivedDateTime: "2026-12-05T10:00:00Z" }));
    const r = await executar(muitas.reverse());
    expect(r.decisoes).toHaveLength(1200);
    expect(r.decisoes[0].internetMessageId).toBe("<x0000@hotel-ficticio.invalid>");
    expect(r.ultimaDecidida?.chave).toBe("<x1199@hotel-ficticio.invalid>");
  });

  it("simulação: nada é gravado e o que exigiria IA é reportado", async () => {
    const r = await executar([msg({ id: "s1", conversationId: "conv-a", bodyContent: "exige-ia" })], { simulacao: true, limiteChamadasIA: 0 });
    expect(r.decisoes[0]).toMatchObject({ tipo: "registrada", precisariaIA: true });
    expect(r.destino.chamadas).toEqual([]);
  });

  it("recuperação: só a lista aprovada, silenciosa, com auditoria", async () => {
    const r = await executar(
      [msg({ id: "r1", conversationId: "conv-a" }), msg({ id: "r2", conversationId: "conv-a", receivedDateTime: "2026-12-05T11:00:00Z" })],
      { listaAprovada: new Set(["<r2@hotel-ficticio.invalid>"]), silenciosa: true, auditoria: { action: "correcao_captura_resposta_nao_registrada", lote: "L1" } }
    );
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["fora_da_lista", "registrada"]);
    const chamada = r.destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { notificacao: unknown; auditoria: { action: string } };
    expect(chamada.notificacao).toBeNull();
    expect(chamada.auditoria.action).toBe("correcao_captura_resposta_nao_registrada");
  });

  it("resposta anterior a um envio posterior usa o envio vigente no recebimento (nunca o posterior)", async () => {
    const indice = indicePadrao();
    indice.reservas.get("res-a")!.enviosHotel.push({ id: "res-a-novo", dataEnvio: "2026-12-10T10:00:00Z", tipo: "reconfirmacao_inicial", createdBy: "u1" });
    const destino = criarDestinoSimulacao();
    const repositorio = { carregarIndice: async () => indice, carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) };
    const r = await processarMensagens([msg({ id: "v1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" })], new Set(), indice, { repositorio, destino, interpretar: interpretadorFake() }, opcoes());
    expect(r.decisoes[0].envioVigenteId).toBe("res-a-inicial");
  });

  it("Codex A1: resposta a um envio SÓ AO BROKER (sem envio bem-sucedido ao hotel) é registrada, não descartada", async () => {
    const indice = indicePadrao();
    const reservaB = indice.reservas.get("res-b")!;
    // Sem nenhum envio bem-sucedido ao hotel: envioVigente(enviosHotel) é null.
    reservaB.enviosHotel = [];
    reservaB.enviosBroker = [{ id: "bs-b1", dataEnvio: "2026-12-02T10:00:00Z", tipo: "broker", createdBy: "u2" }];
    // Precisa de um envio ao hotel QUALQUER status só para ancorar a FK.
    reservaB.ultimoEnvioHotelQualquerStatus = { id: "res-b-erro", dataEnvio: "2026-12-01T09:00:00Z", tipo: "reconfirmacao_inicial", createdBy: "u1" };
    const destino = criarDestinoSimulacao();
    const repositorio = { carregarIndice: async () => indice, carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) };
    const r = await processarMensagens(
      [msg({ id: "a1-broker", conversationId: "conv-broker-b", remetente: "ops@broker-ficticio.example", receivedDateTime: "2026-12-03T10:00:00Z" })],
      new Set(),
      indice,
      { repositorio, destino, interpretar: interpretadorFake() },
      opcoes()
    );
    expect(r.decisoes[0].tipo).toBe("registrada");
    const chamada = destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { resposta: { email_send_id: string; broker_send_id: string | null } };
    expect(chamada.resposta.email_send_id).toBe("res-b-erro");
    expect(chamada.resposta.broker_send_id).toBe("bs-b1");
  });

  it("Codex A1: sem envio ao broker correlacionado e sem envio ao hotel bem-sucedido, continua sem_envio_vigente", async () => {
    const indice = indicePadrao();
    indice.reservas.get("res-a")!.enviosHotel = [];
    const destino = criarDestinoSimulacao();
    const repositorio = { carregarIndice: async () => indice, carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) };
    const r = await processarMensagens([msg({ id: "a1-sem", conversationId: "conv-a" })], new Set(), indice, { repositorio, destino, interpretar: interpretadorFake() }, opcoes());
    expect(r.decisoes[0].tipo).toBe("sem_envio_vigente");
  });

  it("Codex A1 (revisão final): o PRIMEIRO envio bem-sucedido ao hotel acontece DEPOIS do recebimento da resposta do broker — continua ancorando pelo broker, nunca sem_envio_vigente", async () => {
    const indice = indicePadrao();
    const reservaC = indice.reservas.get("res-b")!;
    // A reserva TEM um envio bem-sucedido ao hotel — mas só depois da
    // resposta do broker ter chegado (ex.: consultor corrigiu o e-mail e
    // reenviou depois). `envioVigente(enviosHotel, recebidoEm)` dá null
    // para ESTA mensagem especificamente, mesmo com enviosHotel.length > 0
    // — a versão anterior só preenchia `ultimoEnvioHotelQualquerStatus`
    // quando enviosHotel.length === 0, perdendo esse caso.
    reservaC.enviosHotel = [{ id: "res-b-corrigido", dataEnvio: "2026-12-05T08:00:00Z", tipo: "reenvio", createdBy: "u1" }];
    reservaC.enviosBroker = [{ id: "bs-b1", dataEnvio: "2026-12-02T10:00:00Z", tipo: "broker", createdBy: "u2" }];
    reservaC.ultimoEnvioHotelQualquerStatus = { id: "res-b-corrigido", dataEnvio: "2026-12-05T08:00:00Z", tipo: "reenvio", createdBy: "u1" };
    const destino = criarDestinoSimulacao();
    const repositorio = { carregarIndice: async () => indice, carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) };
    const r = await processarMensagens(
      // Recebida ANTES do envio ao hotel corrigido (2026-12-05).
      [msg({ id: "a1-tardio", conversationId: "conv-broker-b", remetente: "ops@broker-ficticio.example", receivedDateTime: "2026-12-03T10:00:00Z" })],
      new Set(),
      indice,
      { repositorio, destino, interpretar: interpretadorFake() },
      opcoes()
    );
    expect(r.decisoes[0].tipo).toBe("registrada");
    expect((r.decisoes[0] as { origem?: string }).origem).toBe("broker");
    const chamada = destino.chamadas.find((c) => c.tipo === "resposta")!.dados as { resposta: { email_send_id: string; broker_send_id: string | null } };
    // FK aponta para o envio ao hotel disponível (não decide origem/correlação).
    expect(chamada.resposta.email_send_id).toBe("res-b-corrigido");
    expect(chamada.resposta.broker_send_id).toBe("bs-b1");
  });
});

describe("remetente interno (empresa)", () => {
  it("discussão interna citando o localizador no assunto não é associada; devolução do próprio Exchange é", async () => {
    const interna = msg({ id: "int", subject: "LOCA01 – divergência de categoria", remetente: "consultor@operadora-ficticia.invalid" });
    const daCaixa = msg({ id: "dom", subject: "RE: Reconfirmação LOCA01", remetente: "colega@empresa-ficticia.invalid" });
    const devolucao = msg({
      id: "ndr",
      subject: "Não é possível entregar: Reconfirmação LOCA01",
      remetente: "postmaster@empresa-ficticia.invalid",
      bodyContent: "<p>Sua mensagem não pôde ser entregue.</p>",
    });
    const r = await executar([interna, daCaixa, devolucao], { dominiosInternos: ["operadora-ficticia.invalid"] });
    const porId = Object.fromEntries(r.decisoes.map((d) => [d.internetMessageId, d]));
    expect(porId["<int@hotel-ficticio.invalid>"]).toMatchObject({ tipo: "nossa", motivo: "remetente interno" });
    expect(porId["<dom@hotel-ficticio.invalid>"]).toMatchObject({ tipo: "nossa", motivo: "remetente interno" });
    expect(porId["<ndr@hotel-ficticio.invalid>"]).toMatchObject({ tipo: "registrada", classe: "falha_entrega" });
  });
});

describe("reprocessamento de falha reaberta pelo administrador", () => {
  it("gravada, sem correspondência, inexistente e retida pelo prazo", async () => {
    const destino = criarDestinoSimulacao();
    const repositorio = {
      carregarIndice: async () => indicePadrao(),
      carregarIdsConhecidos: async () => new Set<string>(),
      carregarContexto: async (id: string) => contexto(id),
    };
    const mensagens: Record<string, MensagemGraph> = {
      "g-ok": msg({ id: "ok", conversationId: "conv-a" }),
      "g-sem": msg({ id: "sem", subject: "Promoção de verão", remetente: "news@outro-ficticio.invalid", bodyContent: "<p>oferta</p>" }),
    };
    const falhas = [
      { internetMessageId: "<ok@hotel-ficticio.invalid>", graphMessageId: "g-ok" },
      { internetMessageId: "<sem@hotel-ficticio.invalid>", graphMessageId: "g-sem" },
      { internetMessageId: "<sumiu@x.invalid>", graphMessageId: "g-sumiu" },
    ];
    const buscados: string[] = [];
    const resumo = await reprocessarFalhasReabertas({
      buscarPorId: async (id) => {
        buscados.push(id);
        return mensagens[id] ?? null;
      },
      listarFalhas: async (limite) => falhas.slice(0, limite),
      destino: destino as unknown as Parameters<typeof reprocessarFalhasReabertas>[0]["destino"],
      processar: (lista) =>
        processarMensagens(lista, new Set(), indicePadrao(), { repositorio, destino, interpretar: interpretadorFake() }, opcoes()),
      prazo: Date.now() + 60_000,
      agora: Date.now,
    });
    expect(buscados).toEqual(["g-ok", "g-sem", "g-sumiu"]);
    expect(resumo).toEqual({ solicitadas: 3, resolvidas: 2, inexistentes: 1, retidas: 0 });
    const resolvidas = destino.chamadas.filter((c) => c.tipo === "resolver_falha").map((c) => c.dados);
    // A gravada é resolvida pela própria RPC de registro; as demais, explicitamente.
    expect(resolvidas.sort()).toEqual(["<sem@hotel-ficticio.invalid>", "<sumiu@x.invalid>"]);
    expect(destino.chamadas.some((c) => c.tipo === "cursor")).toBe(false);

    const semPrazo = await reprocessarFalhasReabertas({
      buscarPorId: async () => {
        throw new Error("não deveria buscar sem prazo");
      },
      listarFalhas: async () => falhas,
      destino: destino as unknown as Parameters<typeof reprocessarFalhasReabertas>[0]["destino"],
      processar: async () => {
        throw new Error("não deveria processar");
      },
      prazo: Date.now() + 1_000,
      agora: Date.now,
    });
    expect(semPrazo).toEqual({ solicitadas: 3, resolvidas: 0, inexistentes: 0, retidas: 3 });
  });
});

describe("Codex C1 — listarEProcessarIntercalado (listagem + processamento intercalados entre páginas)", () => {
  function fonteDePaginas(paginas: MensagemGraph[][], opts: { completa?: boolean } = {}) {
    return {
      listar: async ({ aoPagina }: { aoPagina?: (p: readonly MensagemGraph[]) => Promise<void> }) => {
        const todas: MensagemGraph[] = [];
        for (const pagina of paginas) {
          if (aoPagina) await aoPagina(pagina);
          todas.push(...pagina);
        }
        return { mensagens: todas, completa: opts.completa ?? true, limiteCursorSeguro: null };
      },
    };
  }

  function deps(destino: DestinoLeitura) {
    return { repositorio: { carregarIndice: async () => indicePadrao(), carregarIdsConhecidos: async () => new Set<string>(), carregarContexto: async (id: string) => contexto(id) }, destino, interpretar: interpretadorFake() };
  }

  it("acumula o prefixo contínuo de decididas ao longo de VÁRIAS páginas (nenhuma processada dentro de uma mesma chamada só)", async () => {
    const { listarEProcessarIntercalado } = await import("./mailbox-reader");
    const destino = criarDestinoSimulacao();
    const paginas = [
      [msg({ id: "pg1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" })],
      [msg({ id: "pg2", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:01:00Z" })],
    ];
    const r = await listarEProcessarIntercalado(fonteDePaginas(paginas), { desde: new Date("2026-12-01"), prazo: Date.now() + 60_000 }, new Set(), indicePadrao(), deps(destino), opcoes());
    expect(r.metricas.registradas).toBe(2);
    expect(r.ultimaDecidida?.chave).toBe("<pg2@hotel-ficticio.invalid>");
    expect(r.listagemCompleta).toBe(true);
  });

  it("uma página com mensagem ADIADA (orçamento de IA) fecha o prefixo — página seguinte, mesmo decidida, não reabre nem avança a âncora do cursor", async () => {
    const { listarEProcessarIntercalado } = await import("./mailbox-reader");
    const destino = criarDestinoSimulacao();
    const paginas = [
      [msg({ id: "ia1", conversationId: "conv-a", bodyContent: "exige-ia", receivedDateTime: "2026-12-05T10:00:00Z" })],
      [msg({ id: "ia2", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:01:00Z" })],
    ];
    const r = await listarEProcessarIntercalado(fonteDePaginas(paginas), { desde: new Date("2026-12-01"), prazo: Date.now() + 60_000 }, new Set(), indicePadrao(), deps(destino), { ...opcoes(), limiteChamadasIA: 0 });
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["adiada", "registrada"]);
    // A âncora do cursor fica null: a 1ª mensagem (adiada) já fecha o prefixo.
    expect(r.ultimaDecidida).toBeNull();
  });

  it("erro na listagem (página seguinte falhou) preserva o processamento das páginas anteriores — listagemCompleta=false, interrompida=true", async () => {
    const { listarEProcessarIntercalado } = await import("./mailbox-reader");
    const destino = criarDestinoSimulacao();
    const fonteComErro = {
      listar: async ({ aoPagina }: { aoPagina?: (p: readonly MensagemGraph[]) => Promise<void> }) => {
        if (aoPagina) await aoPagina([msg({ id: "ok1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" })]);
        throw new Error("Falha ao listar mensagens (HTTP 500)");
      },
    } satisfies Pick<import("./mailbox-reader").FonteMensagens, "listar">;
    const r = await listarEProcessarIntercalado(fonteComErro, { desde: new Date("2026-12-01"), prazo: Date.now() + 60_000 }, new Set(), indicePadrao(), deps(destino), opcoes());
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["registrada"]);
    expect(r.listagemCompleta).toBe(false);
    expect(r.interrompida).toBe(true);
    expect(r.ultimaDecidida?.chave).toBe("<ok1@hotel-ficticio.invalid>");
  });

  it("Codex C1 (revisão final): grupo de receivedDateTime empatado ainda ABERTO (listagem incompleta) — processa e grava tudo, mas NÃO avança o cursor para dentro do grupo incerto", async () => {
    const { listarEProcessarIntercalado } = await import("./mailbox-reader");
    const destino = criarDestinoSimulacao();
    // 3 mensagens no MESMO instante (10:05): nenhuma delas é segura para o
    // cursor avançar, porque a listagem não confirmou que não há mais
    // irmãs numa página ainda não buscada (prazo esgotado no meio delas).
    const paginas = [
      [
        msg({ id: "f1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:00:00Z" }),
        msg({ id: "f2", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:05:00Z" }),
      ],
      [msg({ id: "f3", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:05:00Z" })],
    ];
    const fonte = {
      listar: async ({ aoPagina }: { aoPagina?: (p: readonly MensagemGraph[]) => Promise<void> }) => {
        const todas: MensagemGraph[] = [];
        for (const pagina of paginas) {
          if (aoPagina) await aoPagina(pagina);
          todas.push(...pagina);
        }
        // Prazo esgotou no meio do grupo 10:05: o único instante distinto
        // ANTERIOR a ele (10:00) é o limite seguro — ver limiteAnteriorAoUltimoGrupo.
        return { mensagens: todas, completa: false, limiteCursorSeguro: "2026-12-05T10:00:00Z" };
      },
    };
    const r = await listarEProcessarIntercalado(fonte, { desde: new Date("2026-12-01"), prazo: Date.now() + 60_000 }, new Set(), indicePadrao(), deps(destino), opcoes());
    // Todas as 3 mensagens foram PROCESSADAS e gravadas — nenhuma descartada.
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["registrada", "registrada", "registrada"]);
    expect(r.listagemCompleta).toBe(false);
    // O cursor só avança até f1 (10:00) — nunca para dentro do grupo 10:05,
    // mesmo as mensagens desse grupo já estando decididas/gravadas nesta
    // execução. A sobreposição de 60 min da próxima execução reencontra
    // f2/f3 e as pula pelo dedup (já conhecidas), eventualmente confirmando
    // o grupo e avançando o cursor.
    expect(r.ultimaDecidida?.chave).toBe("<f1@hotel-ficticio.invalid>");
  });

  it("Codex C1 (revisão final): janela INTEIRA é um único instante empatado e incompleta — nenhum avanço de cursor, mas tudo processado", async () => {
    const { listarEProcessarIntercalado } = await import("./mailbox-reader");
    const destino = criarDestinoSimulacao();
    const paginas = [
      [msg({ id: "u1", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:05:00Z" })],
      [msg({ id: "u2", conversationId: "conv-a", receivedDateTime: "2026-12-05T10:05:00Z" })],
    ];
    const fonte = {
      listar: async ({ aoPagina }: { aoPagina?: (p: readonly MensagemGraph[]) => Promise<void> }) => {
        const todas: MensagemGraph[] = [];
        for (const pagina of paginas) {
          if (aoPagina) await aoPagina(pagina);
          todas.push(...pagina);
        }
        return { mensagens: todas, completa: false, limiteCursorSeguro: null };
      },
    };
    const r = await listarEProcessarIntercalado(fonte, { desde: new Date("2026-12-01"), prazo: Date.now() + 60_000 }, new Set(), indicePadrao(), deps(destino), opcoes());
    expect(r.decisoes.map((d) => d.tipo)).toEqual(["registrada", "registrada"]);
    expect(r.ultimaDecidida).toBeNull();
  });
});

describe("isolamento do modo produção (§1)", () => {
  it("só as duas rotas de leitura importam mailbox-run (único módulo que move o cursor)", () => {
    const raiz = path.resolve(__dirname, "../../..");
    const encontrados: string[] = [];
    const varrer = (dir: string) => {
      for (const nome of fs.readdirSync(dir)) {
        const caminho = path.join(dir, nome);
        if (fs.statSync(caminho).isDirectory()) varrer(caminho);
        else if (/\.(ts|tsx)$/.test(nome) && !nome.endsWith(".test.ts") && fs.readFileSync(caminho, "utf8").includes("hotel-replies/mailbox-run")) {
          encontrados.push(path.relative(raiz, caminho));
        }
      }
    };
    varrer(path.join(raiz, "src"));
    expect(encontrados.sort()).toEqual(["src/app/api/audit/verificar-respostas/route.ts", "src/app/api/jobs/ler-respostas/route.ts"]);
  });
});
