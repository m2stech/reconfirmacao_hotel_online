import { describe, expect, it } from "vitest";
import { montarSupabaseQueryFake } from "@/lib/test/supabase-query-fake";
import {
  classificarDestinatario,
  escolherEmailElegivel,
  statusHttpDeFalhaDeEnvio,
  temEmailElegivel,
  verificarDestinatarioElegivel,
  type EmailDeHotel,
} from "./contact-eligibility";

const confirmado: EmailDeHotel = { email: "reservas@hotel.test", confiabilidade: "confirmado" };
const sugerido: EmailDeHotel = { email: "info@hotel.test", confiabilidade: "sugerido" };
const obsoleto: EmailDeHotel = { email: "antigo@hotel.test", confiabilidade: "obsoleto" };

describe("escolherEmailElegivel (M14 RF02)", () => {
  it("contato confirmado é elegível e tem prioridade", () => {
    expect(escolherEmailElegivel([obsoleto, sugerido, confirmado], { aceitarSugerido: true })).toBe(confirmado);
  });

  it("contato obsoleto nunca é escolhido automaticamente, mesmo sendo o primeiro/único", () => {
    expect(escolherEmailElegivel([obsoleto], { aceitarSugerido: true })).toBeUndefined();
    expect(escolherEmailElegivel([obsoleto], { aceitarSugerido: false })).toBeUndefined();
  });

  it("preserva a regra do import: sugerido é aceito como fallback quando não há confirmado", () => {
    expect(escolherEmailElegivel([obsoleto, sugerido], { aceitarSugerido: true })).toBe(sugerido);
  });

  it("preserva a regra do envio em massa: só confirmado", () => {
    expect(escolherEmailElegivel([obsoleto, sugerido], { aceitarSugerido: false })).toBeUndefined();
  });

  it("hotel sem contato elegível (só obsoletos ou nenhum) → nenhum", () => {
    expect(escolherEmailElegivel([], { aceitarSugerido: true })).toBeUndefined();
    expect(temEmailElegivel([obsoleto])).toBe(false);
    expect(temEmailElegivel([obsoleto, sugerido])).toBe(true);
  });
});

describe("classificarDestinatario", () => {
  it("classifica cadastrado obsoleto, cadastrado ativo e não cadastrado (case-insensitive)", () => {
    expect(classificarDestinatario([obsoleto, confirmado], "ANTIGO@hotel.test ")).toBe("obsoleto");
    expect(classificarDestinatario([obsoleto, confirmado], "reservas@HOTEL.test")).toBe("elegivel");
    expect(classificarDestinatario([obsoleto, confirmado], "digitado@outro.test")).toBe("nao_cadastrado");
  });

  it("mesmo endereço em duas grafias (obsoleto + reconfirmado via 'Corrigir e-mail') é elegível", () => {
    const reconfirmado: EmailDeHotel = { email: "Antigo@Hotel.test", confiabilidade: "confirmado" };
    expect(classificarDestinatario([obsoleto, reconfirmado], "antigo@hotel.test")).toBe("elegivel");
  });
});

describe("verificarDestinatarioElegivel — lê a classificação no momento do envio", () => {
  it("alteração da classificação antes do envio é respeitada (confirmado → obsoleto)", async () => {
    const tabelas = { hotel_emails: [{ hotel_id: "hotel-1", ...confirmado }] };
    const { fake } = montarSupabaseQueryFake(tabelas);

    expect(await verificarDestinatarioElegivel(fake, "hotel-1", confirmado.email)).toBe("elegivel");

    tabelas.hotel_emails[0].confiabilidade = "obsoleto";
    expect(await verificarDestinatarioElegivel(fake, "hotel-1", confirmado.email)).toBe("obsoleto");
  });

  it("sem hotel vinculado → não cadastrado (sem consulta)", async () => {
    const { fake, consultas } = montarSupabaseQueryFake({});
    expect(await verificarDestinatarioElegivel(fake, null, "x@y.test")).toBe("nao_cadastrado");
    expect(consultas).toHaveLength(0);
  });
});

describe("statusHttpDeFalhaDeEnvio", () => {
  it("contato obsoleto → 409; demais falhas → 502", () => {
    expect(statusHttpDeFalhaDeEnvio({ motivo: "contato_obsoleto" })).toBe(409);
    expect(statusHttpDeFalhaDeEnvio({})).toBe(502);
  });
});
