import { describe, expect, it, vi } from "vitest";
import { montarSupabaseQueryFake, type Linha } from "@/lib/test/supabase-query-fake";
import type { ReservaParaEnvio } from "./send";

// Chokepoint de envio (M14 RF02): todo envio novo ao hotel passa por
// `executarEnvioEregistrar`. Graph, registro, notificação e service role
// mockados — nenhum e-mail real, nenhum banco real (PRD §7).

function reservaParaEnvio(overrides: Partial<ReservaParaEnvio> = {}): ReservaParaEnvio {
  return {
    id: "res-1",
    localizador: "9QGJZN",
    localizadorExterno: null,
    dataCheckin: "2026-12-10",
    dataCheckout: "2026-12-15",
    tipoHabitacao: "Standard",
    regimeAlimentar: "Café da manhã",
    fornecedor: "Fornecedor Fictício",
    hospedes: [{ nome: "Hóspede Fictício" }],
    hotelNome: "Hotel Fictício",
    hotelPais: "Brasil",
    hotelId: "hotel-1",
    destinatario: "reservas@hotel.test",
    ...overrides,
  };
}

async function montarAmbiente(hotelEmails: Linha[]) {
  vi.resetModules();
  const enviarEmailMock = vi.fn().mockResolvedValue({
    sucesso: true,
    graphMessageId: "graph-1",
    conversationId: "conv-1",
    internetMessageId: "<m@snow.test>",
    sentDateTime: "2026-12-01T10:00:00Z",
  });
  vi.doMock("@/lib/graph/send-mail", () => ({ enviarEmail: enviarEmailMock }));
  const registrarEnvioMock = vi.fn().mockResolvedValue({ id: "send-1" });
  vi.doMock("./queries", () => ({ registrarEnvio: registrarEnvioMock }));
  const notificarMock = vi.fn().mockResolvedValue(undefined);
  vi.doMock("@/features/notifications/notify", () => ({ notificar: notificarMock }));
  const auditInsertMock = vi.fn().mockResolvedValue({ error: null });
  vi.doMock("@/lib/supabase/service-role", () => ({
    createServiceRoleClient: () => ({ schema: () => ({ from: () => ({ insert: auditInsertMock }) }) }),
  }));

  const tabelas = { hotel_emails: hotelEmails };
  const { fake } = montarSupabaseQueryFake(tabelas);
  const modulo = await import("./send");
  return { ...modulo, fake, tabelas, enviarEmailMock, registrarEnvioMock, notificarMock, auditInsertMock };
}

describe("send.ts — chokepoint de contato obsoleto (M14 RF02)", () => {
  it("contato confirmado elegível: envia e registra", async () => {
    const amb = await montarAmbiente([{ hotel_id: "hotel-1", email: "reservas@hotel.test", confiabilidade: "confirmado" }]);

    const resultado = await amb.enviarReconfirmacaoInicial(amb.fake, reservaParaEnvio(), "user-1");

    expect(resultado.sucesso).toBe(true);
    expect(amb.enviarEmailMock).toHaveBeenCalledTimes(1);
    expect(amb.registrarEnvioMock).toHaveBeenCalledTimes(1);
  });

  it("contato obsoleto: recusa antes do Graph, sem registrar email_sends e sem notificar erro_envio", async () => {
    const amb = await montarAmbiente([{ hotel_id: "hotel-1", email: "reservas@hotel.test", confiabilidade: "obsoleto" }]);

    const resultado = await amb.enviarReconfirmacaoInicial(amb.fake, reservaParaEnvio(), "user-1");

    expect(resultado).toMatchObject({ sucesso: false, motivo: "contato_obsoleto", emailSendId: null });
    expect(amb.enviarEmailMock).not.toHaveBeenCalled();
    expect(amb.registrarEnvioMock).not.toHaveBeenCalled();
    expect(amb.notificarMock).not.toHaveBeenCalled();
    expect(amb.auditInsertMock).not.toHaveBeenCalled();
  });

  it("alteração da classificação entre a seleção e o envio é respeitada (lida no momento do envio)", async () => {
    const amb = await montarAmbiente([{ hotel_id: "hotel-1", email: "reservas@hotel.test", confiabilidade: "confirmado" }]);
    // Selecionado como confirmado; marcado como obsoleto por outro consultor antes do envio.
    amb.tabelas.hotel_emails[0].confiabilidade = "obsoleto";

    const resultado = await amb.enviarReconfirmacaoInicial(amb.fake, reservaParaEnvio(), "user-1");

    expect(resultado.sucesso).toBe(false);
    expect(amb.enviarEmailMock).not.toHaveBeenCalled();
  });

  it("reenvio para destinatário obsoleto (digitado ou herdado do envio anterior) é recusado", async () => {
    const amb = await montarAmbiente([{ hotel_id: "hotel-1", email: "antigo@hotel.test", confiabilidade: "obsoleto" }]);

    const resultado = await amb.reenviarEmail(
      amb.fake,
      {
        reservationId: "res-1",
        localizador: "9QGJZN",
        hotelId: "hotel-1",
        destinatario: "Antigo@Hotel.test",
        assunto: "Confirmação",
        corpoHtml: "<p>x</p>",
        idioma: "pt",
      },
      "user-1"
    );

    expect(resultado).toMatchObject({ sucesso: false, motivo: "contato_obsoleto" });
    expect(amb.enviarEmailMock).not.toHaveBeenCalled();
  });

  it("e-mail digitado não cadastrado continua permitido (comportamento anterior ao M14)", async () => {
    const amb = await montarAmbiente([{ hotel_id: "hotel-1", email: "antigo@hotel.test", confiabilidade: "obsoleto" }]);

    const resultado = await amb.enviarReconfirmacaoInicial(amb.fake, reservaParaEnvio({ destinatario: "novo@hotel.test" }), "user-1");

    expect(resultado.sucesso).toBe(true);
    expect(amb.enviarEmailMock).toHaveBeenCalledTimes(1);
  });

  it("falha de banco ao verificar o contato: não envia e não lança (o lote não aborta)", async () => {
    const amb = await montarAmbiente([]);
    const fakeComErro = {
      schema: () => ({
        from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: null, error: new Error("timeout") }) }) }),
      }),
    } as never;

    const resultado = await amb.enviarReconfirmacaoInicial(fakeComErro, reservaParaEnvio(), "user-1");

    expect(resultado.sucesso).toBe(false);
    expect(amb.enviarEmailMock).not.toHaveBeenCalled();
    expect(amb.registrarEnvioMock).not.toHaveBeenCalled();
  });
});
