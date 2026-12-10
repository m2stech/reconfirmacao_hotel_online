import { describe, expect, it } from "vitest";
import { dataEfetivaEnvio, dominiosAutorizadosDoBroker } from "./mailbox-data";

// Codex A2: a correlação por localizador_externo só pode confiar no domínio
// explicitamente aprovado pelo admin (brokers.dominios_resposta). Antes desta
// correção, o domínio de brokers.email e de broker_sends.destinatario (ambos
// editáveis por qualquer consultor) também entravam na lista — um consultor
// podia inserir um broker_send com destinatario@dominio-qualquer.com e passar
// a autorizar respostas vindas desse domínio, sem aprovação administrativa.
describe("dominiosAutorizadosDoBroker (Codex A2)", () => {
  it("usa só brokers.dominios_resposta, mesmo com email/destinatario de outros domínios", () => {
    const resultado = dominiosAutorizadosDoBroker({
      id: "b1",
      email: "contato@dominio-nao-aprovado.example",
      dominios_resposta: ["expediagroup.com"],
    });
    expect(resultado).toEqual(["expediagroup.com"]);
  });

  it("broker sem dominios_resposta não autoriza nenhum domínio", () => {
    expect(dominiosAutorizadosDoBroker({ id: "b1", email: "qualquer@dominio.example", dominios_resposta: [] })).toEqual([]);
    expect(dominiosAutorizadosDoBroker({ id: "b1", email: "qualquer@dominio.example", dominios_resposta: null })).toEqual([]);
  });

  it("broker nulo (destinatario sem broker cadastrado) não autoriza nenhum domínio", () => {
    expect(dominiosAutorizadosDoBroker(null)).toEqual([]);
  });

  it("normaliza para minúsculas e remove duplicatas", () => {
    expect(dominiosAutorizadosDoBroker({ id: "b1", email: null, dominios_resposta: ["Expediagroup.com", "expediagroup.com"] })).toEqual(["expediagroup.com"]);
  });
});

// Codex (achado médio): created_at é o instante de PERSISTÊNCIA no banco, não
// o instante em que o Graph de fato enviou. "mensagem é posterior ao envio"
// deve preferir o sentDateTime do Graph quando disponível.
describe("dataEfetivaEnvio", () => {
  it("usa sent_at_graph quando presente", () => {
    expect(dataEfetivaEnvio({ created_at: "2026-12-10T10:00:05Z", sent_at_graph: "2026-12-10T10:00:00Z" })).toBe("2026-12-10T10:00:00Z");
  });

  it("cai para created_at no legado (sent_at_graph nulo)", () => {
    expect(dataEfetivaEnvio({ created_at: "2026-12-10T10:00:05Z", sent_at_graph: null })).toBe("2026-12-10T10:00:05Z");
  });
});
