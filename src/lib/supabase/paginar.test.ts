import { describe, expect, it, vi } from "vitest";
import { lerTodasAsPaginas } from "./paginar";

describe("lerTodasAsPaginas", () => {
  it("lê até a última página incompleta", async () => {
    const dados = Array.from({ length: 5 }, (_, i) => i);
    const consultar = vi.fn(async (inicio: number, fim: number) => ({ data: dados.slice(inicio, fim + 1), error: null }));
    expect(await lerTodasAsPaginas(consultar, 2)).toEqual(dados);
    expect(consultar).toHaveBeenCalledTimes(3);
  });
  it("página exatamente cheia exige mais uma leitura (sem corte silencioso)", async () => {
    const consultar = vi.fn(async (inicio: number) => ({ data: inicio === 0 ? [1, 2] : [], error: null }));
    expect(await lerTodasAsPaginas(consultar, 2)).toEqual([1, 2]);
    expect(consultar).toHaveBeenCalledTimes(2);
  });
  it("propaga erro", async () => {
    await expect(lerTodasAsPaginas(async () => ({ data: null, error: new Error("x") }), 2)).rejects.toThrow("x");
  });
});
