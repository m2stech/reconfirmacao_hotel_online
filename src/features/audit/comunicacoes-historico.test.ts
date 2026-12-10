import { describe, expect, it } from "vitest";
import {
  montarHistoricoComunicacoes,
  type EnvioBrokerHistorico,
  type EnvioEmailHistorico,
  type RespostaHotelHistorico,
} from "./comunicacoes-historico";

function envio(id: string, parcial: Partial<EnvioEmailHistorico> = {}): EnvioEmailHistorico {
  return {
    id,
    tipo: "reconfirmacao_inicial",
    status: "enviado",
    destinatario: "reservas@hotel.invalid",
    assunto: "Reconfirmação de reserva",
    corpo_html: "<p>Prezados, confirmamos a reserva.</p>",
    created_at: "2026-12-01T10:00:00.000Z",
    hotel_replies: [],
    ...parcial,
  };
}

function resposta(id: string, parcial: Partial<RespostaHotelHistorico> = {}): RespostaHotelHistorico {
  return {
    id,
    recebido_em: "2026-12-02T10:00:00.000Z",
    corpo_texto: "Reserva confirmada, HCN 12345.",
    origem: "hotel",
    remetente_email: "reservas@hotel.invalid",
    remetente_nome: "Reservas Hotel",
    assunto: "RE: Reconfirmação de reserva",
    ...parcial,
  };
}

function envioBroker(id: string, parcial: Partial<EnvioBrokerHistorico> = {}): EnvioBrokerHistorico {
  return {
    id,
    status: "enviado",
    destinatario: "broker@fornecedor.invalid",
    assunto: "Reconfirmação de reserva",
    corpo_html: "<p>Cópia da reconfirmação.</p>",
    created_at: "2026-12-01T11:00:00.000Z",
    ...parcial,
  };
}

describe("montarHistoricoComunicacoes", () => {
  it("ordena todos os eventos cronologicamente, do mais antigo ao mais recente", () => {
    const e1 = envio("s1", { created_at: "2026-12-03T10:00:00.000Z" });
    const eventos = montarHistoricoComunicacoes(
      [e1, envio("s2", { created_at: "2026-12-01T10:00:00.000Z" })],
      [envioBroker("b1", { created_at: "2026-12-02T10:00:00.000Z" })]
    );
    expect(eventos.map((ev) => ev.dataHoraIso)).toEqual([
      "2026-12-01T10:00:00.000Z",
      "2026-12-02T10:00:00.000Z",
      "2026-12-03T10:00:00.000Z",
    ]);
    expect(eventos.map((ev) => ev.sequencial)).toEqual([1, 2, 3]);
  });

  it("usa created_at como fallback cronológico quando a resposta não tem recebido_em (registro legado)", () => {
    const eventos = montarHistoricoComunicacoes(
      [envio("s1", { hotel_replies: [resposta("r1", { recebido_em: undefined as unknown as string, created_at: "2026-12-05T00:00:00.000Z" })] })],
      []
    );
    const respostaEvento = eventos.find((ev) => ev.tipo === "resposta_hotel");
    expect(respostaEvento?.dataHoraIso).toBe("2026-12-05T00:00:00.000Z");
  });

  it("classifica falha_entrega e aviso_automatico sem afetar o rótulo de resposta normal", () => {
    const eventos = montarHistoricoComunicacoes(
      [
        envio("s1", {
          hotel_replies: [
            resposta("r1", { metodo_interpretacao: "falha_entrega" }),
            resposta("r2", { metodo_interpretacao: "aviso_automatico" }),
            resposta("r3"),
          ],
        }),
      ],
      []
    );
    expect(eventos.find((ev) => ev.tipo === "falha_entrega")).toBeTruthy();
    expect(eventos.find((ev) => ev.tipo === "aviso_automatico")).toBeTruthy();
    expect(eventos.find((ev) => ev.tipo === "resposta_hotel")?.rotulo).toBe("Resposta do hotel");
  });

  it("identifica resposta de origem broker mesmo aninhada sob o envio ao hotel (M15.1)", () => {
    const eventos = montarHistoricoComunicacoes(
      [envio("s1", { hotel_replies: [resposta("r1", { origem: "broker", remetente_email: "contato@broker.invalid" })] })],
      [envioBroker("b1")]
    );
    const respostasBroker = eventos.filter((ev) => ev.tipo === "resposta_broker");
    expect(respostasBroker).toHaveLength(1);
    expect(respostasBroker[0]?.remetente).toContain("contato@broker.invalid");
  });

  it("nunca duplica a mesma resposta mesmo que apareça repetida na entrada", () => {
    const respostaUnica = resposta("r1");
    const eventos = montarHistoricoComunicacoes(
      [envio("s1", { hotel_replies: [respostaUnica, respostaUnica] })],
      []
    );
    expect(eventos.filter((ev) => ev.direcao === "recebida")).toHaveLength(1);
  });

  it("marca envio com status de erro como tentativa malsucedida, nunca como entregue", () => {
    const eventos = montarHistoricoComunicacoes(
      [envio("s1", { status: "erro", erro_detalhe: "Caixa cheia" })],
      []
    );
    expect(eventos[0].entregue).toBe(false);
    expect(eventos[0].detalheFalha).toBe("Caixa cheia");
  });

  it("marca resposta sem remetente_email/origem como registro anterior ao M14", () => {
    const eventos = montarHistoricoComunicacoes(
      [envio("s1", { hotel_replies: [resposta("r1", { remetente_email: null, remetente_nome: null, origem: null })] })],
      []
    );
    expect(eventos.find((ev) => ev.direcao === "recebida")?.origemRegistrada).toBe("nao_registrada");
  });

  it("não inclui nada alheio ao que foi passado (isolamento entre reservas é responsabilidade do chamador)", () => {
    const eventos = montarHistoricoComunicacoes([], []);
    expect(eventos).toEqual([]);
  });

  it("aplica dedupe de citação exata entre uma cobrança e o envio original já exibido antes", () => {
    const corpoOriginal = "Prezados, solicitamos a reconfirmação desta reserva com urgência, aguardamos retorno.";
    const eventos = montarHistoricoComunicacoes(
      [
        envio("s1", { tipo: "reconfirmacao_inicial", corpo_html: `<p>${corpoOriginal}</p>`, created_at: "2026-12-01T10:00:00.000Z" }),
        envio("s2", {
          tipo: "cobranca",
          corpo_html: `<p>Reiteramos:</p><p>${corpoOriginal}</p>`,
          created_at: "2026-12-05T10:00:00.000Z",
        }),
      ],
      []
    );
    const cobranca = eventos.find((ev) => ev.tipo === "cobranca");
    expect(cobranca?.referenciaCitacaoSequencial).toBe(1);
    expect(cobranca?.conteudo).toBe("Reiteramos:");
  });
});
