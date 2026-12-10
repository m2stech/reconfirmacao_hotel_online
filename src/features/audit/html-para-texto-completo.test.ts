import { describe, expect, it } from "vitest";
import { htmlParaTextoCompleto } from "./html-para-texto-completo";

describe("htmlParaTextoCompleto", () => {
  it("preserva parágrafos e quebras de linha", () => {
    const html = "<p>Primeiro parágrafo.</p><p>Segundo parágrafo.</p><br>Depois do br.";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toBe("Primeiro parágrafo.\n\nSegundo parágrafo.\n\nDepois do br.");
  });

  it("preserva o conteúdo citado dentro de blockquote (nunca corta histórico)", () => {
    const html =
      "<p>Nova mensagem.</p><blockquote><p>De: hotel@exemplo.invalid</p><p>Mensagem anterior citada.</p></blockquote>";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toContain("Nova mensagem.");
    expect(texto).toContain("De: hotel@exemplo.invalid");
    expect(texto).toContain("Mensagem anterior citada.");
  });

  it("converte itens de lista em marcadores de texto", () => {
    const html = "<ul><li>Quarto 101</li><li>Quarto 102</li></ul>";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toBe("- Quarto 101\n- Quarto 102");
  });

  it("converte células de tabela preservando os valores textuais", () => {
    const html = "<table><tr><td>HCN</td><td>12345</td></tr></table>";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toBe("HCN | 12345");
  });

  it("decodifica entidades HTML nomeadas e numéricas, sem perder caracteres especiais", () => {
    const html = "<p>Confirma&ccedil;&atilde;o &amp; pagamento: &quot;OK&quot; &#x2714; &#10004;</p>";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toBe('Confirmação & pagamento: "OK" ✔ ✔');
  });

  it("remove script/style sem afetar o restante do conteúdo", () => {
    const html = "<style>p{color:red}</style><p>Texto visível.</p><script>alert(1)</script>";
    const texto = htmlParaTextoCompleto(html);
    expect(texto).toBe("Texto visível.");
  });

  it("retorna string vazia para entrada nula/undefined", () => {
    expect(htmlParaTextoCompleto(null)).toBe("");
    expect(htmlParaTextoCompleto(undefined)).toBe("");
  });
});
