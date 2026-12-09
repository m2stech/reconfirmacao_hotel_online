import { describe, expect, it, vi } from "vitest";
import type { ReservaPendenteDeResposta } from "./pending";
import type { MensagemEncontrada } from "@/lib/graph/read-mail";

function pendenteBase(overrides: Partial<ReservaPendenteDeResposta> = {}): ReservaPendenteDeResposta {
  return {
    emailSendId: "send-1",
    reservationId: "reserva-1",
    createdByEnvioOriginal: null,
    envios: [
      {
        destinatario: "reservas@hotel.test",
        conversationId: "conv-1",
        internetMessageId: "<envio@snow.test>",
        graphMessageId: "graph-envio",
        assunto: "Confirmação de reserva",
        localizador: "9QGJZN",
        dataEnvio: "2026-10-01T10:00:00Z",
        origem: "hotel",
      },
    ],
    contatosParaOrigem: { emailsHotel: ["reservas@hotel.test"], emailsBroker: [] },
    estadoAcomodacoes: null,
    dadosParaIA: {
      hotel: "Hotel Fictício",
      localizador: "9QGJZN",
      hospedes: "Hóspede Um",
      dataCheckin: "10/12/2026",
      dataCheckout: "15/12/2026",
      regimeAlimentar: "Café da manhã",
      fornecedor: "Fornecedor Fictício",
    },
    ...overrides,
  };
}

function mensagemBase(overrides: Partial<MensagemEncontrada> = {}): MensagemEncontrada {
  return {
    id: "msg-1",
    conversationId: "conv-1",
    internetMessageId: "<msg-1@hotel.test>",
    subject: "Re: Reconfirmação 9QGJZN",
    receivedDateTime: "2026-10-02T10:00:00Z",
    bodyContent: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: HCN-1</p><p>Pagamento: Pago</p>",
    bodyPreview: null,
    remetente: "reservas@hotel.test",
    remetenteNome: null,
    cabecalhoAutoSubmitted: null,
    cabecalhoPrecedence: null,
    cabecalhoInReplyTo: null,
    cabecalhoReferences: null,
    criterioCorrespondencia: "conversa",
    ...overrides,
  };
}

async function montarAmbiente(options: {
  pendentes: ReservaPendenteDeResposta[];
  mensagensPorReserva: Record<string, MensagemEncontrada[]>;
  internetIdsConhecidos?: Set<string>;
  persistirMock?: ReturnType<typeof vi.fn>;
}) {
  vi.resetModules();

  vi.doMock("./pending", () => ({
    listarReservasAguardandoResposta: vi.fn().mockResolvedValue(options.pendentes),
  }));

  vi.doMock("./queries", () => ({
    listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(options.internetIdsConhecidos ?? new Set()),
  }));

  vi.doMock("@/lib/graph/read-mail", () => ({
    buscarMensagensDaConversa: vi.fn((envio: ReservaPendenteDeResposta["envios"][number]) => {
      const reserva = options.pendentes.find((p) => p.envios.includes(envio));
      return Promise.resolve(reserva ? options.mensagensPorReserva[reserva.reservationId] ?? [] : []);
    }),
  }));

  const persistirMock = options.persistirMock ?? vi.fn().mockResolvedValue({ id: "reply-1" });
  vi.doMock("./send-index", () => ({
    carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
    listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
    registrarRespostaAmbigua: vi.fn().mockResolvedValue(true),
  }));
  vi.doMock("./persist", () => ({ persistirInterpretacao: persistirMock }));

  vi.doMock("@/features/notifications/notify", () => ({ notificar: vi.fn().mockResolvedValue(undefined) }));

  return { persistirMock };
}

describe("processarLoteDeRespostas", () => {
  it("processa mensagem estruturada (regex) sem gastar chamada de IA", async () => {
    const pendente = pendenteBase();
    const { persistirMock } = await montarAmbiente({
      pendentes: [pendente],
      mensagensPorReserva: { "reserva-1": [mensagemBase()] },
    });

    const { processarLoteDeRespostas } = await import("./process-batch");
    const supabaseFake = {} as never;

    const resumo = await processarLoteDeRespostas(supabaseFake, { limiteReservas: 10, limiteChamadasIA: 5 });

    expect(resumo.reservasVerificadas).toBe(1);
    expect(resumo.mensagensEncontradas).toBe(1);
    expect(resumo.respostasProcessadas).toBe(1);
    expect(resumo.chamadasIA).toBe(0);
    expect(persistirMock).toHaveBeenCalledTimes(1);
  });

  it("aciona o circuit breaker e interrompe o lote após o limite de chamadas de IA", async () => {
    const pendente1 = pendenteBase({ emailSendId: "send-1", reservationId: "reserva-1" });
    const pendente2 = pendenteBase({ emailSendId: "send-2", reservationId: "reserva-2" });

    // Mensagens em texto livre (sem formato estruturado) forçam o caminho da IA.
    const mensagemTextoLivre = (id: string) =>
      mensagemBase({ id, internetMessageId: `<${id}@hotel.test>`, bodyContent: "<p>Confirmamos tudo certo por aqui.</p>" });

    vi.resetModules();
    vi.doMock("./pending", () => ({
      listarReservasAguardandoResposta: vi.fn().mockResolvedValue([pendente1, pendente2]),
    }));
    vi.doMock("./queries", () => ({
      listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(new Set()),
    }));
    vi.doMock("@/lib/graph/read-mail", () => ({
      buscarMensagensDaConversa: vi.fn((envio: ReservaPendenteDeResposta["envios"][number]) => {
        if (pendente1.envios.includes(envio)) return Promise.resolve([mensagemTextoLivre("msg-1")]);
        if (pendente2.envios.includes(envio)) return Promise.resolve([mensagemTextoLivre("msg-2")]);
        return Promise.resolve([]);
      }),
    }));
    vi.doMock("./send-index", () => ({
      carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
      listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
      registrarRespostaAmbigua: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock("./persist", () => ({ persistirInterpretacao: vi.fn().mockResolvedValue({ id: "reply-1" }) }));
    vi.doMock("@/lib/openai/client", async () => {
      const real = await vi.importActual<typeof import("@/lib/openai/client")>("@/lib/openai/client");
      return {
        ...real,
        interpretarRespostaIA: vi.fn().mockResolvedValue({
          analise: {
            reserva_confirmada: "SIM",
            regime_alimentar_confirmado: "SIM",
            numero_confirmacao_hotel: "HCN-1",
            confirmacoes_multiplas: [],
            status_pagamento: "PAGO",
            correspondencia_reserva: "CONFIRMADA",
            divergencias: [],
            evidencias_confirmacao: [],
            tipo_pendencia: "NENHUMA",
            pendencia: null,
            resumo_resposta: "Reserva confirmada.",
            confianca: 0.9,
          },
          consumo: { inputTokens: 10, outputTokens: 10, totalTokens: 20, custoUsd: 0.000001 },
        }),
      };
    });
    vi.doMock("@/features/notifications/notify", () => ({ notificar: vi.fn().mockResolvedValue(undefined) }));

    const { processarLoteDeRespostas } = await import("./process-batch");
    const supabaseFake = {} as never;

    // limiteChamadasIA = 1: a 1ª reserva consome a única chamada permitida, a 2ª nunca é processada.
    const resumo = await processarLoteDeRespostas(supabaseFake, { limiteReservas: 10, limiteChamadasIA: 1 });

    expect(resumo.chamadasIA).toBe(1);
    expect(resumo.circuitBreakerAcionado).toBe(true);
    // M15: a busca no Graph (fase 1) cobre o lote inteiro; o circuit breaker
    // limita as chamadas de IA (fase 2) — a 2ª mensagem não é interpretada.
    expect(resumo.reservasVerificadas).toBe(2);
    expect(resumo.respostasProcessadas).toBe(1);

    vi.doUnmock("@/lib/openai/client");
  });

  it("isola erro de uma reserva sem interromper o processamento das demais", async () => {
    const pendente1 = pendenteBase({ emailSendId: "send-1", reservationId: "reserva-1" });
    const pendente2 = pendenteBase({ emailSendId: "send-2", reservationId: "reserva-2" });

    vi.resetModules();
    vi.doMock("./pending", () => ({
      listarReservasAguardandoResposta: vi.fn().mockResolvedValue([pendente1, pendente2]),
    }));
    vi.doMock("./queries", () => ({
      listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(new Set()),
    }));
    vi.doMock("@/lib/graph/read-mail", () => ({
      buscarMensagensDaConversa: vi.fn((envio: ReservaPendenteDeResposta["envios"][number]) => {
        if (pendente1.envios.includes(envio)) return Promise.reject(new Error("Graph HTTP 500"));
        if (pendente2.envios.includes(envio)) return Promise.resolve([mensagemBase()]);
        return Promise.resolve([]);
      }),
    }));
    vi.doMock("./send-index", () => ({
      carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
      listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
      registrarRespostaAmbigua: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock("./persist", () => ({ persistirInterpretacao: vi.fn().mockResolvedValue({ id: "reply-1" }) }));
    vi.doMock("@/features/notifications/notify", () => ({ notificar: vi.fn().mockResolvedValue(undefined) }));

    const { processarLoteDeRespostas } = await import("./process-batch");
    const supabaseFake = {} as never;

    const resumo = await processarLoteDeRespostas(supabaseFake, { limiteReservas: 10, limiteChamadasIA: 5 });

    expect(resumo.reservasVerificadas).toBe(2);
    expect(resumo.erros).toHaveLength(1);
    expect(resumo.erros[0].reservationId).toBe("reserva-1");
    expect(resumo.respostasProcessadas).toBe(1);
  });

  it("encontra a resposta que só chega na conversa do broker, não na do hotel (caso real YDKM7W/JM1XJW, 2026-11-26: Hotelbeds reconfirmou a reserva respondendo ao e-mail enviado via \"Enviar para Broker\", nunca na thread original com o hotel)", async () => {
    const pendente = pendenteBase({
      envios: [
        {
          destinatario: "reservas@hotel.test",
          conversationId: "conv-hotel",
          internetMessageId: "<envio-hotel@snow.test>",
          graphMessageId: "graph-envio-hotel",
          assunto: "Confirmação de reserva",
          localizador: "9QGJZN",
          dataEnvio: "2026-10-01T10:00:00Z",
          origem: "hotel",
        },
        {
          destinatario: "broker@hotelbeds.test",
          conversationId: "conv-broker",
          internetMessageId: "<envio-broker@snow.test>",
          graphMessageId: "graph-envio-broker",
          assunto: "Confirmação de reserva",
          localizador: "9QGJZN",
          dataEnvio: "2026-10-03T10:00:00Z",
          origem: "broker",
          brokerSendId: "broker-send-1",
        },
      ],
    });

    vi.resetModules();
    vi.doMock("./pending", () => ({
      listarReservasAguardandoResposta: vi.fn().mockResolvedValue([pendente]),
    }));
    vi.doMock("./queries", () => ({
      listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(new Set()),
    }));
    vi.doMock("@/lib/graph/read-mail", () => ({
      buscarMensagensDaConversa: vi.fn((envio: ReservaPendenteDeResposta["envios"][number]) => {
        if (envio.destinatario === "reservas@hotel.test") return Promise.resolve([]);
        if (envio.destinatario === "broker@hotelbeds.test") return Promise.resolve([mensagemBase()]);
        return Promise.resolve([]);
      }),
    }));
    const persistirMock = vi.fn().mockResolvedValue({ id: "reply-1" });
    vi.doMock("./send-index", () => ({
      carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
      listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
      registrarRespostaAmbigua: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock("./persist", () => ({ persistirInterpretacao: persistirMock }));
    vi.doMock("@/features/notifications/notify", () => ({ notificar: vi.fn().mockResolvedValue(undefined) }));

    const { processarLoteDeRespostas } = await import("./process-batch");
    const supabaseFake = {} as never;

    const resumo = await processarLoteDeRespostas(supabaseFake, { limiteReservas: 10, limiteChamadasIA: 5 });

    expect(resumo.mensagensEncontradas).toBe(1);
    expect(resumo.respostasProcessadas).toBe(1);
    expect(persistirMock).toHaveBeenCalledTimes(1);
    expect(persistirMock.mock.calls[0][1]).toBe("send-1");
  });

});

describe("M14 RF03 — metadados e origem das respostas", () => {
  function pendenteComBroker(): ReservaPendenteDeResposta {
    return pendenteBase({
      envios: [
        {
          destinatario: "reservas@hotel.test",
          conversationId: "conv-hotel",
          internetMessageId: "<envio-hotel@snow.test>",
          graphMessageId: "graph-envio-hotel",
          assunto: "Confirmação de reserva",
          localizador: "9QGJZN",
          dataEnvio: "2026-10-01T10:00:00Z",
          origem: "hotel",
        },
        {
          destinatario: "broker@broker.test",
          conversationId: "conv-broker",
          internetMessageId: "<envio-broker@snow.test>",
          graphMessageId: "graph-envio-broker",
          assunto: "Confirmação de reserva",
          localizador: "9QGJZN",
          dataEnvio: "2026-10-03T10:00:00Z",
          origem: "broker",
          brokerSendId: "broker-send-1",
        },
      ],
      contatosParaOrigem: { emailsHotel: ["reservas@hotel.test"], emailsBroker: ["broker@broker.test"] },
    });
  }

  async function ambientePorEnvio(pendente: ReservaPendenteDeResposta, porDestinatario: Record<string, MensagemEncontrada[]>) {
    vi.resetModules();
    vi.doMock("./pending", () => ({ listarReservasAguardandoResposta: vi.fn().mockResolvedValue([pendente]) }));
    vi.doMock("./queries", () => ({ listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(new Set()) }));
    vi.doMock("@/lib/graph/read-mail", () => ({
      buscarMensagensDaConversa: vi.fn((envio: ReservaPendenteDeResposta["envios"][number]) =>
        Promise.resolve(porDestinatario[envio.destinatario] ?? [])
      ),
    }));
    const persistirMock = vi.fn().mockResolvedValue({ id: "reply-1" });
    vi.doMock("./send-index", () => ({
      carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
      listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
      registrarRespostaAmbigua: vi.fn().mockResolvedValue(true),
    }));
    vi.doMock("./persist", () => ({ persistirInterpretacao: persistirMock }));
    vi.doMock("@/features/notifications/notify", () => ({ notificar: vi.fn().mockResolvedValue(undefined) }));
    const { processarLoteDeRespostas } = await import("./process-batch");
    const resumo = await processarLoteDeRespostas({} as never, { limiteReservas: 10, limiteChamadasIA: 5 });
    return { resumo, persistirMock };
  }

  it("resposta do hotel: grava remetente, nome, assunto e origem = hotel", async () => {
    const pendente = pendenteComBroker();
    const mensagem = mensagemBase({
      remetente: "reservas@hotel.test",
      remetenteNome: "Reservas Hotel Fictício",
      subject: "RE: Confirmação de reserva",
      criterioCorrespondencia: "conversa",
    });
    const { persistirMock } = await ambientePorEnvio(pendente, { "reservas@hotel.test": [mensagem] });

    expect(persistirMock).toHaveBeenCalledTimes(1);
    expect(persistirMock.mock.calls[0][1]).toBe("send-1");
    expect(persistirMock.mock.calls[0][2]).toMatchObject({
      internetMessageId: "<msg-1@hotel.test>",
      recebidoEm: "2026-10-02T10:00:00Z",
      remetenteEmail: "reservas@hotel.test",
      remetenteNome: "Reservas Hotel Fictício",
      assunto: "RE: Confirmação de reserva",
      origem: "hotel",
      brokerSendId: null,
    });
  });

  it("resposta do broker na conversa do broker: origem = broker com o broker_send correlacionado, ainda contra o email_send do hotel", async () => {
    const pendente = pendenteComBroker();
    const mensagem = mensagemBase({
      id: "msg-broker",
      internetMessageId: "<msg-broker@broker.test>",
      remetente: "broker@broker.test",
      remetenteNome: "Broker Fictício",
      criterioCorrespondencia: "conversa",
    });
    const { persistirMock } = await ambientePorEnvio(pendente, { "broker@broker.test": [mensagem] });

    expect(persistirMock.mock.calls[0][1]).toBe("send-1");
    expect(persistirMock.mock.calls[0][2]).toMatchObject({ origem: "broker", brokerSendId: "broker-send-1", remetenteNome: "Broker Fictício" });
  });

  it("mensagem casada só por assunto nas duas conversas, remetente desconhecido: grava uma vez, origem = indeterminada", async () => {
    const pendente = pendenteComBroker();
    const mensagem = mensagemBase({ remetente: "no-reply@helpdesk.test", criterioCorrespondencia: "assunto" });
    const { resumo, persistirMock } = await ambientePorEnvio(pendente, {
      "reservas@hotel.test": [mensagem],
      "broker@broker.test": [mensagem],
    });

    expect(resumo.mensagensEncontradas).toBe(1);
    expect(persistirMock).toHaveBeenCalledTimes(1);
    expect(persistirMock.mock.calls[0][2]).toMatchObject({ origem: "indeterminada", brokerSendId: null });
  });

  it("leitura de respostas continua para reserva com cobrança suspensa (envio ao broker): respostas do hotel e do broker processadas", async () => {
    const pendente = pendenteComBroker();
    const doHotel = mensagemBase({ id: "h", internetMessageId: "<h@hotel.test>", receivedDateTime: "2026-10-04T10:00:00Z" });
    const doBroker = mensagemBase({
      id: "b",
      internetMessageId: "<b@broker.test>",
      remetente: "broker@broker.test",
      receivedDateTime: "2026-10-05T10:00:00Z",
    });
    const { resumo, persistirMock } = await ambientePorEnvio(pendente, {
      "reservas@hotel.test": [doHotel],
      "broker@broker.test": [doBroker],
    });

    expect(resumo.respostasProcessadas).toBe(2);
    expect(persistirMock.mock.calls.map((c) => c[2].origem)).toEqual(["hotel", "broker"]);
  });
});

describe("processarLoteDeRespostas — M15 resposta ambígua", () => {
  async function ambienteAmbiguo(registrarRetorna: boolean, limiteChamadasIA = 5) {
    const pendente1 = pendenteBase({ emailSendId: "send-1", reservationId: "reserva-1" });
    const pendente2 = pendenteBase({
      emailSendId: "send-2",
      reservationId: "reserva-2",
      envios: [{ ...pendenteBase().envios[0], conversationId: "conv-2", internetMessageId: "<envio-2@snow.test>", graphMessageId: "graph-envio-2" }],
    });
    // A mesma mensagem casa só por assunto com as duas reservas (mesmo hotel,
    // localizador e assunto) — o remetente não desempata.
    const mensagem = mensagemBase({ conversationId: "conv-outra", criterioCorrespondencia: "assunto" });

    vi.resetModules();
    vi.doMock("./pending", () => ({ listarReservasAguardandoResposta: vi.fn().mockResolvedValue([pendente1, pendente2]) }));
    vi.doMock("./queries", () => ({ listarInternetMessageIdsConhecidos: vi.fn().mockResolvedValue(new Set()) }));
    vi.doMock("@/lib/graph/read-mail", () => ({ buscarMensagensDaConversa: vi.fn().mockResolvedValue([mensagem]) }));
    const registrar = vi.fn().mockResolvedValue(registrarRetorna);
    vi.doMock("./send-index", () => ({
      carregarIndiceDeEnvios: vi.fn().mockResolvedValue([]),
      listarRespostasAmbiguasConhecidas: vi.fn().mockResolvedValue(new Set()),
      registrarRespostaAmbigua: registrar,
    }));
    const persistir = vi.fn().mockResolvedValue({ id: "reply-1" });
    vi.doMock("./persist", () => ({ persistirInterpretacao: persistir }));
    const interpretar = vi.fn();
    vi.doMock("./interpret", async (importOriginal) => ({ ...(await importOriginal<object>()), interpretarResposta: interpretar }));
    const notificar = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@/features/notifications/notify", () => ({ notificar }));

    const { processarLoteDeRespostas } = await import("./process-batch");
    const resumo = await processarLoteDeRespostas({} as never, { limiteReservas: 10, limiteChamadasIA });
    return { resumo, registrar, persistir, interpretar, notificar };
  }

  it("não associa a nenhuma reserva, não chama IA, registra e notifica uma vez", async () => {
    const { resumo, registrar, persistir, interpretar, notificar } = await ambienteAmbiguo(true);
    expect(resumo.respostasAmbiguas).toBe(1);
    expect(resumo.respostasProcessadas).toBe(0);
    expect(resumo.chamadasIA).toBe(0);
    expect(persistir).not.toHaveBeenCalled();
    expect(interpretar).not.toHaveBeenCalled();
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar.mock.calls[0][1].candidatas.map((c: { reservationId: string }) => c.reservationId).sort()).toEqual(["reserva-1", "reserva-2"]);
    expect(notificar).toHaveBeenCalledTimes(1);
    expect(notificar.mock.calls[0][1]).toMatchObject({ tipo: "revisao_humana" });
  });

  it("limite de IA esgotado não impede registrar e notificar a ambígua (não consome IA)", async () => {
    const { resumo, registrar, interpretar, notificar } = await ambienteAmbiguo(true, 0);
    expect(resumo.respostasAmbiguas).toBe(1);
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(notificar).toHaveBeenCalledTimes(1);
    expect(interpretar).not.toHaveBeenCalled();
  });

  it("já registrada em execução anterior: não notifica de novo", async () => {
    const { notificar, persistir } = await ambienteAmbiguo(false);
    expect(notificar).not.toHaveBeenCalled();
    expect(persistir).not.toHaveBeenCalled();
  });
});
