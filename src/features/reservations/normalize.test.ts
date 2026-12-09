import { describe, expect, it } from "vitest";
import { normalizarTexto } from "./normalize";
import vetores from "./normalize-vectors.json";

// Os mesmos vetores rodam contra `reconfirmacao.normalizar_texto` no Postgres
// (homologacao-m15.manual.ts) — equivalência TS × SQL do agrupamento.
describe("normalizarTexto (espelho de reconfirmacao.normalizar_texto)", () => {
  for (const vetor of vetores as { caso: string; entrada: string | null; esperado: string | null }[]) {
    it(vetor.caso, () => {
      expect(normalizarTexto(vetor.entrada)).toBe(vetor.esperado);
    });
  }

  it("undefined é tratado como ausência", () => {
    expect(normalizarTexto(undefined)).toBeNull();
  });
});
