// M15.1 — localizador externo, domínio, janela e envio vigente (sintético).
import { beforeAll, describe, expect, it } from "vitest";
import {
  contemToken,
  dominioCompativel,
  dominioDoEmail,
  extrairLocalizadoresExternos,
} from "@/lib/graph/correspondencia";
import {
  candidatasPorLocalizadorExterno,
  dentroDaJanela,
  envioVigente,
  resolverCandidatas,
  type Candidata,
  type ReservaComLocalizadorExterno,
} from "./correlation";
import { determinarOrigem } from "./origin";

beforeAll(() => {
  process.env.MS_GRAPH_AUTHORIZED_EMAIL = "caixa@empresa-ficticia.invalid";
});

describe("extrairLocalizadoresExternos", () => {
  it("separa por / ~ , ; espaço e preserva hífen", () => {
    expect(extrairLocalizadoresExternos("12345678/87654321", 8)).toEqual(["12345678", "87654321"]);
    expect(extrairLocalizadoresExternos("1AB2C3~44556677", 6)).toEqual(["1ab2c3", "44556677"]);
    expect(extrairLocalizadoresExternos("123-4567890", 8)).toEqual(["123-4567890"]);
    expect(extrairLocalizadoresExternos("ABC123456-7890; XYZ98765432", 8)).toEqual(["abc123456-7890", "xyz98765432"]);
  });

  it("ignora trechos curtos e vazios", () => {
    expect(extrairLocalizadoresExternos("123456/12345678", 8)).toEqual(["12345678"]);
    expect(extrairLocalizadoresExternos(null, 8)).toEqual([]);
    expect(extrairLocalizadoresExternos(" / ~ ", 8)).toEqual([]);
  });
});

describe("contemToken", () => {
  it("exige fronteira (sem letra/dígito colado)", () => {
    expect(contemToken("Booking 12345678 confirmed", "12345678")).toBe(true);
    expect(contemToken("Booking 123456789 confirmed", "12345678")).toBe(false);
    expect(contemToken("Booking A12345678", "12345678")).toBe(false);
    expect(contemToken("Itinerary #12345678.", "12345678")).toBe(true);
    expect(contemToken("ref 123-4567890", "123-4567890")).toBe(true);
    expect(contemToken("ref 123-45678901", "123-4567890")).toBe(false);
  });

  it("com hifenNoToken: um código curto não casa DENTRO de um código composto maior (Codex C2)", () => {
    // Sem a opção, o hífen conta como fronteira e "9999999" acha o sufixo
    // de "999-9999999" — falso positivo para um código de outra reserva.
    expect(contemToken("ref 999-9999999", "9999999")).toBe(true);
    expect(contemToken("ref 999-9999999", "9999999", { hifenNoToken: true })).toBe(false);
    // O código composto inteiro continua casando normalmente.
    expect(contemToken("ref 999-9999999", "999-9999999", { hifenNoToken: true })).toBe(true);
    // Fronteira fora do hífen continua exigida.
    expect(contemToken("ref A999-9999999", "999-9999999", { hifenNoToken: true })).toBe(false);
  });
});

describe("domínio", () => {
  it("compatível com igual ou subdomínio, nunca isca", () => {
    const autorizados = ["broker-ficticio.example"];
    expect(dominioCompativel("broker-ficticio.example", autorizados)).toBe(true);
    expect(dominioCompativel("mail.broker-ficticio.example", autorizados)).toBe(true);
    expect(dominioCompativel("broker-ficticio.example.evil.invalid", autorizados)).toBe(false);
    expect(dominioCompativel("fakebroker-ficticio.example", autorizados)).toBe(false);
    expect(dominioCompativel(null, autorizados)).toBe(false);
  });

  it("extrai domínio do e-mail", () => {
    expect(dominioDoEmail("A2A@Broker-Ficticio.Example")).toBe("broker-ficticio.example");
    expect(dominioDoEmail("sem-arroba")).toBeNull();
  });
});

const RESERVA_A: ReservaComLocalizadorExterno = {
  reservationId: "res-a",
  localizador: "LOCA01",
  dataCheckin: "2026-12-20",
  dataCheckout: "2026-12-25",
  codigosExternos: ["72345678"],
  enviosBroker: [
    { brokerSendId: "bs-a1", brokerId: "b1", dataEnvio: "2026-12-01T10:00:00Z", dominiosAutorizados: ["broker-ficticio.example"] },
    { brokerSendId: "bs-a2", brokerId: "b1", dataEnvio: "2026-12-05T10:00:00Z", dominiosAutorizados: ["broker-ficticio.example"] },
  ],
};

function mensagem(over: { subject?: string; recebido?: string; remetente?: string } = {}) {
  return {
    subject: over.subject ?? "Itinerary 72345678 - change request",
    receivedDateTime: over.recebido ?? "2026-12-06T10:00:00Z",
    remetente: over.remetente ?? "a2a@broker-ficticio.example",
  };
}

describe("candidatasPorLocalizadorExterno", () => {
  it("conversa nova do broker com código no assunto → forte, envio compatível = último anterior", () => {
    const r = candidatasPorLocalizadorExterno(mensagem(), "", [RESERVA_A]);
    expect(r.candidatas).toEqual([expect.objectContaining({ reservationId: "res-a", brokerSendId: "bs-a2", forte: true, origem: "broker" })]);
  });

  it("resposta a um encaminhamento ANTERIOR ao broker usa o envio anterior à mensagem", () => {
    const r = candidatasPorLocalizadorExterno(mensagem({ recebido: "2026-12-03T10:00:00Z" }), "", [RESERVA_A]);
    expect(r.candidatas[0].brokerSendId).toBe("bs-a1");
  });

  it("código só no texto novo do corpo → fraco; só no histórico citado (fora do texto novo) → nada", () => {
    const fraco = candidatasPorLocalizadorExterno(mensagem({ subject: "Your request" }), "About itinerary 72345678: confirmed.", [RESERVA_A]);
    expect(fraco.candidatas[0].forte).toBe(false);
    const nada = candidatasPorLocalizadorExterno(mensagem({ subject: "Your request" }), "Confirmed.", [RESERVA_A]);
    expect(nada.candidatas).toEqual([]);
  });

  it("código parcial/colado não casa", () => {
    expect(candidatasPorLocalizadorExterno(mensagem({ subject: "Itinerary 723456789" }), "", [RESERVA_A]).candidatas).toEqual([]);
  });

  it("mensagem anterior a todo envio ao broker não casa", () => {
    expect(candidatasPorLocalizadorExterno(mensagem({ recebido: "2026-11-30T10:00:00Z" }), "", [RESERVA_A]).candidatas).toEqual([]);
  });

  it("domínio não autorizado → indício dominio_nao_reconhecido (assunto ou corpo), sem candidata", () => {
    const r = candidatasPorLocalizadorExterno(mensagem({ remetente: "x@outro-ficticio.example" }), "", [RESERVA_A]);
    expect(r.candidatas).toEqual([]);
    expect(r.dominioNaoReconhecido).toEqual([expect.objectContaining({ reservationId: "res-a", ondeApareceu: "assunto" })]);
    const corpo = candidatasPorLocalizadorExterno(mensagem({ subject: "x", remetente: "x@outro-ficticio.example" }), "ref 72345678", [RESERVA_A]);
    expect(corpo.dominioNaoReconhecido[0].ondeApareceu).toBe("corpo");
  });

  it("subdomínio válido associa; domínio-isca não", () => {
    expect(candidatasPorLocalizadorExterno(mensagem({ remetente: "a@mail.broker-ficticio.example" }), "", [RESERVA_A]).candidatas).toHaveLength(1);
    expect(candidatasPorLocalizadorExterno(mensagem({ remetente: "a@broker-ficticio.example.evil.invalid" }), "", [RESERVA_A]).candidatas).toHaveLength(0);
  });

  it("código em duas reservas → ambígua", () => {
    const b = { ...RESERVA_A, reservationId: "res-b", localizador: "LOCB01" };
    const r = candidatasPorLocalizadorExterno(mensagem(), "", [RESERVA_A, b]);
    expect(resolverCandidatas(r.candidatas).tipo).toBe("ambigua");
  });
});

describe("resolverCandidatas com localizador externo (regras do M15 intactas)", () => {
  const base = { localizador: "L", emailSendId: null, brokerSendId: null, origem: "hotel" as const };
  const c = (reservationId: string, criterio: Candidata["criterio"], forte?: boolean): Candidata => ({ ...base, reservationId, criterio, forte });

  it("forte × forte em reservas diferentes → ambígua", () => {
    expect(resolverCandidatas([c("a", "conversa"), c("b", "localizador_externo", true)]).tipo).toBe("ambigua");
  });
  it("fraco (corpo) × forte de outra reserva → vence o forte", () => {
    const r = resolverCandidatas([c("a", "conversa"), c("b", "localizador_externo", false)]);
    expect(r).toMatchObject({ tipo: "associada", reservationId: "a" });
  });
  it("fraco × fraco em reservas diferentes → ambígua", () => {
    expect(resolverCandidatas([c("a", "assunto"), c("b", "localizador_externo", false)]).tipo).toBe("ambigua");
  });
  it("origem: localizador externo (fraco) só do broker → broker", () => {
    const r = resolverCandidatas([{ ...base, reservationId: "a", criterio: "localizador_externo", forte: false, origem: "broker", brokerSendId: "bs" }]);
    if (r.tipo !== "associada") throw new Error("esperava associada");
    expect(determinarOrigem(r.correspondencias, "x@y.example", { emailsHotel: [], emailsBroker: [] })).toEqual({ origem: "broker", brokerSendId: "bs" });
  });
});

describe("dentroDaJanela (RF05)", () => {
  const envios = ["2026-12-01T10:00:00Z"];
  it("até check-out + 7 dias, relativo ao recebimento", () => {
    expect(dentroDaJanela({ dataCheckout: "2026-12-10", datasEnviosSucesso: envios }, "2026-12-17T23:00:00Z")).toBe(true);
    expect(dentroDaJanela({ dataCheckout: "2026-12-10", datasEnviosSucesso: envios }, "2026-12-18T01:00:00Z")).toBe(false);
  });
  it("sem check-out: último envio anterior + 45 dias", () => {
    expect(dentroDaJanela({ dataCheckout: null, datasEnviosSucesso: envios }, "2027-01-14T00:00:00Z")).toBe(true);
    expect(dentroDaJanela({ dataCheckout: null, datasEnviosSucesso: envios }, "2027-01-16T00:00:00Z")).toBe(false);
  });
  it("sem envio bem-sucedido anterior → fora", () => {
    expect(dentroDaJanela({ dataCheckout: "2026-12-10", datasEnviosSucesso: envios }, "2026-11-30T00:00:00Z")).toBe(false);
  });
});

describe("envioVigente (RF07)", () => {
  const envios = [
    { id: "inicial", dataEnvio: "2026-12-01T10:00:00Z" },
    { id: "cobranca1", dataEnvio: "2026-12-02T10:00:00Z" },
    { id: "novo", dataEnvio: "2026-12-05T10:00:00Z" },
  ];
  it("último envio com created_at <= recebimento, nunca posterior", () => {
    expect(envioVigente(envios, "2026-12-03T00:00:00Z")?.id).toBe("cobranca1");
    expect(envioVigente(envios, "2026-12-05T10:00:00Z")?.id).toBe("novo");
    expect(envioVigente(envios, "2026-11-30T00:00:00Z")).toBeNull();
  });
});
