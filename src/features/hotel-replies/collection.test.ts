import { describe, expect, it, vi } from "vitest";
import type { ReservaElegivelParaCobranca, SelecaoParaCobranca } from "./collection-pending";

function reservaBase(overrides: Partial<ReservaElegivelParaCobranca> = {}): ReservaElegivelParaCobranca {
  return {
    reservationId: "res-1",
    hotelId: "hotel-1",
    emailSendId: "send-1",
    destinatario: "reservas@hotel.test",
    assuntoOriginal: "Confirmação de reserva - Hotel Teste - Checkin: 15/12/2026",
    paisHotel: "Brasil",
    graphMessageId: "graph-1",
    internetMessageId: "<envio@snow.test>",
    localizador: "9QGJZN",
    tentativas: 0,
    createdByEnvioOriginal: "user-1",
    ...overrides,
  };
}

type NotificacaoExistente = { reservation_id: string; mensagem: string };

function montarSupabaseFake(
  options: { notificacoesExistentes?: NotificacaoExistente[]; ordem?: string[]; statusAuditPorReserva?: Record<string, string> } = {}
) {
  const updates: Record<string, unknown>[] = [];
  return {
    fake: {
      schema() {
        return {
          from(tabela: string) {
            if (tabela === "reservations") {
              return {
                update: (valores: Record<string, unknown>) => ({
                  eq: () => {
                    updates.push(valores);
                    return Promise.resolve({ error: null });
                  },
                }),
              };
            }
            if (tabela === "notificacoes") {
              options.ordem?.push("consulta-notificacoes");
              const resultado = Promise.resolve({ data: options.notificacoesExistentes ?? [], error: null });
              const cadeia = {
                select: () => cadeia,
                eq: () => cadeia,
                in: () => cadeia,
                ilike: () => resultado,
              };
              return cadeia;
            }
            // Codex A6: revalidação de status imediatamente antes do Graph.
            // Default "AGUARDANDO_RESPOSTA" (não bloqueia os demais testes);
            // `statusAuditPorReserva` simula uma resposta chegada no meio do lote.
            if (tabela === "audit_status") {
              let reservationId: string | undefined;
              const cadeia = {
                select: () => cadeia,
                eq: (_coluna: string, valor: string) => {
                  reservationId = valor;
                  return cadeia;
                },
                maybeSingle: () =>
                  Promise.resolve({ data: { status: options.statusAuditPorReserva?.[reservationId ?? ""] ?? "AGUARDANDO_RESPOSTA" }, error: null }),
              };
              return cadeia;
            }
            throw new Error(`tabela não mockada: ${tabela}`);
          },
        };
      },
    } as never,
    updates,
  };
}

async function montarAmbiente(options: {
  elegiveis: ReservaElegivelParaCobranca[];
  bloqueadas?: ReservaElegivelParaCobranca[];
  suspensasNaSelecao?: number;
  responderHotelMock?: ReturnType<typeof vi.fn>;
  /** Resposta da verificação de broker por chamada (1ª, 2ª, ...); default: nunca. */
  brokerEnviadoNaChamada?: (reservationId: string, numeroChamada: number) => boolean;
  classificacaoDestinatario?: "elegivel" | "obsoleto" | "nao_cadastrado";
  ordem?: string[];
}) {
  vi.resetModules();
  const ordem = options.ordem ?? [];

  const selecao: SelecaoParaCobranca = {
    elegiveis: options.elegiveis,
    bloqueadasPorContatoObsoleto: options.bloqueadas ?? [],
    suspensasPorBroker: options.suspensasNaSelecao ?? 0,
  };
  const listarMock = vi.fn().mockResolvedValue(selecao);
  vi.doMock("./collection-pending", () => ({
    listarReservasParaCobranca: listarMock,
    MAX_TENTATIVAS_COBRANCA: 3,
    INTERVALO_COBRANCA_HORAS: 24,
  }));

  const chamadasBroker = new Map<string, number>();
  const brokerMock = vi.fn((_supabase: unknown, reservationId: string) => {
    const n = (chamadasBroker.get(reservationId) ?? 0) + 1;
    chamadasBroker.set(reservationId, n);
    ordem.push(`broker-check-${n}`);
    return Promise.resolve(options.brokerEnviadoNaChamada?.(reservationId, n) ?? false);
  });
  vi.doMock("@/features/brokers/cobranca-suspensa", () => ({ reservaTemEnvioBrokerBemSucedido: brokerMock }));

  const contatoMock = vi.fn(() => {
    ordem.push("contato-check");
    return Promise.resolve(options.classificacaoDestinatario ?? "elegivel");
  });
  vi.doMock("@/features/hotels/contact-eligibility", () => ({ verificarDestinatarioElegivel: contatoMock }));

  const responderHotelMock =
    options.responderHotelMock ??
    vi.fn().mockResolvedValue({
      sucesso: true,
      graphMessageId: "graph-novo",
      conversationId: "conv-1",
      internetMessageId: "<cobranca@snow.test>",
      corpoHtml: "<p>cobrança</p>",
    });
  const responderComOrdem = vi.fn((...args: unknown[]) => {
    ordem.push("graph");
    return responderHotelMock(...args);
  });
  vi.doMock("@/lib/graph/reply", () => ({ responderHotel: responderComOrdem }));

  const registrarEnvioMock = vi.fn().mockResolvedValue({ id: "send-cobranca" });
  vi.doMock("@/features/email-sends/queries", () => ({ registrarEnvio: registrarEnvioMock }));

  const notificarMock = vi.fn().mockResolvedValue(undefined);
  vi.doMock("@/features/notifications/notify", () => ({ notificar: notificarMock }));

  return { responderHotelMock: responderComOrdem, registrarEnvioMock, notificarMock, brokerMock, contatoMock, listarMock, ordem };
}

describe("processarLoteDeCobranca", () => {
  it("envia cobrança e incrementa o contador quando ainda não atingiu o limite (reserva sem envio ao broker)", async () => {
    const { responderHotelMock, registrarEnvioMock, notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 0 })],
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake, updates } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.cobrancasEnviadas).toBe(1);
    expect(resumo.slaEsgotado).toBe(0);
    expect(resumo.suspensasPorBroker).toBe(0);
    const assuntoEsperado = "RE: Confirmação de reserva - Hotel Teste - Checkin: 15/12/2026 - cobrança 1/3";
    expect(responderHotelMock).toHaveBeenCalledWith(expect.objectContaining({ novoAssunto: assuntoEsperado }));
    expect(registrarEnvioMock).toHaveBeenCalledWith(
      fake,
      expect.objectContaining({ status: "enviado", reservation_id: "res-1", assunto: assuntoEsperado })
    );
    expect(updates[0]).toMatchObject({ cobranca_tentativas: 1 });
    expect(notificarMock).not.toHaveBeenCalled();
  });

  it("usa o idioma do país do hotel na cobrança, não português fixo (caso real: hotel na China)", async () => {
    const { responderHotelMock, registrarEnvioMock } = await montarAmbiente({
      elegiveis: [
        reservaBase({
          tentativas: 0,
          paisHotel: "China",
          assuntoOriginal: "Reservation confirmation - Holiday Inn Zhengzhou - Checkin: 04/11/2026",
        }),
      ],
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    const assuntoEsperado = "RE: Reservation confirmation - Holiday Inn Zhengzhou - Checkin: 04/11/2026 - reminder 1/3";
    expect(responderHotelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        novoAssunto: assuntoEsperado,
        textoUsuario: expect.stringContaining("Hello, we have not yet received"),
      })
    );
    expect(registrarEnvioMock).toHaveBeenCalledWith(fake, expect.objectContaining({ assunto: assuntoEsperado }));
  });

  it("não envia, notifica sla_esgotado e grava sentinela quando já atingiu as 3 tentativas", async () => {
    const { responderHotelMock, notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 3 })],
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake, updates } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.slaEsgotado).toBe(1);
    expect(resumo.cobrancasEnviadas).toBe(0);
    expect(responderHotelMock).not.toHaveBeenCalled();
    expect(notificarMock).toHaveBeenCalledWith(fake, expect.objectContaining({ tipo: "sla_esgotado", reservationId: "res-1" }));
    // Sentinela (MAX + 1): impede notificar sla_esgotado de novo no próximo disparo do cron.
    expect(updates[0]).toMatchObject({ cobranca_tentativas: 4 });
  });

  it("registra erro e notifica quando o envio da cobrança falha, sem lançar", async () => {
    const { notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 1 })],
      responderHotelMock: vi.fn().mockResolvedValue({ sucesso: false, erro: "Graph HTTP 500" }),
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.cobrancasEnviadas).toBe(0);
    expect(resumo.erros).toHaveLength(0);
    expect(notificarMock).toHaveBeenCalledWith(fake, expect.objectContaining({ tipo: "erro_envio" }));
  });

  it("isola erro de uma reserva sem interromper o processamento das demais", async () => {
    const reserva1 = reservaBase({ reservationId: "res-1", emailSendId: "send-1", destinatario: "reservas@hotel-1.test" });
    const reserva2 = reservaBase({ reservationId: "res-2", emailSendId: "send-2", destinatario: "reservas@hotel-2.test" });

    await montarAmbiente({
      elegiveis: [reserva1, reserva2],
      responderHotelMock: vi.fn().mockImplementation((params: { destinatario: string }) => {
        if (params.destinatario === reserva1.destinatario) return Promise.reject(new Error("falha inesperada"));
        return Promise.resolve({
          sucesso: true,
          graphMessageId: "graph-novo",
          conversationId: "conv-1",
          internetMessageId: "<cobranca@snow.test>",
          corpoHtml: "<p>cobrança</p>",
        });
      }),
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.reservasVerificadas).toBe(2);
    expect(resumo.erros).toHaveLength(1);
    expect(resumo.erros[0].reservationId).toBe("res-1");
    expect(resumo.cobrancasEnviadas).toBe(1);
  });
});

describe("M14 RF01 — suspensão da cobrança após envio bem-sucedido ao broker", () => {
  it("reserva com envio bem-sucedido ao broker não recebe cobrança nem altera contadores", async () => {
    const { responderHotelMock, registrarEnvioMock, notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 1 })],
      brokerEnviadoNaChamada: () => true,
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake, updates } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.cobrancasEnviadas).toBe(0);
    expect(resumo.suspensasPorBroker).toBe(1);
    expect(responderHotelMock).not.toHaveBeenCalled();
    expect(registrarEnvioMock).not.toHaveBeenCalled();
    expect(notificarMock).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("reserva com cobranças anteriores (2/3) e envio ao broker não recebe a cobrança 3/3", async () => {
    const { responderHotelMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 2 })],
      brokerEnviadoNaChamada: () => true,
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(responderHotelMock).not.toHaveBeenCalled();
  });

  it("com 3 cobranças já feitas e envio ao broker, não dispara sla_esgotado nem grava o sentinela", async () => {
    const { notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 3 })],
      brokerEnviadoNaChamada: () => true,
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake, updates } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.slaEsgotado).toBe(0);
    expect(notificarMock).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("broker registrado entre a seleção e o envio: a última verificação, antes do Graph, impede a cobrança", async () => {
    const { responderHotelMock, registrarEnvioMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 0 })],
      // 1ª verificação (início) ainda sem broker; 2ª (imediatamente antes do Graph) já com broker.
      brokerEnviadoNaChamada: (_id, n) => n >= 2,
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.suspensasPorBroker).toBe(1);
    expect(responderHotelMock).not.toHaveBeenCalled();
    expect(registrarEnvioMock).not.toHaveBeenCalled();
  });

  it("a última verificação de broker ocorre depois da checagem de contato e imediatamente antes da chamada ao Graph", async () => {
    const ordem: string[] = [];
    await montarAmbiente({ elegiveis: [reservaBase({ tentativas: 0 })], ordem });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({ ordem });

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(ordem).toEqual(["broker-check-1", "contato-check", "broker-check-2", "graph"]);
  });

  it("propaga a contagem de suspensas excluídas já na seleção", async () => {
    await montarAmbiente({ elegiveis: [], suspensasNaSelecao: 5 });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(resumo.suspensasPorBroker).toBe(5);
    expect(resumo.reservasVerificadas).toBe(0);
  });
});

describe("M14 RF02 — cobrança com destinatário obsoleto", () => {
  it("destinatário marcado como obsoleto antes do envio: pula sem Graph, sem incrementar, e notifica uma vez", async () => {
    const { responderHotelMock, registrarEnvioMock, notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 1 })],
      classificacaoDestinatario: "obsoleto",
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake, updates } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.puladasPorContatoObsoleto).toBe(1);
    expect(resumo.cobrancasEnviadas).toBe(0);
    expect(responderHotelMock).not.toHaveBeenCalled();
    expect(registrarEnvioMock).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
    expect(notificarMock).toHaveBeenCalledTimes(1);
    expect(notificarMock).toHaveBeenCalledWith(
      fake,
      expect.objectContaining({ tipo: "erro_envio", mensagem: expect.stringContaining("marcado como obsoleto") })
    );
  });

  it("não notifica de novo se já existe notificação de contato obsoleto para a reserva e o destinatário", async () => {
    const { notificarMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 1 })],
      classificacaoDestinatario: "obsoleto",
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({
      notificacoesExistentes: [
        { reservation_id: "res-1", mensagem: "Reserva 9QGJZN: ... o e-mail do hotel reservas@hotel.test está marcado como obsoleto." },
      ],
    });

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(notificarMock).not.toHaveBeenCalled();
  });

  it("bloqueadas já na seleção não consomem o lote: são só notificadas (uma vez), sem Graph", async () => {
    const bloqueada = reservaBase({ reservationId: "res-obs", destinatario: "antigo@hotel.test" });
    const elegivel = reservaBase({ reservationId: "res-ok" });
    const { responderHotelMock, notificarMock } = await montarAmbiente({ elegiveis: [elegivel], bloqueadas: [bloqueada] });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({
      notificacoesExistentes: [],
    });

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 1 });

    expect(resumo.reservasVerificadas).toBe(1);
    expect(resumo.cobrancasEnviadas).toBe(1);
    expect(resumo.puladasPorContatoObsoleto).toBe(1);
    expect(resumo.notificacoesContatoObsoleto).toBe(1);
    expect(responderHotelMock).toHaveBeenCalledTimes(1);
    expect(responderHotelMock).toHaveBeenCalledWith(expect.objectContaining({ destinatario: elegivel.destinatario }));
    expect(notificarMock).toHaveBeenCalledWith(fake, expect.objectContaining({ reservationId: "res-obs", tipo: "erro_envio" }));
  });

  it("nunca troca o destinatário da cobrança (contato elegível segue o destinatário do último envio)", async () => {
    const { responderHotelMock } = await montarAmbiente({
      elegiveis: [reservaBase({ destinatario: "reservas@hotel.test" })],
      classificacaoDestinatario: "elegivel",
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(responderHotelMock).toHaveBeenCalledWith(expect.objectContaining({ destinatario: "reservas@hotel.test" }));
  });

  it("bloqueadas além do teto: as já notificadas não ocupam vaga, então as seguintes também recebem o aviso", async () => {
    const bloqueadas = Array.from({ length: 3 }, (_, i) =>
      reservaBase({ reservationId: `res-${i}`, destinatario: `antigo${i}@hotel.test` })
    );
    const { notificarMock } = await montarAmbiente({ elegiveis: [], bloqueadas });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({
      notificacoesExistentes: [
        { reservation_id: "res-0", mensagem: "Reserva X: ... o e-mail do hotel antigo0@hotel.test está marcado como obsoleto." },
        { reservation_id: "res-1", mensagem: "Reserva X: ... o e-mail do hotel antigo1@hotel.test está marcado como obsoleto." },
      ],
    });

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 1 });

    expect(notificarMock).toHaveBeenCalledTimes(1);
    expect(notificarMock).toHaveBeenCalledWith(fake, expect.objectContaining({ reservationId: "res-2" }));
    expect(resumo.notificacoesContatoObsoleto).toBe(1);
  });

  it("dedup da notificação compara o endereço exato (a@ não casa com aa@)", async () => {
    const { notificarMock } = await montarAmbiente({
      elegiveis: [],
      bloqueadas: [reservaBase({ destinatario: "a@hotel.test" })],
    });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({
      notificacoesExistentes: [{ reservation_id: "res-1", mensagem: "Reserva X: o e-mail do hotel aa@hotel.test está marcado como obsoleto." }],
    });

    await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(notificarMock).toHaveBeenCalledTimes(1);
  });

  it("obsoleto detectado no meio do lote conta como notificação enviada no resumo", async () => {
    await montarAmbiente({ elegiveis: [reservaBase({ tentativas: 1 })], classificacaoDestinatario: "obsoleto" });

    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake();

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });
    expect(resumo.notificacoesContatoObsoleto).toBe(1);
  });

  it("Codex A6: resposta chegou entre a seleção e o envio (corrida com a leitura) — pula a cobrança, sem Graph", async () => {
    const { responderHotelMock, registrarEnvioMock } = await montarAmbiente({
      elegiveis: [reservaBase({ tentativas: 0 })],
    });
    const { processarLoteDeCobranca } = await import("./collection");
    const { fake } = montarSupabaseFake({ statusAuditPorReserva: { "res-1": "CONFIRMADA" } });

    const resumo = await processarLoteDeCobranca(fake, { limiteReservas: 10 });

    expect(resumo.cobrancasEnviadas).toBe(0);
    expect(resumo.puladasPorRespostaRecente).toBe(1);
    expect(responderHotelMock).not.toHaveBeenCalled();
    expect(registrarEnvioMock).not.toHaveBeenCalled();
  });
});

describe("textoCobranca (M15: cita o período da reserva)", () => {
  it("inclui o período quando conhecido, no idioma do hotel", async () => {
    vi.resetModules();
    const { textoCobranca } = await import("./collection");
    const periodo = { dataCheckin: "2027-01-10", dataCheckout: "2027-01-12" };
    expect(textoCobranca(1, "LOCT01", "pt", periodo)).toContain("reserva LOCT01 (de 10/01/2027 a 12/01/2027)");
    expect(textoCobranca(1, "LOCT01", "es", periodo)).toContain("reserva LOCT01 (del 10/01/2027 al 12/01/2027)");
    expect(textoCobranca(1, "LOCT01", "en", periodo)).toContain("reservation LOCT01 (from 10/01/2027 to 12/01/2027)");
  });

  it("sem período, mantém o texto anterior", async () => {
    vi.resetModules();
    const { textoCobranca } = await import("./collection");
    expect(textoCobranca(2, "LOCT01", "pt")).toBe(
      "Olá, ainda não recebemos sua resposta de reconfirmação da reserva LOCT01. Esta é a cobrança nº 2 — pedimos a confirmação o quanto antes para seguirmos com o atendimento."
    );
  });
});
