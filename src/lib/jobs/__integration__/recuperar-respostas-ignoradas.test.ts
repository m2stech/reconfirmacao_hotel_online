import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { arquivoProgressoDoLote, salvarArquivoAtomico } from "./recuperar-respostas-ignoradas.manual";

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

// Codex A4 ("entre diferentes execuções e diretórios"): o caminho do arquivo
// de progresso tem que resolver para o MESMO lugar independentemente de
// onde o `--lista` aprovado está salvo e de qual é o cwd do processo nessa
// execução — senão um operador que mova a lista (ou chame o script de outro
// diretório) reseta o orçamento de 30 chamadas sem perceber.
describe("arquivoProgressoDoLote (Codex A4: estável entre execuções e diretórios)", () => {
  it("resolve para o mesmo caminho para o mesmo lote, não depende do cwd do processo", () => {
    const cwdOriginal = process.cwd();
    const dirAlternativo = fs.mkdtempSync(path.join(os.tmpdir(), "m151-cwd-alternativo-"));
    try {
      const caminho1 = arquivoProgressoDoLote("lote-x");
      process.chdir(dirAlternativo);
      const caminho2 = arquivoProgressoDoLote("lote-x");
      expect(caminho2).toBe(caminho1);
    } finally {
      process.chdir(cwdOriginal);
      fs.rmSync(dirAlternativo, { recursive: true, force: true });
    }
  });

  it("lotes diferentes nunca compartilham o mesmo arquivo de progresso", () => {
    expect(arquivoProgressoDoLote("lote-a")).not.toBe(arquivoProgressoDoLote("lote-b"));
  });
});
