import { describe, expect, it } from "vitest";
import { removerCitacaoExata } from "./citacao";

const MENSAGEM_LONGA_1 =
  "Prezados, confirmamos a reserva para o período solicitado. O apartamento está disponível e o regime alimentar é café da manhã.";

describe("removerCitacaoExata", () => {
  it("remove o bloco final quando é cópia exata de uma mensagem anterior", () => {
    const corpoAtual = `Segue cobrança automática referente à mensagem anterior:\n\n${MENSAGEM_LONGA_1}`;
    const resultado = removerCitacaoExata(corpoAtual, [{ sequencial: 2, texto: MENSAGEM_LONGA_1 }]);
    expect(resultado.referenciaSequencial).toBe(2);
    expect(resultado.texto).toBe("Segue cobrança automática referente à mensagem anterior:");
  });

  it("preserva o texto completo quando há conteúdo novo depois do trecho citado", () => {
    const corpoAtual = `${MENSAGEM_LONGA_1}\n\nAlém disso, informamos que o HCN é 998877.`;
    const resultado = removerCitacaoExata(corpoAtual, [{ sequencial: 1, texto: MENSAGEM_LONGA_1 }]);
    expect(resultado.referenciaSequencial).toBeNull();
    expect(resultado.texto).toBe(corpoAtual);
  });

  it("preserva o texto completo quando não há nenhuma correspondência exata", () => {
    const corpoAtual = "Mensagem totalmente nova, sem relação com nada anterior.";
    const resultado = removerCitacaoExata(corpoAtual, [{ sequencial: 1, texto: MENSAGEM_LONGA_1 }]);
    expect(resultado.texto).toBe(corpoAtual);
    expect(resultado.referenciaSequencial).toBeNull();
  });

  it("ignora mensagens anteriores curtas (evita falso positivo em coincidências triviais)", () => {
    const corpoAtual = "Obrigado pela atenção.";
    const resultado = removerCitacaoExata(corpoAtual, [{ sequencial: 1, texto: "Obrigado" }]);
    expect(resultado.texto).toBe(corpoAtual);
    expect(resultado.referenciaSequencial).toBeNull();
  });

  it("mantém referência sem texto quando o corpo é idêntico por completo à mensagem anterior", () => {
    const resultado = removerCitacaoExata(MENSAGEM_LONGA_1, [{ sequencial: 3, texto: MENSAGEM_LONGA_1 }]);
    expect(resultado.texto).toBe("");
    expect(resultado.referenciaSequencial).toBe(3);
  });

  it("usa a correspondência mais recente quando há mais de uma mensagem anterior idêntica", () => {
    const corpoAtual = `Novo aviso.\n\n${MENSAGEM_LONGA_1}`;
    const resultado = removerCitacaoExata(corpoAtual, [
      { sequencial: 1, texto: MENSAGEM_LONGA_1 },
      { sequencial: 4, texto: MENSAGEM_LONGA_1 },
    ]);
    expect(resultado.referenciaSequencial).toBe(4);
  });
});
