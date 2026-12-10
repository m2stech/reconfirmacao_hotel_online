import { describe, expect, it } from "vitest";
import {
  arrayBufferParaBase64,
  formatarDataHoraSaoPaulo,
  formatarDataHospedagem,
  nomeArquivoHistorico,
  sanitizarNomeArquivo,
} from "./pdf-utils";

describe("sanitizarNomeArquivo", () => {
  it("remove acentos e caracteres incompatíveis com nomes de arquivo", () => {
    expect(sanitizarNomeArquivo("LOC/Ação 123!")).toBe("LOC-Acao-123");
  });

  it("higieniza barras de data ISO", () => {
    expect(sanitizarNomeArquivo("2027-01-10")).toBe("2027-01-10");
  });
});

describe("nomeArquivoHistorico", () => {
  it("monta o nome no formato reconfirmacao-{localizador}-{checkin}-{id}.pdf", () => {
    expect(nomeArquivoHistorico("ABC123", "2027-01-10", "id-xyz")).toBe(
      "reconfirmacao-ABC123-2027-01-10-id-xyz.pdf"
    );
  });

  it("usa um marcador quando não há check-in (legado)", () => {
    expect(nomeArquivoHistorico("ABC123", null, "id-xyz")).toBe("reconfirmacao-ABC123-sem-data-id-xyz.pdf");
  });
});

describe("formatarDataHoraSaoPaulo", () => {
  it("formata em pt-BR no fuso America/Sao_Paulo (UTC-3 em dezembro, sem horário de verão desde 2019)", () => {
    expect(formatarDataHoraSaoPaulo("2026-12-10T13:05:00.000Z")).toBe("10/12/2026, 10:05");
  });

  it("retorna travessão para valor nulo ou inválido", () => {
    expect(formatarDataHoraSaoPaulo(null)).toBe("—");
    expect(formatarDataHoraSaoPaulo("não é uma data")).toBe("—");
  });
});

describe("formatarDataHospedagem", () => {
  it("formata YYYY-MM-DD como DD/MM/AAAA sem conversão de fuso", () => {
    expect(formatarDataHospedagem("2027-01-10")).toBe("10/01/2027");
  });

  it("retorna travessão para valor nulo", () => {
    expect(formatarDataHospedagem(null)).toBe("—");
  });
});

describe("arrayBufferParaBase64", () => {
  it("codifica corretamente um buffer pequeno", () => {
    const bytes = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
    const base64 = arrayBufferParaBase64(bytes.buffer);
    expect(Buffer.from(base64, "base64").toString("utf-8")).toBe("Hello");
  });

  it("codifica sem overflow um buffer maior que o chunk interno", () => {
    const tamanho = 20000;
    const bytes = new Uint8Array(tamanho).map((_valor, indice) => indice % 256);
    const base64 = arrayBufferParaBase64(bytes.buffer);
    const decodificado = Buffer.from(base64, "base64");
    expect(decodificado.length).toBe(tamanho);
    expect(decodificado[0]).toBe(0);
    expect(decodificado[19999]).toBe(19999 % 256);
  });
});
