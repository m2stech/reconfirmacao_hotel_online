import { describe, expect, it } from "vitest";
import { determinarOrigem, type ContatosParaOrigem, type CorrespondenciaDeMensagem } from "./origin";

const contatos: ContatosParaOrigem = {
  emailsHotel: ["reservas@hotel.test", "antigo@hotel.test"],
  emailsBroker: ["americas@broker.test"],
};

const hotel = (criterio: CorrespondenciaDeMensagem["criterio"]): CorrespondenciaDeMensagem => ({
  origem: "hotel",
  criterio,
  brokerSendId: null,
});
const broker = (criterio: CorrespondenciaDeMensagem["criterio"]): CorrespondenciaDeMensagem => ({
  origem: "broker",
  criterio,
  brokerSendId: "broker-send-1",
});

describe("determinarOrigem (M14 RF03)", () => {
  it("resposta do hotel por conversationId → hotel", () => {
    expect(determinarOrigem([hotel("conversa")], "reservas@hotel.test", contatos)).toEqual({ origem: "hotel", brokerSendId: null });
  });

  it("resposta do broker por In-Reply-To → broker, com o broker_send correlacionado", () => {
    expect(determinarOrigem([broker("cabecalho")], "americas@broker.test", contatos)).toEqual({
      origem: "broker",
      brokerSendId: "broker-send-1",
    });
  });

  it("hotel respondendo de endereço pessoal na mesma conversa → hotel (vínculo prevalece sobre remetente)", () => {
    expect(determinarOrigem([hotel("conversa"), broker("assunto")], "atendente.pessoal@hilton.test", contatos).origem).toBe("hotel");
  });

  it("vínculo forte com hotel e broker ao mesmo tempo → indeterminada", () => {
    expect(determinarOrigem([hotel("conversa"), broker("cabecalho")], "reservas@hotel.test", contatos).origem).toBe("indeterminada");
  });

  it("só assunto, uma única conversa candidata (reserva sem envio ao broker) → hotel", () => {
    expect(determinarOrigem([hotel("assunto")], "desconhecido@helpdesk.test", contatos).origem).toBe("hotel");
  });

  it("caso Hotelbeds: conversationId novo a cada troca, assunto casa nas duas conversas, remetente de helpdesk → indeterminada", () => {
    expect(determinarOrigem([hotel("assunto"), broker("assunto")], "no-reply@case.sfdc.test", contatos)).toEqual({
      origem: "indeterminada",
      brokerSendId: null,
    });
  });

  it("só assunto nas duas conversas: desempate por remetente exato do hotel → hotel", () => {
    expect(determinarOrigem([hotel("assunto"), broker("assunto")], "RESERVAS@hotel.test", contatos).origem).toBe("hotel");
  });

  it("só assunto nas duas conversas: desempate por remetente exato do broker → broker", () => {
    expect(determinarOrigem([hotel("assunto"), broker("assunto")], "americas@broker.test", contatos)).toEqual({
      origem: "broker",
      brokerSendId: "broker-send-1",
    });
  });

  it("remetente associado simultaneamente ao hotel e ao broker → indeterminada", () => {
    const ambos: ContatosParaOrigem = { emailsHotel: ["reservas@compartilhado.test"], emailsBroker: ["reservas@compartilhado.test"] };
    expect(determinarOrigem([hotel("assunto"), broker("assunto")], "reservas@compartilhado.test", ambos).origem).toBe("indeterminada");
  });

  it("não usa domínio para desempatar (mesmo domínio do broker, endereço diferente) → indeterminada", () => {
    expect(determinarOrigem([hotel("assunto"), broker("assunto")], "outra.pessoa@broker.test", contatos).origem).toBe("indeterminada");
  });

  it("sem correspondência → indeterminada", () => {
    expect(determinarOrigem([], "reservas@hotel.test", contatos).origem).toBe("indeterminada");
  });
});
