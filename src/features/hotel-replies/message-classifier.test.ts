import { describe, expect, it } from "vitest";
import { classificarMensagem, type MensagemParaClassificar } from "./message-classifier";

function msg(over: Partial<MensagemParaClassificar> & { cab?: Partial<MensagemParaClassificar["cabecalhos"]> }): MensagemParaClassificar {
  return {
    assunto: over.assunto ?? "RE: Reconfirmação de reserva LOC123",
    remetente: over.remetente ?? "reservas@hotel-ficticio.invalid",
    cabecalhos: { autoSubmitted: null, precedence: null, ...over.cab },
    textoNovo: over.textoNovo ?? "",
  };
}

describe("classificarMensagem (M15.1 §5.4)", () => {
  it("aviso de chamado (Hotelbeds sintético) com Auto-Submitted → aviso_automatico", () => {
    const c = classificarMensagem(
      msg({
        assunto: "#12345678 RE: Reconfirmação de reserva LOC123",
        remetente: "atendimento@broker-ficticio.example",
        cab: { autoSubmitted: "auto-generated", precedence: "bulk" },
        textoNovo: "Dear customer, please be advised we have created a query 12345678 and our team will get back to you shortly.",
      })
    );
    expect(c.classe).toBe("aviso_automatico");
  });

  it("aviso de recebimento de remetente noreply sem cabeçalho automático → aviso_automatico", () => {
    const c = classificarMensagem(
      msg({ remetente: "noreply-ficticio@broker-ficticio.example", textoNovo: "Thank you for contacting us. We have received your message." })
    );
    expect(c.classe).toBe("aviso_automatico");
  });

  it("confirmação enviada por sistema automático do fornecedor → relevante (gerada automaticamente)", () => {
    const c = classificarMensagem(
      msg({
        remetente: "noreply@broker-ficticio.example",
        cab: { autoSubmitted: "auto-generated" },
        textoNovo: "Thank you for contacting us. The booking is confirmed. Hotel confirmation number: 778899.",
      })
    );
    expect(c).toMatchObject({ classe: "relevante", geradaAutomaticamente: true });
  });

  it("sinal automático sem padrão de aviso → relevante (na dúvida, interpreta)", () => {
    const c = classificarMensagem(msg({ cab: { precedence: "bulk" }, textoNovo: "Segue em anexo o voucher." }));
    expect(c).toMatchObject({ classe: "relevante", geradaAutomaticamente: true });
  });

  it("substantivo 'reconfirmação' no aviso não é informação operacional", () => {
    const c = classificarMensagem(
      msg({ cab: { autoSubmitted: "auto-replied" }, textoNovo: "Recebemos sua mensagem sobre a solicitação de reconfirmação e retornaremos em breve." })
    );
    expect(c.classe).toBe("aviso_automatico");
  });

  it("'reconfirmamos' é verbo de confirmação → relevante", () => {
    const c = classificarMensagem(
      msg({ cab: { autoSubmitted: "auto-replied" }, textoNovo: "Recebemos sua mensagem. Reconfirmamos a reserva para as datas solicitadas." })
    );
    expect(c.classe).toBe("relevante");
  });

  it("devolução com original citado contendo 'confirmação' → falha_entrega (verificada primeiro)", () => {
    const c = classificarMensagem(
      msg({
        assunto: "Undeliverable: Reconfirmação de reserva LOC123",
        remetente: "postmaster@outlook-ficticio.example",
        textoNovo: "Delivery has failed to these recipients. Reserva confirmada: SIM. Número de confirmação: 123.",
      })
    );
    expect(c.classe).toBe("falha_entrega");
  });

  it("devolução por cabeçalho (multipart/report delivery-status) ou NDR do Exchange", () => {
    expect(
      classificarMensagem(msg({ cab: { contentType: 'multipart/report; report-type=delivery-status; boundary="x"' } })).classe
    ).toBe("falha_entrega");
    expect(classificarMensagem(msg({ cab: { exchangeNdr: "1" } })).classe).toBe("falha_entrega");
    expect(classificarMensagem(msg({ remetente: "MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@ficticio.example" })).classe).toBe(
      "falha_entrega"
    );
  });

  it("out-of-office em espanhol → aviso_automatico", () => {
    const c = classificarMensagem(msg({ assunto: "Respuesta automática: fuera de la oficina", textoNovo: "Estaré fuera de la oficina hasta el lunes." }));
    expect(c.classe).toBe("aviso_automatico");
  });

  it("mensagem humana comum → relevante sem flag automática", () => {
    expect(classificarMensagem(msg({ textoNovo: "Bom dia, a reserva está confirmada." }))).toMatchObject({
      classe: "relevante",
      geradaAutomaticamente: false,
    });
  });

  it("resposta estruturada (regex) num aviso automático conta como operacional", () => {
    const c = classificarMensagem(
      msg({ cab: { autoSubmitted: "auto-generated" }, textoNovo: "Recebemos sua mensagem.\nReserva confirmada: SIM\nPagamento: Pago" })
    );
    expect(c.classe).toBe("relevante");
  });
});
