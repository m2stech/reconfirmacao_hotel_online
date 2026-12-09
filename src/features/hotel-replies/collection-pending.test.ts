import { describe, expect, it, vi } from "vitest";

import { montarSupabaseQueryFake as montarSupabaseFake, type Linha, type Tabelas } from "@/lib/test/supabase-query-fake";

const ANTIGO = "2026-01-01T10:00:00Z";
const RECENTE = new Date().toISOString();

type Cenario = {
  id: string;
  destinatario?: string;
  obsoleto?: boolean;
  brokerEnviado?: boolean;
  brokerErro?: boolean;
  ultimoContato?: string;
  tentativas?: number;
};

function montarTabelas(cenarios: Cenario[]): Tabelas {
  const audit: Linha[] = [];
  const envios: Linha[] = [];
  const reservas: Linha[] = [];
  const hotelEmails: Linha[] = [];
  const brokerSends: Linha[] = [];

  cenarios.forEach((c, i) => {
    const hotelId = `hotel-${c.id}`;
    const destinatario = c.destinatario ?? `reservas@${c.id}.test`;
    audit.push({
      reservation_id: c.id,
      last_email_send_id: `send-${c.id}`,
      cobranca_tentativas: c.tentativas ?? 0,
      cobranca_ultima_em: null,
      // ordem estável: índice embutido no timestamp
      last_email_send_at: c.ultimoContato ?? `2026-01-01T10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
      status: "AGUARDANDO_RESPOSTA",
    });
    envios.push({
      id: `send-${c.id}`,
      reservation_id: c.id,
      destinatario,
      assunto: `Confirmação ${c.id}`,
      graph_message_id: `graph-${c.id}`,
      internet_message_id: `<${c.id}@snow.test>`,
      created_by: "user-1",
    });
    reservas.push({ id: c.id, localizador: c.id.toUpperCase(), hotel_id: hotelId, hotels: { pais: "Brasil" } });
    hotelEmails.push({ hotel_id: hotelId, email: destinatario, confiabilidade: c.obsoleto ? "obsoleto" : "confirmado" });
    if (c.brokerEnviado) brokerSends.push({ reservation_id: c.id, created_at: "2026-11-26T18:55:20Z", status: "enviado" });
    if (c.brokerErro) brokerSends.push({ reservation_id: c.id, created_at: "2026-11-26T18:55:20Z", status: "erro" });
  });

  return { audit_status: audit, email_sends: envios, reservations: reservas, hotel_emails: hotelEmails, broker_sends: brokerSends };
}

async function importar() {
  vi.resetModules();
  return import("./collection-pending");
}

describe("listarReservasParaCobranca (M14)", () => {
  it("reserva sem envio ao broker continua elegível; com envio bem-sucedido (inclusive histórico, anterior ao M14) é excluída", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "sem-broker" }, { id: "historica-broker", brokerEnviado: true }]));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["sem-broker"]);
    expect(selecao.suspensasPorBroker).toBe(1);
  });

  it("envio ao broker com falha não suspende a cobrança", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "broker-erro", brokerErro: true }]));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["broker-erro"]);
    expect(selecao.suspensasPorBroker).toBe(0);
  });

  it("respeita a janela de 24h desde o último contato", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "antiga", ultimoContato: ANTIGO }, { id: "recente", ultimoContato: RECENTE }]));

    const selecao = await listarReservasParaCobranca(fake, 25);
    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["antiga"]);
  });

  it("destinatário obsoleto vai para a lista de bloqueadas, fora do lote", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "obs", obsoleto: true }, { id: "ok" }]));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["ok"]);
    expect(selecao.bloqueadasPorContatoObsoleto.map((r) => r.reservationId)).toEqual(["obs"]);
  });

  it("muitas reservas suspensas/obsoletas no topo da ordenação não impedem a seleção das elegíveis seguintes (sem starvation)", async () => {
    const { listarReservasParaCobranca, TAMANHO_PAGINA_COBRANCA } = await importar();
    const cenarios: Cenario[] = [
      ...Array.from({ length: 120 }, (_, i) => ({ id: `broker-${String(i).padStart(3, "0")}`, brokerEnviado: true })),
      ...Array.from({ length: 150 }, (_, i) => ({ id: `obs-${String(i).padStart(3, "0")}`, obsoleto: true })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `ok-${i}` })),
    ];
    const { fake, chamadasRange } = montarSupabaseFake(montarTabelas(cenarios));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["ok-0", "ok-1", "ok-2"]);
    expect(selecao.bloqueadasPorContatoObsoleto).toHaveLength(150);
    // suspensas por broker excluídas já na query: só as 153 restantes são paginadas
    expect(chamadasRange.filter((c) => c.tabela === "audit_status").length).toBe(Math.ceil(153 / TAMANHO_PAGINA_COBRANCA));
  });

  it("o lote final nunca passa do limite e só contém reservas elegíveis; para de paginar ao completar", async () => {
    const { listarReservasParaCobranca } = await importar();
    const cenarios: Cenario[] = Array.from({ length: 300 }, (_, i) => ({ id: `ok-${String(i).padStart(3, "0")}`, obsoleto: i % 2 === 0 }));
    const { fake, chamadasRange } = montarSupabaseFake(montarTabelas(cenarios));

    const selecao = await listarReservasParaCobranca(fake, 10);

    expect(selecao.elegiveis).toHaveLength(10);
    expect(selecao.elegiveis.every((r) => Number(r.reservationId.split("-")[1]) % 2 === 1)).toBe(true);
    expect(chamadasRange.filter((c) => c.tabela === "audit_status").length).toBe(1);
  });

  it("respeita o teto de páginas por disparo", async () => {
    const { listarReservasParaCobranca, MAX_PAGINAS_COBRANCA, TAMANHO_PAGINA_COBRANCA } = await importar();
    const total = (MAX_PAGINAS_COBRANCA + 2) * TAMANHO_PAGINA_COBRANCA;
    const cenarios: Cenario[] = Array.from({ length: total }, (_, i) => ({ id: `obs-${String(i).padStart(5, "0")}`, obsoleto: true }));
    const { fake, chamadasRange } = montarSupabaseFake(montarTabelas(cenarios));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(chamadasRange.filter((c) => c.tabela === "audit_status").length).toBe(MAX_PAGINAS_COBRANCA);
    expect(selecao.elegiveis).toHaveLength(0);
  });

  it("somenteReservationIds restringe a seleção (homologação controlada)", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "real-1" }, { id: "sintetica" }, { id: "real-2" }]));

    const selecao = await listarReservasParaCobranca(fake, 25, { somenteReservationIds: ["sintetica"] });
    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["sintetica"]);

    const vazia = await listarReservasParaCobranca(fake, 25, { somenteReservationIds: [] });
    expect(vazia.elegiveis).toHaveLength(0);
  });

  it("reserva com 3 cobranças e destinatário obsoleto segue para o esgotamento (sla_esgotado), não fica presa como bloqueada", async () => {
    const { listarReservasParaCobranca } = await importar();
    const { fake } = montarSupabaseFake(montarTabelas([{ id: "esgotar", obsoleto: true, tentativas: 3 }]));

    const selecao = await listarReservasParaCobranca(fake, 25);

    expect(selecao.elegiveis.map((r) => r.reservationId)).toEqual(["esgotar"]);
    expect(selecao.bloqueadasPorContatoObsoleto).toHaveLength(0);
  });
});
