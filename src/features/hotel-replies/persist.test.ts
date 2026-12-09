import { describe, expect, it, vi } from "vitest";
import type { ResultadoInterpretacao } from "./interpret";

function resultadoBase(): ResultadoInterpretacao {
  return {
    corpoTexto: "Reserva confirmada.",
    statusInterpretacao: "REVISAR",
    analise: {
      reserva_confirmada: "SIM",
      regime_alimentar_confirmado: "NAO_INFORMADO",
      confirmacoes_multiplas: [],
      numero_confirmacao_hotel: null,
      status_pagamento: null,
      divergencias: [],
      pendencia: null,
      resumo_resposta: "Hotel confirmou.",
      confianca: 0.9,
      _metodoInterpretacao: "REGEX",
      _consumo: { inputTokens: 0, outputTokens: 0, custoUsd: 0 },
    },
  } as unknown as ResultadoInterpretacao;
}

async function importarComMock() {
  vi.resetModules();
  const registrarRespostaMock = vi.fn().mockResolvedValue({ id: "reply-1" });
  vi.doMock("./queries", () => ({ registrarResposta: registrarRespostaMock }));
  const { persistirInterpretacao } = await import("./persist");
  return { persistirInterpretacao, registrarRespostaMock };
}

describe("persistirInterpretacao — metadados (M14 RF03)", () => {
  it("grava remetente, nome, assunto, origem e broker_send_id quando informados", async () => {
    const { persistirInterpretacao, registrarRespostaMock } = await importarComMock();

    await persistirInterpretacao(
      {} as never,
      "send-1",
      {
        internetMessageId: "<m@broker.test>",
        recebidoEm: "2026-12-01T10:00:00Z",
        remetenteEmail: "broker@broker.test",
        remetenteNome: "Broker Fictício",
        assunto: "RE: Confirmação",
        origem: "broker",
        brokerSendId: "broker-send-1",
      },
      resultadoBase()
    );

    expect(registrarRespostaMock.mock.calls[0][1]).toMatchObject({
      email_send_id: "send-1",
      internet_message_id: "<m@broker.test>",
      recebido_em: "2026-12-01T10:00:00Z",
      remetente_email: "broker@broker.test",
      remetente_nome: "Broker Fictício",
      assunto: "RE: Confirmação",
      origem: "broker",
      broker_send_id: "broker-send-1",
    });
  });

  it("compatibilidade: chamada sem metadados (scripts de reprocessamento anteriores ao M14) grava NULL, nunca valor inventado", async () => {
    const { persistirInterpretacao, registrarRespostaMock } = await importarComMock();

    await persistirInterpretacao({} as never, "send-1", { internetMessageId: "<m@hotel.test>", recebidoEm: "2026-12-01T10:00:00Z" }, resultadoBase());

    expect(registrarRespostaMock.mock.calls[0][1]).toMatchObject({
      remetente_email: null,
      remetente_nome: null,
      assunto: null,
      origem: null,
      broker_send_id: null,
    });
  });

  it("broker_send_id só é gravado quando a origem é broker", async () => {
    const { persistirInterpretacao, registrarRespostaMock } = await importarComMock();

    await persistirInterpretacao(
      {} as never,
      "send-1",
      { internetMessageId: "<m@x.test>", recebidoEm: "2026-12-01T10:00:00Z", origem: "indeterminada", brokerSendId: "broker-send-1" },
      resultadoBase()
    );

    expect(registrarRespostaMock.mock.calls[0][1]).toMatchObject({ origem: "indeterminada", broker_send_id: null });
  });
});
