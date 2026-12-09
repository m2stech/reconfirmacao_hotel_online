import { describe, expect, it } from "vitest";
import { montarSupabaseQueryFake, type Tabelas } from "@/lib/test/supabase-query-fake";
import { listarReservasAguardandoResposta } from "./pending";

function tabelasBase(brokerSends: Tabelas[string]): Tabelas {
  return {
    audit_status: [{ reservation_id: "res-1", last_email_send_id: "send-1", status: "AGUARDANDO_RESPOSTA" }],
    email_sends: [
      {
        id: "send-1",
        reservation_id: "res-1",
        destinatario: "reservas@hotel.test",
        assunto: "Confirmação de reserva",
        graph_conversation_id: "conv-hotel",
        internet_message_id: "<envio-hotel@snow.test>",
        graph_message_id: "graph-hotel",
        created_at: "2026-10-01T10:00:00Z",
        created_by: "user-1",
      },
    ],
    reservations: [
      {
        id: "res-1",
        localizador: "9QGJZN",
        data_checkin: "2026-12-10",
        data_checkout: "2026-12-15",
        regime_alimentar: "Café da manhã",
        fornecedor: "Broker Fictício",
        hospedes: [{ nome: "Hóspede Fictício" }],
        hotel_id: "hotel-1",
      },
    ],
    hotels: [{ id: "hotel-1", nome: "Hotel Fictício" }],
    hotel_emails: [
      { hotel_id: "hotel-1", email: "reservas@hotel.test" },
      { hotel_id: "hotel-1", email: "antigo@hotel.test" },
    ],
    broker_sends: brokerSends,
  };
}

describe("listarReservasAguardandoResposta (M14)", () => {
  it("considera só o último envio BEM-SUCEDIDO ao broker como conversa candidata (envio com erro nunca chegou ao Graph)", async () => {
    const { fake } = montarSupabaseQueryFake(
      tabelasBase([
        {
          id: "broker-ok",
          reservation_id: "res-1",
          status: "enviado",
          destinatario: "americas@broker.test",
          assunto: "Confirmação de reserva",
          graph_conversation_id: "conv-broker",
          internet_message_id: "<envio-broker@snow.test>",
          graph_message_id: "graph-broker",
          created_at: "2026-10-03T10:00:00Z",
          brokers: { email: "cadastro@broker.test" },
        },
        {
          id: "broker-erro",
          reservation_id: "res-1",
          status: "erro",
          destinatario: "errado@broker.test",
          assunto: "Confirmação de reserva",
          graph_conversation_id: null,
          internet_message_id: null,
          graph_message_id: null,
          created_at: "2026-10-04T10:00:00Z",
          brokers: { email: "cadastro@broker.test" },
        },
      ])
    );

    const [pendente] = await listarReservasAguardandoResposta(fake, 25);

    expect(pendente.envios.map((e) => [e.origem, e.conversationId])).toEqual([
      ["hotel", "conv-hotel"],
      ["broker", "conv-broker"],
    ]);
    expect(pendente.envios[1].brokerSendId).toBe("broker-ok");
    expect(pendente.contatosParaOrigem).toEqual({
      emailsHotel: ["reservas@hotel.test", "antigo@hotel.test"],
      emailsBroker: ["americas@broker.test", "cadastro@broker.test"],
    });
  });

  it("reserva sem envio ao broker: só a conversa do hotel, sem contatos de broker", async () => {
    const { fake } = montarSupabaseQueryFake(tabelasBase([]));

    const [pendente] = await listarReservasAguardandoResposta(fake, 25);

    expect(pendente.envios).toHaveLength(1);
    expect(pendente.envios[0].origem).toBe("hotel");
    expect(pendente.contatosParaOrigem.emailsBroker).toEqual([]);
  });
});

describe("listarReservasAguardandoResposta — M15 confirmação parcial", () => {
  function tabelasParcial(statusManual: string | null, confirmacaoParcial = true): Tabelas {
    const base = tabelasBase([]);
    const estadoParcial = [
      { acomodacao: 1, quantidade: 2, reserva_confirmada: "SIM", regime_alimentar_confirmado: "INDEFINIDO", quartos_confirmados: 1, numeros_confirmacao: ["HCN-1"], situacao: "PARCIAL" },
    ];
    return {
      ...base,
      audit_status: [{ reservation_id: "res-1", last_email_send_id: "send-2", status: "REVISAR", confirmacao_parcial: confirmacaoParcial }],
      email_sends: [
        ...base.email_sends,
        { ...base.email_sends[0], id: "send-2", created_at: "2026-10-05T10:00:00Z" },
      ],
      reservations: [{ ...base.reservations[0], status_manual: statusManual }],
      reservation_rooms: [
        { reservation_id: "res-1", ordem: 1, localizador_externo: "EXT-1", categoria: "Standard", regime_alimentar: "BB", hospedes: [{ nome: "Hóspede Fictício" }], quantidade_habitacoes: 2, adultos: 2, criancas: 0, bebes: 0, legado: false },
      ],
      // Estado mais recente está numa resposta vinculada ao PRIMEIRO envio
      // (ex. resposta do broker gravada contra o envio do hotel): deve ser
      // usado mesmo assim — o estado é da reserva, não do envio.
      hotel_replies: [
        { email_send_id: "send-1", recebido_em: "2026-10-04T10:00:00Z", created_at: "2026-10-04T10:00:00Z", confirmacoes_acomodacoes: estadoParcial },
        { email_send_id: "send-1", recebido_em: "2026-10-02T10:00:00Z", created_at: "2026-10-02T10:00:00Z", confirmacoes_acomodacoes: [] },
        { email_send_id: "send-2", recebido_em: "2026-10-06T10:00:00Z", created_at: "2026-10-06T10:00:00Z", confirmacoes_acomodacoes: null },
      ],
    };
  }

  it("REVISAR com confirmação parcial e sem status manual continua sendo lida, com o estado acumulado mais recente da reserva", async () => {
    const { fake } = montarSupabaseQueryFake(tabelasParcial(null));
    const [pendente] = await listarReservasAguardandoResposta(fake, 25);
    expect(pendente.reservationId).toBe("res-1");
    expect(pendente.estadoAcomodacoes?.[0]).toMatchObject({ quartos_confirmados: 1, situacao: "PARCIAL", numeros_confirmacao: ["HCN-1"] });
    expect(pendente.dadosParaIA.confirmacoesRegistradas).toContain("1 de 2 quarto(s) confirmado(s)");
  });

  it("REVISAR parcial com status manual não é lida", async () => {
    const { fake } = montarSupabaseQueryFake(tabelasParcial("CONFIRMADA"));
    expect(await listarReservasAguardandoResposta(fake, 25)).toEqual([]);
  });

  it("REVISAR sem confirmação parcial não é lida", async () => {
    const { fake } = montarSupabaseQueryFake(tabelasParcial(null, false));
    expect(await listarReservasAguardandoResposta(fake, 25)).toEqual([]);
  });
});
