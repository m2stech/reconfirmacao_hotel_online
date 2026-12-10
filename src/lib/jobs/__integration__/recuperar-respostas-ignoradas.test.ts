import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { salvarArquivoAtomico } from "./recuperar-respostas-ignoradas.manual";

// Codex A4: o contador de orçamento de IA da recuperação histórica (por
// lote, persistido a cada tentativa) usava fs.writeFileSync direto no
// arquivo final — uma queda no meio da escrita podia truncar o JSON, e na
// retomada isso vira falha dura (JSON inválido) ou, pior, perda silenciosa
// do contador já gasto. salvarArquivoAtomico escreve num arquivo temporário
// e troca por rename (atômico no mesmo filesystem).
describe("salvarArquivoAtomico (Codex A4)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m151-progresso-"));
  const arquivo = path.join(dir, ".recuperacao-lote.progresso.json");

  afterEach(() => {
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  });

  it("grava o conteúdo final, sem deixar o arquivo temporário", () => {
    salvarArquivoAtomico(arquivo, JSON.stringify({ chamadasIA: 5 }));
    expect(JSON.parse(fs.readFileSync(arquivo, "utf8"))).toEqual({ chamadasIA: 5 });
    expect(fs.readdirSync(dir)).toEqual([path.basename(arquivo)]);
  });

  it("uma segunda escrita substitui a primeira por completo (nunca mistura conteúdo parcial)", () => {
    salvarArquivoAtomico(arquivo, JSON.stringify({ chamadasIA: 1 }));
    salvarArquivoAtomico(arquivo, JSON.stringify({ chamadasIA: 2, execucoes: [1, 2, 3] }));
    expect(JSON.parse(fs.readFileSync(arquivo, "utf8"))).toEqual({ chamadasIA: 2, execucoes: [1, 2, 3] });
  });
});
