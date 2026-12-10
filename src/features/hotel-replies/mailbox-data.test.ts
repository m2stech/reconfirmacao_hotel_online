import { describe, expect, it } from "vitest";
import { dominiosAutorizadosDoBroker } from "./mailbox-data";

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
