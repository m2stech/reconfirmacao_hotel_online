import { beforeAll, describe, expect, it } from "vitest";
import { candidatasNoIndice, descreverCandidatas, resolverCandidatas, type EnvioIndexado } from "./correlation";
import type { MensagemGraph } from "@/lib/graph/correspondencia";

// Dados sintéticos (domínio .invalid) — nenhum endereço real.
beforeAll(() => {
  process.env.MS_GRAPH_AUTHORIZED_EMAIL = "caixa@teste.invalid";
});

const ASSUNTO = "Reconfirmacao - Hotel Ficticio - Checkin: 10/01/2027";

function envio(id: string, parcial: Partial<EnvioIndexado> = {}): EnvioIndexado {
  return {
    reservationId: `res-${id}`,
    emailSendId: `send-${id}`,
    destinatario: "reservas@hotel.invalid",
    conversationId: `conv-${id}`,
    internetMessageId: `<imid-${id}@teste.invalid>`,
    graphMessageId: `graph-${id}`,
    assunto: ASSUNTO,
    localizador: "LOCTESTE",
    dataEnvio: "2026-12-01T10:00:00Z",
    origem: "hotel",
    dataCheckin: "2027-01-10",
    dataCheckout: "2027-01-12",
    ...parcial,
  };
}

function mensagem(parcial: Partial<MensagemGraph> = {}): MensagemGraph {
  return {
    id: "msg-1",
    conversationId: null,
    internetMessageId: "<resposta-1@hotel.invalid>",
    subject: `RE: ${ASSUNTO}`,
    receivedDateTime: "2026-12-02T10:00:00Z",
    bodyContent: "Confirmado",
    bodyPreview: "Confirmado",
    remetente: "reservas@hotel.invalid",
    remetenteNome: null,
    cabecalhoAutoSubmitted: null,
    cabecalhoPrecedence: null,
    cabecalhoInReplyTo: null,
    cabecalhoReferences: null,
    ...parcial,
  };
}

describe("correlação de respostas entre reservas", () => {
  it("vínculo forte com uma reserva vence a correspondência só por assunto com outra", () => {
    const indice = [envio("a"), envio("b")];
    const resolucao = resolverCandidatas(candidatasNoIndice(mensagem({ conversationId: "conv-b" }), indice));
    expect(resolucao).toMatchObject({ tipo: "associada", reservationId: "res-b" });
  });

  it("cabeçalho In-Reply-To também é vínculo forte", () => {
    const indice = [envio("a"), envio("b")];
    const resolucao = resolverCandidatas(candidatasNoIndice(mensagem({ cabecalhoInReplyTo: "<imid-a@teste.invalid>" }), indice));
    expect(resolucao).toMatchObject({ tipo: "associada", reservationId: "res-a" });
  });

  it("só assunto e mais de uma reserva → ambígua", () => {
    const resolucao = resolverCandidatas(candidatasNoIndice(mensagem(), [envio("a"), envio("b")]));
    expect(resolucao.tipo).toBe("ambigua");
    if (resolucao.tipo === "ambigua") {
      // Uma linha por reserva candidata (mesmo localizador e período, reservas distintas).
      expect(descreverCandidatas(resolucao.candidatas)).toEqual([
        "LOCTESTE (10/01/2027–12/01/2027)",
        "LOCTESTE (10/01/2027–12/01/2027)",
      ]);
    }
  });

  it("o remetente não desempata entre reservas", () => {
    const indice = [envio("a", { destinatario: "reservas@hotel.invalid" }), envio("b", { destinatario: "outro@hotel.invalid" })];
    expect(resolverCandidatas(candidatasNoIndice(mensagem({ remetente: "reservas@hotel.invalid" }), indice)).tipo).toBe("ambigua");
  });

  it("vínculo forte com mais de uma reserva → ambígua", () => {
    const indice = [envio("a"), envio("b", { conversationId: "conv-a" })];
    expect(resolverCandidatas(candidatasNoIndice(mensagem({ conversationId: "conv-a" }), indice)).tipo).toBe("ambigua");
  });

  it("só assunto com uma única reserva → associada (conversa anterior ao M15 continua funcionando)", () => {
    const resolucao = resolverCandidatas(candidatasNoIndice(mensagem(), [envio("a")]));
    expect(resolucao).toMatchObject({ tipo: "associada", reservationId: "res-a" });
  });

  it("assunto com prefixo #ticket casa pelo assunto original", () => {
    const candidatas = candidatasNoIndice(mensagem({ subject: `#123456 RE: ${ASSUNTO}` }), [envio("a")]);
    expect(candidatas).toHaveLength(1);
    expect(candidatas[0].criterio).toBe("assunto");
  });

  it("hotel e broker da mesma reserva continuam sendo uma só reserva", () => {
    const indice = [envio("a"), envio("a", { origem: "broker", emailSendId: null, brokerSendId: "bk-1", conversationId: "conv-bk" })];
    const resolucao = resolverCandidatas(candidatasNoIndice(mensagem(), indice));
    expect(resolucao).toMatchObject({ tipo: "associada", reservationId: "res-a" });
    if (resolucao.tipo === "associada") expect(resolucao.correspondencias).toHaveLength(2);
  });

  it("ignora a própria mensagem enviada, mensagem anterior ao envio e mensagens da nossa caixa", () => {
    expect(candidatasNoIndice(mensagem({ id: "graph-a" }), [envio("a")])).toHaveLength(0);
    expect(candidatasNoIndice(mensagem({ receivedDateTime: "2026-11-01T00:00:00Z" }), [envio("a")])).toHaveLength(0);
    expect(candidatasNoIndice(mensagem({ remetente: "caixa@teste.invalid" }), [envio("a")])).toHaveLength(0);
  });

  it("envios já avaliados podem ser ignorados", () => {
    expect(candidatasNoIndice(mensagem(), [envio("a")], new Set(["email:send-a"]))).toHaveLength(0);
  });

  it("nenhuma candidata → nenhuma", () => {
    expect(resolverCandidatas([])).toEqual({ tipo: "nenhuma" });
  });
});

describe("correspondência por localizador como token (M15)", () => {
  it("localizador contido em outro identificador não casa", () => {
    const curto = envio("c", { localizador: "1234", assunto: "Outro assunto qualquer" });
    expect(candidatasNoIndice(mensagem({ subject: "RE: Reserva A12345" }), [curto])).toHaveLength(0);
  });
  it("localizador como token próprio casa", () => {
    const curto = envio("c", { localizador: "1234", assunto: "Outro assunto qualquer" });
    expect(candidatasNoIndice(mensagem({ subject: "RE: Reserva 1234 - confirmada" }), [curto])).toHaveLength(1);
    expect(candidatasNoIndice(mensagem({ subject: "RE:#1234" }), [curto])).toHaveLength(1);
  });
});
