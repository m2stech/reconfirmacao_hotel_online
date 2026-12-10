// M15.1 — testes de banco (PGlite, schema real aplicado pelas migrations).
// Dados 100% sintéticos; nenhum banco real é tocado.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoPapel, criarBancoDeTeste, criarUsuario, type BancoDeTeste } from "./pglite-db";

const ADMIN = "00000000-0000-4000-8000-000000000001";
const CONSULTOR = "00000000-0000-4000-8000-000000000002";
const INATIVO = "00000000-0000-4000-8000-000000000003";

let db: BancoDeTeste;

beforeAll(async () => {
  db = await criarBancoDeTeste();
  // O backend chama as RPCs com a service_role (claims do JWT), como aqui.
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
  await criarUsuario(db, { id: ADMIN, role: "admin" });
  await criarUsuario(db, { id: CONSULTOR });
  await criarUsuario(db, { id: INATIVO, active: false });
  await db.query("select reconfirmacao.inicializar_leitura_caixa(now() - interval '2 days', now() - interval '1 hour')");
}, 60_000);

afterAll(async () => {
  await db?.close();
});

// ---------------------------------------------------------------------------
// Auxiliares (superusuário do PGlite = manutenção; RLS não se aplica)
// ---------------------------------------------------------------------------

async function criarReserva(opcoes: { checkout?: string; statusManual?: string } = {}) {
  const hotelId = randomUUID();
  const reservaId = randomUUID();
  await db.query("insert into reconfirmacao.hotels (id, nome) values ($1, $2)", [hotelId, `Hotel Ficticio ${hotelId.slice(0, 6)}`]);
  await db.query(
    "insert into reconfirmacao.reservations (id, localizador, hotel_id, data_checkout, status_manual) values ($1, $2, $3, $4, $5)",
    [reservaId, `LOC${reservaId.slice(0, 6)}`, hotelId, opcoes.checkout ?? "2027-01-10", opcoes.statusManual ?? null]
  );
  return { hotelId, reservaId };
}

async function criarEnvio(
  reservaId: string,
  dados: { tipo?: string; status?: string; em: string; solicitaResposta?: boolean | null; assunto?: string; criadoPor?: string | null }
) {
  const id = randomUUID();
  await db.query(
    `insert into reconfirmacao.email_sends (id, reservation_id, tipo, status, destinatario, assunto, corpo_html, created_at, solicita_resposta, created_by)
     values ($1, $2, $3, $4, 'reservas@hotel-ficticio.invalid', $5, '<p>x</p>', $6, $7, $8)`,
    [
      id,
      reservaId,
      dados.tipo ?? "reconfirmacao_inicial",
      dados.status ?? "enviado",
      dados.assunto ?? "Reconfirmação de reserva",
      dados.em,
      dados.solicitaResposta ?? null,
      dados.criadoPor === undefined ? CONSULTOR : dados.criadoPor,
    ]
  );
  return id;
}

async function tomarLease(origem = "teste"): Promise<string> {
  // Expira qualquer lease anterior (manutenção) e toma um novo.
  await db.query("update reconfirmacao.leitura_caixa set lease_ate = now() - interval '1 second'");
  const r = await db.query<{ l: { situacao: string; token: string } }>("select reconfirmacao.tomar_lease_leitura($1) l", [origem]);
  expect(r.rows[0].l.situacao).toBe("concedido");
  return r.rows[0].l.token;
}

type RespostaTeste = {
  emailSendId: string;
  recebidoEm: string;
  confirmada?: boolean | null;
  regime?: boolean | null;
  metodo?: string;
  pendencias?: string | null;
  acomodacoesDaMensagem?: object | null;
  confirmacoesAcomodacoes?: object | null;
};

async function registrar(
  token: string,
  r: RespostaTeste,
  extras: { reencadeamento?: object[]; notificacao?: object | null; imid?: string } = {}
) {
  const imid = extras.imid ?? `<${randomUUID()}@teste.invalid>`;
  const res = await db.query<{ r: { situacao: string; id: string; notificacao_id: string | null } }>(
    "select reconfirmacao.registrar_resposta($1, $2, $3, $4, $5) r",
    [
      token,
      ADMIN,
      JSON.stringify({
        email_send_id: r.emailSendId,
        internet_message_id: imid,
        recebido_em: r.recebidoEm,
        corpo_texto: "texto sintetico",
        metodo_interpretacao: r.metodo ?? "regex",
        reserva_confirmada: r.confirmada ?? null,
        regime_alimentar_confirmado: r.regime ?? null,
        pendencias: r.pendencias ?? null,
        acomodacoes_da_mensagem: r.acomodacoesDaMensagem ?? null,
        confirmacoes_acomodacoes: r.confirmacoesAcomodacoes ?? null,
      }),
      JSON.stringify(extras.reencadeamento ?? []),
      extras.notificacao ? JSON.stringify(extras.notificacao) : null,
    ]
  );
  return { ...res.rows[0].r, imid };
}

async function statusDa(reservaId: string) {
  const r = await db.query<{
    status: string;
    reserva_confirmada: boolean | null;
    last_hotel_reply_id: string | null;
    ancora_envio_id: string | null;
    resposta_status_id: string | null;
    nova_comunicacao_apos_status_manual: boolean;
  }>("select * from reconfirmacao.audit_status where reservation_id = $1", [reservaId]);
  return r.rows[0];
}

async function esperarErro(p: Promise<unknown>, trecho: RegExp | string) {
  await expect(p).rejects.toThrow(trecho);
}

// ---------------------------------------------------------------------------
// Segurança
// ---------------------------------------------------------------------------

describe("segurança (RF10)", () => {
  it("usuário inativo não lê audit_status; consultor ativo lê todas as reservas", async () => {
    const { reservaId } = await criarReserva();
    const inativo = await comoPapel(db, "authenticated", (tx) => tx.query("select reservation_id from reconfirmacao.audit_status"), { sub: INATIVO, desfazer: true });
    expect(inativo.rows).toHaveLength(0);
    const ativo = await comoPapel(
      db,
      "authenticated",
      (tx) => tx.query("select reservation_id from reconfirmacao.audit_status where reservation_id = $1", [reservaId]),
      { sub: CONSULTOR, desfazer: true }
    );
    expect(ativo.rows).toHaveLength(1);
  });

  it("view do log de auditoria só para admin ativo", async () => {
    await db.query("insert into reconfirmacao.audit_log (actor_id, action, entity_type) values ($1, 'teste', 'reservation')", [ADMIN]);
    const consultor = await comoPapel(db, "authenticated", (tx) => tx.query("select * from reconfirmacao.audit_log_detalhado"), { sub: CONSULTOR, desfazer: true });
    expect(consultor.rows).toHaveLength(0);
    const admin = await comoPapel(db, "authenticated", (tx) => tx.query("select * from reconfirmacao.audit_log_detalhado"), { sub: ADMIN, desfazer: true });
    expect(admin.rows.length).toBeGreaterThan(0);
  });

  it("authenticated não executa nenhuma RPC da leitura", async () => {
    for (const chamada of [
      "select reconfirmacao.tomar_lease_leitura('x')",
      "select reconfirmacao.inicializar_leitura_caixa(now(), now())",
      `select reconfirmacao.registrar_resposta('${randomUUID()}', '${ADMIN}', '{}'::jsonb)`,
      `select reconfirmacao.avancar_cursor_leitura('${randomUUID()}', now(), '')`,
      `select reconfirmacao.exigir_lease('${randomUUID()}')`,
    ]) {
      await esperarErro(comoPapel(db, "authenticated", (tx) => tx.query(chamada), { sub: ADMIN, desfazer: true }), /permission denied/);
    }
  });

  it("authenticated não grava em hotel_replies, cursor, falhas nem sugestões", async () => {
    for (const sql of [
      "insert into reconfirmacao.hotel_replies (email_send_id, internet_message_id, recebido_em, corpo_texto, metodo_interpretacao) values (gen_random_uuid(), 'x', now(), 'x', 'regex')",
      "update reconfirmacao.leitura_caixa set cursor_recebido_em = now()",
      "select * from reconfirmacao.leitura_caixa",
      "insert into reconfirmacao.leitura_falhas (internet_message_id) values ('x')",
      "insert into reconfirmacao.broker_dominios_sugeridos (broker_id, dominio, internet_message_id, criterio) values (gen_random_uuid(), 'a.com', 'x', 'conversa')",
    ]) {
      await esperarErro(comoPapel(db, "authenticated", (tx) => tx.query(sql), { sub: ADMIN, desfazer: true }), /permission denied/);
    }
  });

  it("consultor não altera brokers.dominios_resposta, mas continua editando as demais colunas", async () => {
    const brokerId = randomUUID();
    await db.query("insert into reconfirmacao.brokers (id, nome, email) values ($1, $2, 'ops@broker-ficticio.invalid')", [brokerId, `Broker ${brokerId.slice(0, 6)}`]);
    await esperarErro(
      comoPapel(db, "authenticated", (tx) => tx.query("update reconfirmacao.brokers set dominios_resposta = '{evil.com}' where id = $1", [brokerId]), { sub: CONSULTOR, desfazer: true }),
      /permission denied/
    );
    await esperarErro(
      comoPapel(
        db,
        "authenticated",
        (tx) => tx.query("insert into reconfirmacao.brokers (nome, dominios_resposta) values ('Outro', '{evil.com}')"),
        { sub: CONSULTOR, desfazer: true }
      ),
      /permission denied/
    );
    const ok = await comoPapel(
      db,
      "authenticated",
      (tx) => tx.query("update reconfirmacao.brokers set email = 'novo@broker-ficticio.invalid' where id = $1 returning id", [brokerId]),
      { sub: CONSULTOR, desfazer: true }
    );
    expect(ok.rows).toHaveLength(1);
  });

  it("domínio de broker com formato inválido é recusado", async () => {
    await esperarErro(db.query("insert into reconfirmacao.brokers (nome, dominios_resposta) values ('Formato', '{\"Expedia Group\"}')"), /check/i);
  });

  it("authenticated não cria nem converte envio em cobrança (Codex A2, revisão final: grant de INSERT/UPDATE em email_sends revogado por completo — graph_message_id/graph_conversation_id/internet_message_id/sent_at_graph são evidência de envio e correlação, não podem ser fabricados por authenticated)", async () => {
    const { reservaId } = await criarReserva();
    await esperarErro(
      comoPapel(
        db,
        "authenticated",
        (tx) =>
          tx.query(
            "insert into reconfirmacao.email_sends (reservation_id, tipo, status, destinatario, assunto, corpo_html) values ($1, 'cobranca', 'enviado', 'a@b.invalid', 'x', 'x')",
            [reservaId]
          ),
        { sub: CONSULTOR, desfazer: true }
      ),
      /permission denied/
    );
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    await esperarErro(
      comoPapel(db, "authenticated", (tx) => tx.query("update reconfirmacao.email_sends set tipo = 'cobranca' where id = $1", [envio]), { sub: CONSULTOR, desfazer: true }),
      /permission denied/
    );
  });

  it("authenticated não consegue alterar NENHUMA coluna de um envio (Codex A2, revisão final: grant de UPDATE revogado — falha antes mesmo da RLS avaliar a linha, não só 0 linhas afetadas)", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { tipo: "cobranca", em: "2026-12-01T10:00:00Z", criadoPor: null, assunto: "RE: x - cobrança 1/3" });
    // Antes da revisão final, a falta de grant ainda deixava a `using` da RLS
    // decidir (0 linhas afetadas, sem erro). Agora o grant de UPDATE em
    // email_sends foi revogado de authenticated por completo: a verificação de
    // permissão do Postgres ocorre ANTES da RLS, então toda tentativa de
    // UPDATE falha com erro, não com 0 linhas afetadas silenciosas.
    for (const sql of ["update reconfirmacao.email_sends set tipo = 'reenvio' where id = $1", "update reconfirmacao.email_sends set assunto = 'outro assunto' where id = $1"]) {
      await esperarErro(
        comoPapel(db, "authenticated", (tx) => tx.query(sql, [envio]), { sub: CONSULTOR, desfazer: true }),
        /permission denied/
      );
    }
    const atual = await db.query<{ tipo: string; assunto: string }>("select tipo, assunto from reconfirmacao.email_sends where id = $1", [envio]);
    expect(atual.rows[0]).toEqual({ tipo: "cobranca", assunto: "RE: x - cobrança 1/3" });
  });

  it("email_sends.reservation_id é imutável, mesmo para service_role (revisão RLS item 2: a correlação da leitura depende dele)", async () => {
    const { reservaId: reservaA } = await criarReserva();
    const { reservaId: reservaB } = await criarReserva();
    const envio = await criarEnvio(reservaA, { em: "2026-12-01T10:00:00Z" });
    await esperarErro(db.query("update reconfirmacao.email_sends set reservation_id = $1 where id = $2", [reservaB, envio]), /imutável/);
  });

  it("notificação: cliente só altera lida_em; demais colunas imutáveis", async () => {
    const { reservaId } = await criarReserva();
    const n = await db.query<{ id: string }>(
      "insert into reconfirmacao.notificacoes (reservation_id, tipo, mensagem) values ($1, 'revisao_humana', 'x') returning id",
      [reservaId]
    );
    const id = n.rows[0].id;
    await esperarErro(
      comoPapel(db, "authenticated", (tx) => tx.query("update reconfirmacao.notificacoes set email_status = 'enviado' where id = $1", [id]), { sub: CONSULTOR, desfazer: true }),
      /permission denied/
    );
    const lida = await comoPapel(
      db,
      "authenticated",
      (tx) => tx.query("update reconfirmacao.notificacoes set lida_em = now() where id = $1 returning id", [id]),
      { sub: CONSULTOR, desfazer: true }
    );
    expect(lida.rows).toHaveLength(1);
  });

  it("notificação sem reserva só é aceita para falha de leitura", async () => {
    await esperarErro(db.query("insert into reconfirmacao.notificacoes (tipo, mensagem) values ('revisao_humana', 'x')"), /notificacoes_reserva_obrigatoria/);
    await db.query("insert into reconfirmacao.notificacoes (tipo, mensagem) values ('falha_leitura', 'x')");
  });

  it("Codex A2: authenticated não grava broker_sends (evidência de correlação fabricável), mas continua lendo", async () => {
    const { reservaId } = await criarReserva();
    const brokerId = randomUUID();
    await db.query("insert into reconfirmacao.brokers (id, nome, email) values ($1, $2, 'ops@broker-ficticio.invalid')", [brokerId, `Broker ${brokerId.slice(0, 6)}`]);
    // Antes do M15.1, broker_sends não tinha papel em correlação e authenticated
    // tinha INSERT irrestrito (migration 20261103130814). Hoje o critério
    // localizador_externo usa status/graph_conversation_id/internet_message_id
    // como evidência — um INSERT direto com esses campos fabricaria correlação
    // para qualquer mensagem futura que o atacante escolhesse.
    await esperarErro(
      comoPapel(
        db,
        "authenticated",
        (tx) =>
          tx.query(
            `insert into reconfirmacao.broker_sends
               (reservation_id, broker_id, destinatario, assunto, corpo_html, status, graph_conversation_id, internet_message_id, created_by)
             values ($1, $2, 'ops@broker-ficticio.invalid', 'x', 'x', 'enviado', 'conv-fabricada', '<fabricado@attacker.invalid>', $3)`,
            [reservaId, brokerId, CONSULTOR]
          ),
        { sub: CONSULTOR, desfazer: true }
      ),
      /permission denied/
    );

    const envioReal = await db.query<{ id: string }>(
      `insert into reconfirmacao.broker_sends (reservation_id, broker_id, destinatario, assunto, corpo_html, status, created_by)
       values ($1, $2, 'ops@broker-ficticio.invalid', 'x', 'x', 'enviado', $3) returning id`,
      [reservaId, brokerId, CONSULTOR]
    );
    await esperarErro(
      comoPapel(
        db,
        "authenticated",
        (tx) => tx.query("update reconfirmacao.broker_sends set internet_message_id = 'x' where id = $1", [envioReal.rows[0].id]),
        { sub: CONSULTOR, desfazer: true }
      ),
      /permission denied/
    );
    const leitura = await comoPapel(
      db,
      "authenticated",
      (tx) => tx.query("select id from reconfirmacao.broker_sends where reservation_id = $1", [reservaId]),
      { sub: CONSULTOR, desfazer: true }
    );
    expect(leitura.rows).toHaveLength(1);
  });

  it("tabelas administrativas da leitura: consultor não lê, admin lê", async () => {
    for (const t of ["leitura_falhas", "leitura_execucoes", "broker_dominios_sugeridos"]) {
      await db.query(
        t === "leitura_falhas"
          ? "insert into reconfirmacao.leitura_falhas (internet_message_id) values ($1)"
          : t === "leitura_execucoes"
            ? "insert into reconfirmacao.leitura_execucoes (modo, iniciada_em, origem) values ('incremental', now(), $1)"
            : "insert into reconfirmacao.broker_dominios_sugeridos (broker_id, dominio, internet_message_id, criterio) select id, 'sugestao.example.com', $1, 'conversa' from reconfirmacao.brokers limit 1",
        [`<${randomUUID()}>`]
      );
      const c = await comoPapel(db, "authenticated", (tx) => tx.query(`select * from reconfirmacao.${t}`), { sub: CONSULTOR, desfazer: true });
      expect(c.rows, t).toHaveLength(0);
      const a = await comoPapel(db, "authenticated", (tx) => tx.query(`select * from reconfirmacao.${t}`), { sub: ADMIN, desfazer: true });
      expect(a.rows.length, t).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Bloqueio do mecanismo antigo e integridade
// ---------------------------------------------------------------------------

describe("gravação só pela leitura centralizada (D-c) e integridade", () => {
  it("INSERT direto em hotel_replies e respostas_ambiguas é recusado mesmo para service_role/manutenção", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    await esperarErro(
      db.query(
        "insert into reconfirmacao.hotel_replies (email_send_id, internet_message_id, recebido_em, corpo_texto, metodo_interpretacao) values ($1, 'x1', now(), 'x', 'regex')",
        [envio]
      ),
      /leitura centralizada/
    );
    await esperarErro(
      comoPapel(db, "service_role", (tx) =>
        tx.query("insert into reconfirmacao.respostas_ambiguas (internet_message_id, candidatas) values ('x2', '[]')")
      , { desfazer: true }),
      /leitura centralizada/
    );
  });

  it("Codex A5 (revisão final): a escrita do leitor ANTIGO (INSERT direto via service_role, sem RPC, sem a GUC da leitura) falha mesmo que o código pré-M15.1 seja executado contra o schema migrado", async () => {
    // Antes do M15.1, `persistirInterpretacao`/`registrarResposta` (src/features/
    // hotel-replies/persist.ts, queries.ts — ver commits anteriores a 78261a9)
    // faziam exatamente isto: um INSERT direto em hotel_replies, com a
    // service_role, sem passar por nenhuma RPC e sem jamais ter ouvido falar da
    // GUC `reconfirmacao.gravacao_leitura`. O achado A5 do Codex apontava que a
    // flag `LEITURA_BLOQUEADA` só é lida pelo código NOVO — nunca presumir que o
    // binário antigo (promovido de volta por um rollback do Vercel, por
    // exemplo) a respeitaria. Por isso o bloqueio real não depende de nenhuma
    // flag de aplicação: é este trigger (`hotel_replies_exigir_gravacao_pela_
    // leitura`), que roda no banco e rejeita QUALQUER INSERT sem a GUC ligada
    // na mesma transação — independente de qual versão do código Next.js (ou
    // de qual variável de ambiente) estiver em execução no momento.
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    await esperarErro(
      comoPapel(
        db,
        "service_role",
        (tx) =>
          tx.query(
            `insert into reconfirmacao.hotel_replies
               (email_send_id, internet_message_id, recebido_em, remetente_email, assunto, corpo_texto, metodo_interpretacao)
             values ($1, '<leitor-antigo@hotel-ficticio.invalid>', now(), 'reservas@hotel-ficticio.invalid', 'Re: reconfirmação', 'x', 'regex')`,
            [envio]
          ),
        { desfazer: true }
      ),
      /leitura centralizada/
    );
    const r = await db.query<{ c: number }>(
      "select count(*)::int c from reconfirmacao.hotel_replies where internet_message_id = '<leitor-antigo@hotel-ficticio.invalid>'"
    );
    expect(r.rows[0].c).toBe(0);
  });

  it("resposta com envio correlacionado de outra reserva é recusada", async () => {
    const a = await criarReserva();
    const b = await criarReserva();
    const envioA = await criarEnvio(a.reservaId, { em: "2026-12-01T10:00:00Z" });
    const envioB = await criarEnvio(b.reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await esperarErro(
      db.query("select reconfirmacao.registrar_resposta($1, $2, $3)", [
        token,
        ADMIN,
        JSON.stringify({
          email_send_id: envioA,
          email_send_correlacionado_id: envioB,
          internet_message_id: `<${randomUUID()}>`,
          recebido_em: "2026-12-02T10:00:00Z",
          corpo_texto: "x",
          metodo_interpretacao: "regex",
        }),
      ]),
      /outra reserva/
    );
  });
});

// ---------------------------------------------------------------------------
// Lease e cursor
// ---------------------------------------------------------------------------

describe("lease com token de exclusividade (§4.1)", () => {
  it("segunda tomada com lease vigente devolve ocupado", async () => {
    await tomarLease("a");
    const r = await db.query<{ l: { situacao: string } }>("select reconfirmacao.tomar_lease_leitura('b') l");
    expect(r.rows[0].l.situacao).toBe("ocupado");
  });

  it("execução cujo lease expirou e foi tomado por outra não grava nem move o cursor", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const antigo = await tomarLease("antiga");
    const novo = await tomarLease("nova");
    expect(novo).not.toBe(antigo);
    await esperarErro(registrar(antigo, { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" }), /lease_perdido/);
    await esperarErro(db.query("select reconfirmacao.avancar_cursor_leitura($1, now(), 'z')", [antigo]), /lease_perdido/);
    const ok = await registrar(novo, { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" });
    expect(ok.situacao).toBe("registrada");
  });

  it("cursor composto só avança (nunca retrocede), desempate pela chave", async () => {
    const token = await tomarLease();
    const atual = await db.query<{ c: string; k: string }>("select cursor_recebido_em::text c, cursor_chave k from reconfirmacao.leitura_caixa");
    const t = "2030-01-01T00:00:00Z";
    expect((await db.query<{ r: boolean }>("select reconfirmacao.avancar_cursor_leitura($1, $2, 'b') r", [token, t])).rows[0].r).toBe(true);
    expect((await db.query<{ r: boolean }>("select reconfirmacao.avancar_cursor_leitura($1, $2, 'a') r", [token, t])).rows[0].r).toBe(false);
    expect((await db.query<{ r: boolean }>("select reconfirmacao.avancar_cursor_leitura($1, $2, 'c') r", [token, t])).rows[0].r).toBe(true);
    expect((await db.query<{ r: boolean }>("select reconfirmacao.avancar_cursor_leitura($1, '2029-01-01', 'z') r", [token])).rows[0].r).toBe(false);
    // restaura para não afetar outros testes
    await db.query("update reconfirmacao.leitura_caixa set cursor_recebido_em = $1::timestamptz, cursor_chave = $2", [atual.rows[0].c, atual.rows[0].k]);
  });

  it("leitura não inicializada é reportada", async () => {
    const outro = await criarBancoDeTeste();
    const r = await outro.query<{ l: { situacao: string } }>("select reconfirmacao.tomar_lease_leitura('x') l");
    expect(r.rows[0].l.situacao).toBe("nao_inicializado");
    await outro.close();
  }, 60_000);

  // Codex (achado médio): sem âncora persistida, cada tentativa de uma
  // reconciliação que nunca conclui recalculava o limite inferior da janela
  // como agora() - janela — uma mensagem perto da ponta antiga podia sair da
  // janela sem nunca ter sido decidida.
  it("marcar_reconciliacao_pendente trava no primeiro valor; registrar_reconciliacao_leitura limpa", async () => {
    const token = await tomarLease();
    const primeira = "2026-11-01T00:00:00Z";
    const segunda = "2026-11-05T00:00:00Z";
    await db.query("select reconfirmacao.marcar_reconciliacao_pendente($1, 'curta', $2)", [token, primeira]);
    const antes = await db.query<{ v: string }>("select reconciliacao_curta_pendente_desde::text v from reconfirmacao.leitura_caixa");
    expect(new Date(antes.rows[0].v).toISOString()).toBe(new Date(primeira).toISOString());

    // Uma segunda chamada, com valor diferente (próxima tentativa, janela
    // recalculada a partir de "agora"), NÃO move a âncora já travada.
    await db.query("select reconfirmacao.marcar_reconciliacao_pendente($1, 'curta', $2)", [token, segunda]);
    const ainda = await db.query<{ v: string }>("select reconciliacao_curta_pendente_desde::text v from reconfirmacao.leitura_caixa");
    expect(new Date(ainda.rows[0].v).toISOString()).toBe(new Date(primeira).toISOString());

    // Concluir (registrar_reconciliacao_leitura) limpa a âncora.
    await db.query("select reconfirmacao.registrar_reconciliacao_leitura($1, 'curta')", [token]);
    const depois = await db.query<{ v: string | null }>("select reconciliacao_curta_pendente_desde::text v from reconfirmacao.leitura_caixa");
    expect(depois.rows[0].v).toBeNull();
  });

  it("concluir só a reconciliação longa limpa a âncora longa, nunca a da curta (mailbox-run.ts limpa a curta com uma 2ª chamada separada)", async () => {
    const token = await tomarLease();
    await db.query("select reconfirmacao.marcar_reconciliacao_pendente($1, 'curta', now())", [token]);
    await db.query("select reconfirmacao.marcar_reconciliacao_pendente($1, 'longa', now())", [token]);
    await db.query("select reconfirmacao.registrar_reconciliacao_leitura($1, 'longa')", [token]);
    const r = await db.query<{ curta: string | null; longa: string | null }>(
      "select reconciliacao_curta_pendente_desde::text curta, reconciliacao_longa_pendente_desde::text longa from reconfirmacao.leitura_caixa"
    );
    expect(r.rows[0].curta).not.toBeNull();
    expect(r.rows[0].longa).toBeNull();
    // limpa para não afetar outros testes
    await db.query("update reconfirmacao.leitura_caixa set reconciliacao_curta_pendente_desde = null");
  });
});

// ---------------------------------------------------------------------------
// Registro transacional, idempotência e reencadeamento
// ---------------------------------------------------------------------------

describe("registro de resposta (§6, §7)", () => {
  it("resposta e notificação na mesma transação; repetição não duplica", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const imid = `<${randomUUID()}>`;
    const notificacao = {
      tipo: "nova_comunicacao",
      mensagem: "Nova comunicação",
      reservation_id: reservaId,
      chave: `resposta:${imid}:nova_comunicacao`,
      email: { assunto: "a", corpo: "b", destinatarios: ["consultor@empresa-ficticia.invalid"] },
    };
    const r1 = await registrar(token, { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" }, { imid, notificacao });
    expect(r1.situacao).toBe("registrada");
    expect(r1.notificacao_id).toBeTruthy();
    const r2 = await registrar(token, { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" }, { imid, notificacao });
    expect(r2.situacao).toBe("ja_registrada");
    const n = await db.query<{ c: number; s: string }>(
      "select count(*)::int c, max(email_status::text) s from reconfirmacao.notificacoes where chave_idempotencia = $1",
      [notificacao.chave]
    );
    expect(n.rows[0]).toEqual({ c: 1, s: "pendente" });
  });

  it("falha dentro da RPC desfaz resposta e notificação (atomicidade)", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const imid = `<${randomUUID()}>`;
    await esperarErro(
      registrar(
        token,
        { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" },
        { imid, notificacao: { tipo: "tipo_inexistente", mensagem: "x", reservation_id: reservaId, chave: `k:${imid}` } }
      ),
      /invalid input value for enum/
    );
    const c = await db.query<{ c: number }>("select count(*)::int c from reconfirmacao.hotel_replies where internet_message_id = $1", [imid]);
    expect(c.rows[0].c).toBe(0);
  });

  it("reencadeia só respostas do M15.1 posteriores, com valor anterior no audit_log; legado é ponto fixo", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const posterior = await registrar(token, {
      emailSendId: envio,
      recebidoEm: "2026-12-05T10:00:00Z",
      confirmada: null,
      acomodacoesDaMensagem: { itens: [] },
      confirmacoesAcomodacoes: [],
    });
    const legado = await registrar(token, { emailSendId: envio, recebidoEm: "2026-12-06T10:00:00Z" });

    // Recupera uma mensagem ANTERIOR às duas.
    await esperarErro(
      registrar(token, { emailSendId: envio, recebidoEm: "2026-12-03T10:00:00Z" }, {
        reencadeamento: [{ id: legado.id, confirmacoes_acomodacoes: null, reserva_confirmada: true, regime_alimentar_confirmado: true, pendencias: null }],
      }),
      /ponto fixo/
    );
    const antiga = await registrar(token, { emailSendId: envio, recebidoEm: "2026-12-03T10:00:00Z" }, {
      reencadeamento: [{ id: posterior.id, confirmacoes_acomodacoes: [{ situacao: "CONFIRMADA" }], reserva_confirmada: true, regime_alimentar_confirmado: true, pendencias: null }],
    });
    expect(antiga.situacao).toBe("registrada");
    const p = await db.query<{ reserva_confirmada: boolean }>("select reserva_confirmada from reconfirmacao.hotel_replies where id = $1", [posterior.id]);
    expect(p.rows[0].reserva_confirmada).toBe(true);
    const a = await db.query<{ m: { anterior: { confirmacoes_acomodacoes: unknown } } }>(
      "select metadata m from reconfirmacao.audit_log where action = 'reencadeamento_cronologico' and entity_id = $1",
      [posterior.id]
    );
    expect(a.rows[0].m.anterior.confirmacoes_acomodacoes).toEqual([]);
  });

  it("não reencadeia resposta de outra reserva nem anterior à inserida", async () => {
    const a = await criarReserva();
    const b = await criarReserva();
    const envioA = await criarEnvio(a.reservaId, { em: "2026-12-01T10:00:00Z" });
    const envioB = await criarEnvio(b.reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const deB = await registrar(token, { emailSendId: envioB, recebidoEm: "2026-12-05T10:00:00Z", acomodacoesDaMensagem: { itens: [] } });
    const itemB = { id: deB.id, confirmacoes_acomodacoes: null, reserva_confirmada: true, regime_alimentar_confirmado: null, pendencias: null };
    await esperarErro(registrar(token, { emailSendId: envioA, recebidoEm: "2026-12-03T10:00:00Z" }, { reencadeamento: [itemB] }), /outra reserva/);
    await esperarErro(registrar(token, { emailSendId: envioB, recebidoEm: "2026-12-07T10:00:00Z" }, { reencadeamento: [itemB] }), /posteriores/);
  });

  it("ambígua: registro idempotente com motivo e notificação única", async () => {
    const token = await tomarLease();
    const imid = `<${randomUUID()}>`;
    const args = [
      token,
      JSON.stringify({ internet_message_id: imid, candidatas: [{ reservation_id: "x" }], motivo: "dominio_nao_reconhecido" }),
      JSON.stringify({ tipo: "revisao_humana", mensagem: "x", reservation_id: (await criarReserva()).reservaId, chave: `ambigua:${imid}` }),
    ];
    const r1 = await db.query<{ r: { situacao: string } }>("select reconfirmacao.registrar_resposta_ambigua($1, $2, $3) r", args);
    const r2 = await db.query<{ r: { situacao: string } }>("select reconfirmacao.registrar_resposta_ambigua($1, $2, $3) r", args);
    expect([r1.rows[0].r.situacao, r2.rows[0].r.situacao]).toEqual(["registrada", "ja_registrada"]);
    const m = await db.query<{ motivo: string }>("select motivo from reconfirmacao.respostas_ambiguas where internet_message_id = $1", [imid]);
    expect(m.rows[0].motivo).toBe("dominio_nao_reconhecido");
  });
});

// ---------------------------------------------------------------------------
// Falhas de leitura (RF09) e outbox
// ---------------------------------------------------------------------------

describe("falhas de leitura e fila de e-mail", () => {
  it("3 erros esgotam e geram uma única notificação; erro permanente esgota na hora", async () => {
    const token = await tomarLease();
    const imid = `<${randomUUID()}>`;
    const notificacao = JSON.stringify({ tipo: "falha_leitura", mensagem: "Falha", chave: `falha:${imid}` });
    const situacoes: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = await db.query<{ r: { situacao: string } }>("select reconfirmacao.registrar_falha_leitura($1, $2, 3, $3) r", [
        token,
        JSON.stringify({ internet_message_id: imid, erro: "HTTP 503", etapa: "graph" }),
        notificacao,
      ]);
      situacoes.push(r.rows[0].r.situacao);
    }
    expect(situacoes).toEqual(["pendente", "pendente", "esgotada", "esgotada"]);
    const n = await db.query<{ c: number }>("select count(*)::int c from reconfirmacao.notificacoes where chave_idempotencia = $1", [`falha:${imid}`]);
    expect(n.rows[0].c).toBe(1);

    const permanente = `<${randomUUID()}>`;
    const p = await db.query<{ r: { situacao: string } }>("select reconfirmacao.registrar_falha_leitura($1, $2) r", [
      token,
      JSON.stringify({ internet_message_id: permanente, erro: "zod", permanente: true }),
    ]);
    expect(p.rows[0].r.situacao).toBe("esgotada");
  });

  it("registro bem-sucedido marca a falha como reprocessada", async () => {
    const { reservaId } = await criarReserva();
    const envio = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const imid = `<${randomUUID()}>`;
    await db.query("select reconfirmacao.registrar_falha_leitura($1, $2)", [token, JSON.stringify({ internet_message_id: imid, erro: "timeout" })]);
    await registrar(token, { emailSendId: envio, recebidoEm: "2026-12-02T10:00:00Z" }, { imid });
    const f = await db.query<{ situacao: string }>("select situacao from reconfirmacao.leitura_falhas where internet_message_id = $1", [imid]);
    expect(f.rows[0].situacao).toBe("reprocessada");
  });

  it("outbox: reivindica pendentes, retoma 'enviando' vencido e para após 3 tentativas", async () => {
    const token = await tomarLease();
    await db.query("update reconfirmacao.notificacoes set email_status = 'enviado' where email_status in ('pendente', 'enviando')");
    const chave = `teste-outbox:${randomUUID()}`;
    await db.query("select reconfirmacao.inserir_notificacao_idempotente($1, null)", [
      JSON.stringify({ tipo: "falha_leitura", mensagem: "x", chave, email: { assunto: "a", corpo: "b", destinatarios: ["x@empresa-ficticia.invalid"] } }),
    ]);
    for (let tentativa = 1; tentativa <= 3; tentativa += 1) {
      const r = await db.query<{ id: string; email_tentativas: number }>("select * from reconfirmacao.reivindicar_notificacoes_email($1, 10, 120)", [token]);
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].email_tentativas).toBe(tentativa);
      // Simula queda no meio do envio: fica 'enviando' e vence o prazo.
      await db.query("update reconfirmacao.notificacoes set email_atualizado_em = now() - interval '10 minutes' where id = $1", [r.rows[0].id]);
    }
    const r4 = await db.query("select * from reconfirmacao.reivindicar_notificacoes_email($1, 10, 120)", [token]);
    expect(r4.rows).toHaveLength(0);
    const s = await db.query<{ s: string }>("select email_status::text s from reconfirmacao.notificacoes where chave_idempotencia = $1", [chave]);
    expect(s.rows[0].s).toBe("falhou");
  });

  it("sugestão de domínio nunca altera o cadastro e acumula ocorrências", async () => {
    const brokerId = randomUUID();
    await db.query("insert into reconfirmacao.brokers (id, nome, dominios_resposta) values ($1, $2, '{broker-ficticio.example}')", [brokerId, `B ${brokerId.slice(0, 6)}`]);
    const token = await tomarLease();
    for (const imid of ["<a>", "<b>", "<b>"]) {
      await db.query("select reconfirmacao.sugerir_dominio_broker($1, $2, 'Outro-Dominio.example', $3, null, 'conversa')", [token, brokerId, imid]);
    }
    await db.query("select reconfirmacao.sugerir_dominio_broker($1, $2, 'broker-ficticio.example', '<c>', null, 'conversa')", [token, brokerId]);
    const s = await db.query<{ dominio: string; ocorrencias: number }>("select dominio, ocorrencias from reconfirmacao.broker_dominios_sugeridos where broker_id = $1", [brokerId]);
    expect(s.rows).toEqual([{ dominio: "outro-dominio.example", ocorrencias: 2 }]);
    const b = await db.query<{ d: string[] }>("select dominios_resposta d from reconfirmacao.brokers where id = $1", [brokerId]);
    expect(b.rows[0].d).toEqual(["broker-ficticio.example"]);
  });
});

describe("ações administrativas (migration 120400)", () => {
  async function criarBroker(dominios = "{}") {
    const id = randomUUID();
    await db.query("insert into reconfirmacao.brokers (id, nome, dominios_resposta) values ($1, $2, $3)", [id, `B ${id.slice(0, 6)}`, dominios]);
    return id;
  }

  it("só service_role executa; ator precisa ser admin ativo; tudo auditado", async () => {
    const brokerId = await criarBroker();
    for (const papel of ["authenticated", "anon"] as const) {
      await esperarErro(
        comoPapel(db, papel, (tx) => tx.query("select reconfirmacao.atualizar_dominios_broker($1, '{x.example}', $2)", [brokerId, ADMIN]), { sub: ADMIN }),
        /permission denied/
      );
    }
    await esperarErro(db.query("select reconfirmacao.atualizar_dominios_broker($1, '{x.example}', $2)", [brokerId, CONSULTOR]), /administrador ativo/);
    await esperarErro(db.query("select reconfirmacao.atualizar_dominios_broker($1, '{x.example}', $2)", [brokerId, INATIVO]), /administrador ativo/);

    const r = await db.query<{ d: string[] }>("select reconfirmacao.atualizar_dominios_broker($1, $2, $3) d", [
      brokerId,
      ["Broker-Ficticio.example", " broker-ficticio.example ", "", "sub.broker-ficticio.example"],
      ADMIN,
    ]);
    expect(r.rows[0].d).toEqual(["broker-ficticio.example", "sub.broker-ficticio.example"]);
    await esperarErro(db.query("select reconfirmacao.atualizar_dominios_broker($1, '{nao_e_dominio}', $2)", [brokerId, ADMIN]), /domínio inválido/);
    const a = await db.query<{ c: number }>(
      "select count(*)::int c from reconfirmacao.audit_log where action = 'broker_dominios_atualizados' and entity_id = $1",
      [brokerId]
    );
    expect(a.rows[0].c).toBe(1);
  });

  it("aprovar sugestão inclui o domínio no cadastro; descartar não; decisão é única", async () => {
    const brokerId = await criarBroker("{broker-ficticio.example}");
    const token = await tomarLease();
    await db.query("select reconfirmacao.sugerir_dominio_broker($1, $2, 'resp.example', '<s1>', null, 'conversa')", [token, brokerId]);
    await db.query("select reconfirmacao.sugerir_dominio_broker($1, $2, 'isca.example', '<s2>', null, 'cabecalho')", [token, brokerId]);
    const ids = await db.query<{ id: string; dominio: string }>("select id, dominio from reconfirmacao.broker_dominios_sugeridos where broker_id = $1", [brokerId]);
    const porDominio = Object.fromEntries(ids.rows.map((l) => [l.dominio, l.id]));

    await db.query("select reconfirmacao.decidir_dominio_sugerido($1, 'aprovado', $2)", [porDominio["resp.example"], ADMIN]);
    await db.query("select reconfirmacao.decidir_dominio_sugerido($1, 'descartado', $2)", [porDominio["isca.example"], ADMIN]);
    await esperarErro(db.query("select reconfirmacao.decidir_dominio_sugerido($1, 'aprovado', $2)", [porDominio["isca.example"], ADMIN]), /já decidida/);

    const b = await db.query<{ d: string[] }>("select dominios_resposta d from reconfirmacao.brokers where id = $1", [brokerId]);
    expect(b.rows[0].d).toEqual(["broker-ficticio.example", "resp.example"]);
    // Domínio descartado não volta a ser sugerido como pendente.
    await db.query("select reconfirmacao.sugerir_dominio_broker($1, $2, 'isca.example', '<s3>', null, 'conversa')", [token, brokerId]);
    const s = await db.query<{ situacao: string }>("select situacao from reconfirmacao.broker_dominios_sugeridos where id = $1", [porDominio["isca.example"]]);
    expect(s.rows[0].situacao).toBe("descartado");
  });

  it("falha: reprocessar reabre (zera tentativas); descartar a torna conhecida; sem id do Graph não reabre", async () => {
    const token = await tomarLease();
    const comId = `<${randomUUID()}>`;
    const semId = `<${randomUUID()}>`;
    await db.query("select reconfirmacao.registrar_falha_leitura($1, $2)", [
      token,
      JSON.stringify({ internet_message_id: comId, graph_message_id: "AAMk-ficticio", erro: "zod", permanente: true }),
    ]);
    await db.query("select reconfirmacao.registrar_falha_leitura($1, $2)", [token, JSON.stringify({ internet_message_id: semId, erro: "zod", permanente: true })]);
    const id = async (imid: string) =>
      (await db.query<{ id: string }>("select id from reconfirmacao.leitura_falhas where internet_message_id = $1", [imid])).rows[0].id;

    await db.query("select reconfirmacao.decidir_falha_leitura($1, 'reprocessar', $2)", [await id(comId), ADMIN]);
    const f = await db.query<{ situacao: string; tentativas: number; reprocessar_solicitado_em: string | null }>(
      "select situacao::text, tentativas, reprocessar_solicitado_em from reconfirmacao.leitura_falhas where internet_message_id = $1",
      [comId]
    );
    expect(f.rows[0]).toMatchObject({ situacao: "pendente", tentativas: 0 });
    expect(f.rows[0].reprocessar_solicitado_em).not.toBeNull();

    await esperarErro(db.query("select reconfirmacao.decidir_falha_leitura($1, 'reprocessar', $2)", [await id(semId), ADMIN]), /script de recuperação/);
    await db.query("select reconfirmacao.decidir_falha_leitura($1, 'descartar', $2)", [await id(semId), ADMIN]);
    await esperarErro(db.query("select reconfirmacao.decidir_falha_leitura($1, 'descartar', $2)", [await id(semId), ADMIN]), /já resolvida/);
    await esperarErro(db.query("select reconfirmacao.decidir_falha_leitura($1, 'descartar', $2)", [await id(comId), CONSULTOR]), /administrador ativo/);
  });
});

// ---------------------------------------------------------------------------
// Status com novos envios (§5.6)
// ---------------------------------------------------------------------------

describe("audit_status: âncora e resposta de status", () => {
  it("resposta ao envio inicial depois de 3 cobranças define o status (cobrança não é âncora)", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    for (const [n, dia] of [[1, "02"], [2, "03"], [3, "04"]] as const) {
      await criarEnvio(reservaId, { tipo: "cobranca", em: `2026-12-${dia}T10:00:00Z`, criadoPor: null, assunto: `RE: x - cobrança ${n}/3` });
    }
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-04T12:00:00Z", confirmada: true, regime: true });
    const s = await statusDa(reservaId);
    expect(s.status).toBe("CONFIRMADA");
    expect(s.ancora_envio_id).toBe(inicial);
  });

  it("resposta anterior a um novo pedido: status AGUARDANDO, confirmação anterior continua exibida", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    const r = await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-02T10:00:00Z", confirmada: true, regime: true });
    expect((await statusDa(reservaId)).status).toBe("CONFIRMADA");
    const novoPedido = await criarEnvio(reservaId, { tipo: "resposta_manual", em: "2026-12-03T10:00:00Z", solicitaResposta: true });
    const s = await statusDa(reservaId);
    expect(s.status).toBe("AGUARDANDO_RESPOSTA");
    expect(s.ancora_envio_id).toBe(novoPedido);
    expect(s.last_hotel_reply_id).toBe(r.id);
    expect(s.reserva_confirmada).toBe(true);
  });

  it("resposta manual sem 'aguardar nova resposta' não vira âncora; legado (NULL) vira", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-02T10:00:00Z", confirmada: true, regime: true });
    await criarEnvio(reservaId, { tipo: "resposta_manual", em: "2026-12-03T10:00:00Z", solicitaResposta: false });
    expect((await statusDa(reservaId)).status).toBe("CONFIRMADA");
    await criarEnvio(reservaId, { tipo: "resposta_manual", em: "2026-12-04T10:00:00Z", solicitaResposta: null });
    expect((await statusDa(reservaId)).status).toBe("AGUARDANDO_RESPOSTA");
  });

  it("aviso automático não define status nem aparece como última resposta", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-02T10:00:00Z", metodo: "aviso_automatico", pendencias: "Aviso automático" });
    const s = await statusDa(reservaId);
    expect(s.status).toBe("AGUARDANDO_RESPOSTA");
    expect(s.last_hotel_reply_id).toBeNull();
  });

  it("falha de entrega preserva REVISAR", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-02T10:00:00Z", metodo: "falha_entrega", pendencias: "Mensagem automática; confirmação não determinada." });
    expect((await statusDa(reservaId)).status).toBe("REVISAR");
  });

  it("status manual soberano + indicador de nova comunicação", async () => {
    const { reservaId } = await criarReserva({ statusManual: "CONFIRMADA" });
    await db.query("update reconfirmacao.reservations set auditoria_atualizada_em = '2026-12-02T00:00:00Z' where id = $1", [reservaId]);
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-01T12:00:00Z", metodo: "regex" });
    expect((await statusDa(reservaId)).nova_comunicacao_apos_status_manual).toBe(false);
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-03T12:00:00Z", metodo: "aviso_automatico" });
    expect((await statusDa(reservaId)).nova_comunicacao_apos_status_manual).toBe(false);
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-04T12:00:00Z", confirmada: false });
    const s = await statusDa(reservaId);
    expect(s.status).toBe("CONFIRMADA");
    expect(s.nova_comunicacao_apos_status_manual).toBe(true);
  });

  it("envio ao hotel com erro continua ERRO_NO_ENVIO", async () => {
    const { reservaId } = await criarReserva();
    await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z", status: "erro" });
    expect((await statusDa(reservaId)).status).toBe("ERRO_NO_ENVIO");
  });

  it("Codex A6: cobrança automática com erro NÃO sobrepõe o status — hotel foi alcançado com sucesso, cobrança é só um lembrete", async () => {
    const { reservaId } = await criarReserva();
    await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    await criarEnvio(reservaId, { tipo: "cobranca", status: "erro", em: "2026-12-02T10:00:00Z", criadoPor: null, assunto: "RE: x - cobrança 1/3" });
    expect((await statusDa(reservaId)).status).toBe("AGUARDANDO_RESPOSTA");
  });

  it("Codex A6: cobrança com erro não sobrepõe uma confirmação JÁ recebida antes dela", async () => {
    const { reservaId } = await criarReserva();
    const inicial = await criarEnvio(reservaId, { em: "2026-12-01T10:00:00Z" });
    const token = await tomarLease();
    await registrar(token, { emailSendId: inicial, recebidoEm: "2026-12-01T12:00:00Z", confirmada: true, regime: true });
    expect((await statusDa(reservaId)).status).toBe("CONFIRMADA");
    await criarEnvio(reservaId, { tipo: "cobranca", status: "erro", em: "2026-12-05T10:00:00Z", criadoPor: null, assunto: "RE: x - cobrança 1/3" });
    const s = await statusDa(reservaId);
    expect(s.status).toBe("CONFIRMADA");
    expect(s.reserva_confirmada).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Migration de dados e rollback
// ---------------------------------------------------------------------------

describe("backfill de cobranças e rollback", () => {
  const MIGRATION_VIEW = "20261210120300_reconfirmacao_m151_audit_status.sql";

  async function bancoAntesDaView() {
    const b = await criarBancoDeTeste({ ate: MIGRATION_VIEW });
    await criarUsuario(b, { id: ADMIN, role: "admin" });
    const reserva = randomUUID();
    await b.query("insert into reconfirmacao.reservations (id, localizador) values ($1, 'LOCX')", [reserva]);
    return { b, reserva };
  }

  async function inserirEnvio(b: BancoDeTeste, reserva: string, assunto: string, autor: string | null) {
    await b.query(
      "insert into reconfirmacao.email_sends (reservation_id, tipo, status, destinatario, assunto, corpo_html, created_by) values ($1, 'reenvio', 'enviado', 'a@b.invalid', $2, 'x', $3)",
      [reserva, assunto, autor]
    );
  }

  it("converte só reenvios automáticos com sufixo e audita", async () => {
    const { b, reserva } = await bancoAntesDaView();
    await inserirEnvio(b, reserva, "RE: Reconfirmação - cobrança 1/3", null);
    await inserirEnvio(b, reserva, "RE: Reconfirmación - reclamo 2/3", null);
    await inserirEnvio(b, reserva, "Reconfirmação corrigida", ADMIN);
    await b.exec(fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", MIGRATION_VIEW), "utf8"));
    const r = await b.query<{ tipo: string; c: number }>("select tipo::text, count(*)::int c from reconfirmacao.email_sends group by 1 order by 1");
    expect(r.rows).toEqual([{ tipo: "cobranca", c: 2 }, { tipo: "reenvio", c: 1 }]);
    const a = await b.query<{ c: number }>("select count(*)::int c from reconfirmacao.audit_log where action = 'reclassificacao_tipo_envio'");
    expect(a.rows[0].c).toBe(2);

    // Rollback da view aplica e mantém security_invoker.
    await b.exec(fs.readFileSync(path.resolve(__dirname, "../../../supabase/rollback/20261210120300_audit_status_pre_m151.sql"), "utf8"));
    const o = await b.query<{ o: string[] }>("select reloptions o from pg_class where oid = 'reconfirmacao.audit_status'::regclass");
    expect(o.rows[0].o).toContain("security_invoker=true");
    await b.close();
  }, 60_000);

  it("aborta se houver reenvio com autoria e sufixo inconsistentes", async () => {
    const { b, reserva } = await bancoAntesDaView();
    await inserirEnvio(b, reserva, "RE: Reconfirmação - cobrança 1/3", ADMIN);
    await expect(b.exec(fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", MIGRATION_VIEW), "utf8"))).rejects.toThrow(/inconsistentes/);
    await b.close();
  }, 60_000);
});

describe("reclassificação das respostas legadas (migration 120500)", () => {
  const MIGRATION = "20261210120500_reconfirmacao_m151_reclassificacao_legado.sql";
  const SQL = () => fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations", MIGRATION), "utf8");
  const IDS = SQL()
    .match(/\('([0-9a-f-]{36})', '(falha_entrega|aviso_automatico)'\)/g)!
    .map((t) => t.slice(2, 38));

  async function bancoComLegado(quantas: number, metodo = "ia") {
    const b = await criarBancoDeTeste({ ate: MIGRATION });
    await criarUsuario(b, { id: ADMIN, role: "admin" });
    const hotelId = randomUUID();
    const reservaId = randomUUID();
    const envioId = randomUUID();
    await b.query("insert into reconfirmacao.hotels (id, nome) values ($1, 'Hotel Ficticio Legado')", [hotelId]);
    await b.query("insert into reconfirmacao.reservations (id, localizador, hotel_id) values ($1, 'LEG001', $2)", [reservaId, hotelId]);
    await b.query(
      `insert into reconfirmacao.email_sends (id, reservation_id, tipo, status, destinatario, assunto, corpo_html, created_by)
       values ($1, $2, 'reconfirmacao_inicial', 'enviado', 'r@hotel-ficticio.invalid', 'x', '<p>x</p>', $3)`,
      [envioId, reservaId, ADMIN]
    );
    // Linhas legadas (manutenção do teste: libera a guarda de inserção).
    await b.query("select set_config('reconfirmacao.gravacao_leitura', 'on', false)");
    for (const [i, id] of IDS.slice(0, quantas).entries()) {
      await b.query(
        `insert into reconfirmacao.hotel_replies (id, email_send_id, internet_message_id, recebido_em, corpo_texto, metodo_interpretacao, pendencias)
         values ($1, $2, $3, now(), 'sintetico', $4, 'Mensagem automática; confirmação não determinada.')`,
        [id, envioId, `<legado-${i}@teste.invalid>`, metodo]
      );
    }
    return b;
  }

  it("lista completa no estado validado: reclassifica e audita; sem linhas: no-op", async () => {
    expect(IDS).toHaveLength(11);
    const b = await bancoComLegado(11);
    await b.exec(SQL());
    const r = await b.query<{ m: string; c: number }>(
      "select metodo_interpretacao::text m, count(*)::int c from reconfirmacao.hotel_replies where gerada_automaticamente group by 1 order by 1"
    );
    expect(r.rows).toEqual([
      { m: "aviso_automatico", c: 5 },
      { m: "falha_entrega", c: 6 },
    ]);
    const a = await b.query<{ c: number }>("select count(*)::int c from reconfirmacao.audit_log where action = 'reclassificacao_resposta_legada'");
    expect(a.rows[0].c).toBe(11);
    await b.close();

    const vazio = await criarBancoDeTeste({ ate: MIGRATION });
    await vazio.exec(SQL());
    await vazio.close();
  }, 60_000);

  it("lista parcial ou fora do estado validado: aborta", async () => {
    const parcial = await bancoComLegado(3);
    await expect(parcial.exec(SQL())).rejects.toThrow(/abortada/);
    await parcial.close();
    const outroMetodo = await bancoComLegado(11, "regex");
    await expect(outroMetodo.exec(SQL())).rejects.toThrow(/abortada/);
    await outroMetodo.close();
  }, 60_000);
});
