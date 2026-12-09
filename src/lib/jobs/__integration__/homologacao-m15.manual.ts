// Homologação MANUAL do M15 contra o banco Supabase real — EXECUTAR SÓ COM
// AUTORIZAÇÃO EXPLÍCITA DO RESPONSÁVEL e depois das migrations do M15
// aplicadas. Mesmo padrão do M14, sem nenhum efeito colateral externo:
//
// - Microsoft Graph e OpenAI SIMULADOS: `fetch` é interceptado; só o host do
//   Supabase passa; Graph/login da Microsoft e OpenAI respondem com fakes em
//   memória (nenhum crédito consumido); qualquer outro host (Tavily, ...)
//   aborta. Credenciais externas sobrescritas por valores falsos antes de
//   qualquer import.
// - Dados 100% sintéticos (hotel/agência/hóspede fictícios, domínio
//   `.invalid`). Nenhum hotel novo passa pelo Tavily: o hotel sintético é
//   criado antes, com o nome exato da planilha sintética.
// - Jobs restritos às reservas sintéticas (`somenteReservationIds`).
// - Testes de contorno com o JWT de um USUÁRIO DE TESTE ativo (nunca um
//   consultor real): HOMOLOGACAO_USER_EMAIL / HOMOLOGACAO_USER_PASSWORD
//   passados na linha de comando, não gravados no .env.
// - Limpeza em `finally` e registro em `reconfirmacao.audit_log`. Linhas de
//   `respostas_ambiguas` (service_role não tem DELETE) são marcadas
//   `descartada` e os ids impressos para remoção via Management API (owner).
//
// Uso:
//   HOMOLOGACAO_USER_EMAIL=... HOMOLOGACAO_USER_PASSWORD=... \
//   npx tsx --conditions=react-server --env-file=.env src/lib/jobs/__integration__/homologacao-m15.manual.ts

import vetoresNormalizacao from "@/features/reservations/normalize-vectors.json";

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
const ANON_KEY = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "").trim();
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
const ACTOR_ID = (process.env.CRON_SYSTEM_USER_ID ?? "").trim();
const USER_EMAIL = (process.env.HOMOLOGACAO_USER_EMAIL ?? "").trim();
const USER_PASSWORD = process.env.HOMOLOGACAO_USER_PASSWORD ?? "";
if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY || !ACTOR_ID) throw new Error("Supabase/CRON_SYSTEM_USER_ID ausentes no .env — abortando.");
if (!USER_EMAIL || !USER_PASSWORD) throw new Error("HOMOLOGACAO_USER_EMAIL/PASSWORD (usuário de teste) ausentes — abortando.");

// --- Neutraliza credenciais externas ANTES de qualquer import do app -------
const CAIXA_FAKE = "caixa-homologacao-m15@exemplo.invalid";
process.env.MS_GRAPH_TENANT_ID = "tenant-homologacao-fake";
process.env.MS_GRAPH_CLIENT_ID = "client-homologacao-fake";
process.env.MS_GRAPH_CLIENT_SECRET = "secret-homologacao-fake";
process.env.MS_GRAPH_AUTHORIZED_EMAIL = CAIXA_FAKE;
process.env.NOTIFICACAO_EQUIPE_EMAIL = "equipe-homologacao-m15@exemplo.invalid";
process.env.OPENAI_API_KEY = "openai-simulada-na-homologacao";
process.env.TAVILY_API_KEY = "tavily-bloqueada-na-homologacao";

// --- Graph e OpenAI simulados ------------------------------------------------
type MensagemFake = Record<string, unknown>;
const mensagensRecebidasFake: MensagemFake[] = [];
const chamadasGraph: { metodo: string; url: string; corpo?: unknown }[] = [];
const respostasOpenAIFake: unknown[] = [];
let chamadasOpenAI = 0;
let contador = 0;
const hostSupabase = new URL(SUPABASE_URL).host;
const fetchReal = globalThis.fetch;

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
}

globalThis.fetch = (async (entrada: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url);
  const metodo = (init?.method ?? "GET").toUpperCase();

  if (url.host === hostSupabase) return fetchReal(entrada, init);
  if (url.host === "login.microsoftonline.com") return json({ access_token: "token-fake-homologacao", expires_in: 3599 });

  if (url.host === "api.openai.com") {
    // Resposta canônica pré-definida pelo caso — nenhuma chamada real.
    const proxima = respostasOpenAIFake.shift();
    if (!proxima) throw new Error("OpenAI simulada: nenhuma resposta preparada para esta chamada.");
    chamadasOpenAI += 1;
    return json({ choices: [{ message: { content: JSON.stringify(proxima) } }], usage: { prompt_tokens: 0, completion_tokens: 0 } });
  }

  if (url.host === "graph.microsoft.com") {
    let corpo: unknown;
    try {
      corpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      corpo = undefined;
    }
    chamadasGraph.push({ metodo, url: url.pathname + url.search, corpo });
    const p = url.pathname;
    if (metodo === "POST" && p.endsWith("/createReply")) {
      contador += 1;
      return json(
        {
          id: `fake-draft-${contador}`,
          conversationId: `fake-conv-reply-${contador}`,
          internetMessageId: `<fake-reply-${contador}-${Date.now()}@homologacao.invalid>`,
          body: { content: "<html><body><p>citado</p></body></html>" },
        },
        201
      );
    }
    if (metodo === "PATCH") return json({}, 200);
    if (metodo === "POST" && p.endsWith("/send")) return new Response(null, { status: 202 });
    if (metodo === "POST" && /\/messages$/.test(p)) {
      contador += 1;
      return json({ id: `fake-msg-${contador}` }, 201);
    }
    if (metodo === "GET" && /\/messages\/[^/]+$/.test(p)) {
      const id = p.split("/").pop();
      return json({ id, conversationId: `fake-conv-${id}`, internetMessageId: `<fake-${id}-${Date.now()}@homologacao.invalid>` });
    }
    if (metodo === "GET" && /\/messages$/.test(p)) return json({ value: mensagensRecebidasFake });
    throw new Error(`Graph fake: rota não prevista ${metodo} ${p}`);
  }

  throw new Error(`Homologação M15: chamada externa BLOQUEADA para ${url.host}`);
}) as typeof fetch;

// --- Asserções --------------------------------------------------------------
const resultados: { caso: string; ok: boolean }[] = [];
function verificar(caso: string, condicao: boolean, detalhe?: unknown) {
  resultados.push({ caso, ok: condicao });
  // Detalhe só em falha, e só códigos/contagens — nunca dados de hóspede reais (todos aqui são sintéticos).
  console.log(`${condicao ? "OK  " : "FALHA"} ${caso}${condicao ? "" : ` — ${JSON.stringify(detalhe)}`}`);
}

function analiseIA(acomodacoes: unknown[], reservaConfirmada = "SIM") {
  return {
    reserva_confirmada: reservaConfirmada,
    regime_alimentar_confirmado: "SIM",
    numero_confirmacao_hotel: null,
    confirmacoes_multiplas: [],
    status_pagamento: "NAO_INFORMADO",
    correspondencia_reserva: "CONFIRMADA",
    divergencias: [],
    evidencias_confirmacao: ["sintético"],
    tipo_pendencia: "NENHUMA",
    pendencia: null,
    resumo_resposta: "Resposta sintética.",
    confianca: 0.9,
    acomodacoes,
  };
}

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  type Database = import("@/lib/supabase/types").Database;
  const { normalizarTexto } = await import("@/features/reservations/normalize");
  const { prepararImportacao } = await import("@/features/reservations/import-pipeline");
  const { confirmarImportacao } = await import("@/features/reservations/import-confirm");
  const { roomingListXlsx, linhaFixture } = await import("@/features/reservations/rooming-list-fixture");
  const { processarLoteDeRespostas } = await import("@/features/hotel-replies/process-batch");
  const { processarLoteDeCobranca } = await import("@/features/hotel-replies/collection");

  const opcoesCliente = { auth: { autoRefreshToken: false, persistSession: false } };
  const admin = createClient<Database>(SUPABASE_URL, SERVICE_KEY, opcoesCliente);
  const anon = createClient<Database>(SUPABASE_URL, ANON_KEY, opcoesCliente);
  const usuario = createClient<Database>(SUPABASE_URL, ANON_KEY, opcoesCliente);
  const { data: sessao, error: erroLogin } = await usuario.auth.signInWithPassword({ email: USER_EMAIL, password: USER_PASSWORD });
  if (erroLogin || !sessao.user) throw new Error("Login do usuário de teste falhou — abortando.");

  const db = () => admin.schema("reconfirmacao");
  const dbUsuario = () => usuario.schema("reconfirmacao");
  const sufixo = Date.now().toString(36).toUpperCase();
  const HOTEL_NOME = `Hotel Sintetico Homologacao M15 ${sufixo}`;
  const EMAIL_HOTEL = `reservas-m15-${sufixo.toLowerCase()}@hotel-sintetico.invalid`;
  const criados = { hotelIds: [] as string[], reservationIds: new Set<string>(), ambiguasIds: [] as string[] };

  await db().from("audit_log").insert({
    actor_id: ACTOR_ID,
    action: "homologacao_m15_inicio",
    entity_type: "homologacao",
    entity_id: null,
    metadata: { sufixo, observacao: "Homologação M15 com dados sintéticos, Graph e OpenAI simulados; nenhum envio externo." },
  });

  try {
    // --- 1. Normalização TS × SQL ------------------------------------------
    let divergencias = 0;
    for (const vetor of vetoresNormalizacao as { entrada: string | null; esperado: string | null }[]) {
      const { data } = await admin.schema("reconfirmacao").rpc("normalizar_texto", { p_valor: vetor.entrada as string });
      if (data !== vetor.esperado || normalizarTexto(vetor.entrada) !== vetor.esperado) divergencias += 1;
    }
    verificar(`Normalização: ${(vetoresNormalizacao as unknown[]).length} vetores idênticos em TS e SQL`, divergencias === 0, { divergencias });

    // --- Hotel sintético (evita Tavily) ---------------------------------------
    const { data: hotel, error: eH } = await db()
      .from("hotels")
      .insert({ nome: HOTEL_NOME, pais: "Brasil", pais_fonte: "manual", idioma: "pt", confiabilidade_contato: "confirmado" })
      .select()
      .single();
    if (eH || !hotel) throw eH;
    criados.hotelIds.push(hotel.id);
    const { error: eE } = await db().from("hotel_emails").insert({ hotel_id: hotel.id, email: EMAIL_HOTEL, fonte: "manual", confiabilidade: "confirmado" });
    if (eE) throw eE;

    const loc = (s: string) => `M15${s}${sufixo}`;
    const base = { Hotel: HOTEL_NOME, Agencia: "Agencia Sintetica A", Proveedor: "Fornecedor Sintetico", Pasajeros: "Hospede Sintetico Um (Tit.)" };
    const planilha = roomingListXlsx([
      // Reserva MULTI: 2 linhas → 2 acomodações, 3 quartos (Habs 2 + 1).
      linhaFixture({ ...base, Localizador: loc("MULTI"), "Localizador Externo": "SX-1", Habs: 2 }),
      linhaFixture({ ...base, Localizador: loc("MULTI"), "Localizador Externo": "SX-2", Habs: 1, Pasajeros: "Hospede Sintetico Dois" }),
      // Mesmo hotel+localizador, agência diferente → reserva DISTINTA (antes do M15 seria descartada).
      linhaFixture({ ...base, Localizador: loc("AMB"), Agencia: "Agencia Sintetica A" }),
      linhaFixture({ ...base, Localizador: loc("AMB"), Agencia: "Agencia Sintetica B" }),
    ]);

    // --- 2. Preview e confirm pelo mesmo pipeline ------------------------------
    const preview = await prepararImportacao(usuario, planilha);
    verificar(
      "Preview: 3 reservas novas (MULTI + 2 com mesmo localizador e agências diferentes)",
      preview.ok && preview.grupos.length === 3 && preview.grupos.every((g) => g.classificacao === "nova"),
      preview.ok ? preview.grupos.map((g) => g.classificacao) : preview
    );

    // --- 3. Concorrência: duas confirmações simultâneas do mesmo arquivo -------
    const [c1, c2] = await Promise.all([
      confirmarImportacao(usuario, { buffer: planilha, arquivoNome: "homologacao-m15.xlsx", userId: sessao.user.id }),
      confirmarImportacao(usuario, { buffer: planilha, arquivoNome: "homologacao-m15.xlsx", userId: sessao.user.id }),
    ]);
    const { data: reservasCriadas } = await db().from("reservations").select("id, localizador, agencia, identidade_versao").eq("hotel_id", hotel.id);
    for (const r of reservasCriadas ?? []) criados.reservationIds.add(r.id);
    const importadas = (c1.ok ? c1.importadas : 0) + (c2.ok ? c2.importadas : 0);
    verificar("Concorrência: 3 reservas no banco, 3 importações no total entre as duas confirmações", (reservasCriadas ?? []).length === 3 && importadas === 3, {
      reservas: reservasCriadas?.length,
      importadas,
    });
    const idsCriados = [...criados.reservationIds];
    const { count: envios } = await db().from("email_sends").select("id", { count: "exact", head: true }).in("reservation_id", idsCriados);
    verificar("Concorrência: exatamente 1 e-mail por reserva (Graph simulado)", envios === 3, { envios });

    const multi = (reservasCriadas ?? []).find((r) => r.localizador === loc("MULTI"))!;
    const { data: salas } = await db().from("reservation_rooms").select("ordem, quantidade_habitacoes, legado").eq("reservation_id", multi.id).order("ordem");
    verificar(
      "Acomodações: MULTI com 2 registros (Habs 2 e 1), não legados",
      JSON.stringify(salas?.map((s) => [s.ordem, s.quantidade_habitacoes, s.legado])) === JSON.stringify([[1, 2, false], [2, 1, false]]),
      salas
    );
    const { data: viewMulti } = await db().from("audit_status").select("qtd_acomodacoes, qtd_quartos, agencia").eq("reservation_id", multi.id).single();
    verificar("View: qtd_acomodacoes 2, qtd_quartos 3, agência", viewMulti?.qtd_acomodacoes === 2 && viewMulti?.qtd_quartos === 3 && viewMulti?.agencia === "Agencia Sintetica A", viewMulti);

    const reimport = await prepararImportacao(usuario, planilha);
    verificar("Reimportação idêntica: todas duplicadas", reimport.ok && reimport.grupos.every((g) => g.classificacao === "duplicada"), reimport.ok ? reimport.grupos.map((g) => g.classificacao) : reimport);

    // --- 4. Regra de legado -------------------------------------------------------
    const { data: legada, error: eL } = await db()
      .from("reservations")
      .insert({
        localizador: loc("LEG"),
        hotel_id: hotel.id,
        fornecedor: "Fornecedor Sintetico",
        data_checkin: "2027-01-10",
        data_checkout: "2027-01-12",
        hospedes: [{ nome: "Hospede Sintetico Legado" }],
        roomlist_arquivo: "homologacao-m15-legado.xlsx",
        created_by: ACTOR_ID,
      })
      .select()
      .single();
    if (eL || !legada) throw eL;
    criados.reservationIds.add(legada.id);
    const planilhaLegado = roomingListXlsx([linhaFixture({ ...base, Localizador: loc("LEG"), Agencia: "Agencia Qualquer" })]);
    const previewLegado = await prepararImportacao(usuario, planilhaLegado);
    verificar("Legado: mesmo hotel+localizador+datas+fornecedor → duplicada_legado", previewLegado.ok && previewLegado.grupos[0]?.classificacao === "duplicada_legado", previewLegado);
    const confirmLegado = await confirmarImportacao(usuario, { buffer: planilhaLegado, arquivoNome: "x.xlsx", userId: sessao.user.id });
    verificar("Legado: confirm não grava nem envia", confirmLegado.ok && confirmLegado.importadas === 0 && confirmLegado.enviadas === 0, confirmLegado);

    // --- 5. Contorno com o JWT do usuário de teste (todos devem falhar) ---------
    const { error: c1e } = await dbUsuario().from("reservations").insert({ localizador: loc("BYPASS"), hotel_id: hotel.id, hospedes: [], roomlist_arquivo: "x", created_by: sessao.user.id });
    verificar("Contorno: INSERT direto em reservations negado", Boolean(c1e), c1e?.code);
    const { error: c2e } = await dbUsuario()
      .from("reservation_rooms")
      .insert({ reservation_id: multi.id, ordem: 9, hospedes: [], quantidade_habitacoes: 1, legado: false });
    verificar("Contorno: INSERT em reservation_rooms negado", Boolean(c2e), c2e?.code);
    const { data: c3d, error: c3e } = await dbUsuario().from("reservation_rooms").update({ quantidade_habitacoes: 9 }).eq("reservation_id", multi.id).select();
    verificar("Contorno: UPDATE em reservation_rooms negado", Boolean(c3e) || (c3d ?? []).length === 0, c3e?.code);
    const { data: c4d, error: c4e } = await dbUsuario().from("reservation_rooms").delete().eq("reservation_id", multi.id).select();
    verificar("Contorno: DELETE em reservation_rooms negado", Boolean(c4e) || (c4d ?? []).length === 0, c4e?.code);
    const { error: c5e } = await dbUsuario().from("reservations").update({ data_checkin: "2030-01-01" } as never).eq("id", multi.id);
    verificar("Contorno: UPDATE de datas negado", Boolean(c5e), c5e?.code);
    const { error: c6e } = await dbUsuario().from("reservations").update({ assinatura_identidade: "0".repeat(64) } as never).eq("id", multi.id);
    verificar("Contorno: UPDATE de assinatura negado", Boolean(c6e), c6e?.code);
    const { error: c7e } = await dbUsuario().rpc("importar_reserva", { p_reserva: { hotel_id: hotel.id, localizador: "" }, p_acomodacoes: [] });
    verificar("Contorno: RPC com payload inválido recusada", Boolean(c7e), c7e?.code);
    const { error: c8e } = await anon.schema("reconfirmacao").rpc("importar_reserva", { p_reserva: {}, p_acomodacoes: [] });
    verificar("Contorno: RPC por anon recusada", Boolean(c8e), c8e?.code);
    const { count: salasDepois } = await db().from("reservation_rooms").select("id", { count: "exact", head: true }).eq("reservation_id", multi.id);
    verificar("Contorno: composição da reserva intacta", salasDepois === 2, salasDepois);

    // --- 6. Resposta ambígua: só assunto, duas reservas ------------------------
    const reservasAmb = (reservasCriadas ?? []).filter((r) => r.localizador === loc("AMB"));
    const { data: enviosAmb } = await db().from("email_sends").select("assunto, reservation_id").in("reservation_id", reservasAmb.map((r) => r.id));
    const assuntoAmb = enviosAmb?.[0]?.assunto ?? "";
    const agoraIso = new Date().toISOString();
    mensagensRecebidasFake.push({
      id: `fake-in-amb-${sufixo}`,
      conversationId: `conv-externa-${sufixo}`,
      internetMessageId: `<in-amb-${sufixo}@hotel-sintetico.invalid>`,
      subject: `RE: ${assuntoAmb}`,
      receivedDateTime: agoraIso,
      body: { content: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: SINT-AMB</p><p>Pagamento: Pago</p>" },
      bodyPreview: "Reserva confirmada: SIM",
      from: { emailAddress: { address: EMAIL_HOTEL, name: "Hotel Sintetico" } },
      internetMessageHeaders: [],
    });
    const idsAmb = reservasAmb.map((r) => r.id);
    const leitura1 = await processarLoteDeRespostas(admin, { limiteReservas: 25, limiteChamadasIA: 0, somenteReservationIds: idsAmb });
    if (process.env.HOMOLOGACAO_DEBUG) console.log("DEBUG leitura ambígua:", JSON.stringify(leitura1));
    const { count: repliesAmb } = await db()
      .from("hotel_replies")
      .select("id, email_sends!inner(reservation_id)", { count: "exact", head: true })
      .in("email_sends.reservation_id", idsAmb);
    const { data: ambiguas } = await db().from("respostas_ambiguas").select("id").eq("internet_message_id", `<in-amb-${sufixo}@hotel-sintetico.invalid>`);
    criados.ambiguasIds.push(...(ambiguas ?? []).map((a) => a.id));
    verificar("Ambígua: não associada a nenhuma reserva, registrada uma vez", repliesAmb === 0 && (ambiguas ?? []).length === 1 && leitura1.respostasAmbiguas === 1, {
      repliesAmb,
      ambiguas: ambiguas?.length,
      leitura1: leitura1.respostasAmbiguas,
    });
    const { count: notif1 } = await db().from("notificacoes").select("id", { count: "exact", head: true }).in("reservation_id", idsAmb);
    await processarLoteDeRespostas(admin, { limiteReservas: 25, limiteChamadasIA: 0, somenteReservationIds: idsAmb });
    const { count: notif2 } = await db().from("notificacoes").select("id", { count: "exact", head: true }).in("reservation_id", idsAmb);
    verificar("Ambígua: notificada uma única vez em duas execuções", notif1 === 1 && notif2 === 1, { notif1, notif2 });

    // --- 7. Confirmação parcial em momentos diferentes (OpenAI simulada) -------
    const { data: envioMulti } = await db().from("email_sends").select("assunto, graph_conversation_id").eq("reservation_id", multi.id).single();
    const mensagemMulti = (id: string, minutos: number) => ({
      id: `fake-in-${id}-${sufixo}`,
      conversationId: envioMulti?.graph_conversation_id,
      internetMessageId: `<in-${id}-${sufixo}@hotel-sintetico.invalid>`,
      subject: `RE: ${envioMulti?.assunto}`,
      receivedDateTime: new Date(Date.now() + minutos * 60_000).toISOString(),
      body: { content: "<p>Texto livre sintético do hotel sobre os quartos.</p>" },
      bodyPreview: "Texto livre sintético",
      from: { emailAddress: { address: EMAIL_HOTEL, name: "Hotel Sintetico" } },
      internetMessageHeaders: [],
    });
    const sim = (acomodacao: number, quartos: number | null) => ({
      acomodacao,
      reserva_confirmada: "SIM",
      regime_alimentar_confirmado: "SIM",
      quartos_confirmados: quartos,
      numeros_confirmacao: [`SINT-${acomodacao}-${quartos ?? "x"}`],
    });
    mensagensRecebidasFake.length = 0;
    mensagensRecebidasFake.push(mensagemMulti("p1", 1));
    respostasOpenAIFake.push(analiseIA([sim(1, 1), sim(2, null)]));
    const leituraP1 = await processarLoteDeRespostas(admin, { limiteReservas: 25, limiteChamadasIA: 1, somenteReservationIds: [multi.id] });
    if (process.env.HOMOLOGACAO_DEBUG) console.log("DEBUG leitura parcial 1:", JSON.stringify(leituraP1));
    const { data: vParcial } = await db().from("audit_status").select("status, confirmacao_parcial").eq("reservation_id", multi.id).single();
    verificar("Parcial: 1 de 2 quartos → REVISAR com confirmacao_parcial", vParcial?.status === "REVISAR" && vParcial?.confirmacao_parcial === true, vParcial);

    mensagensRecebidasFake.push(mensagemMulti("p2", 2));
    respostasOpenAIFake.push(analiseIA([sim(1, 2)]));
    await processarLoteDeRespostas(admin, { limiteReservas: 25, limiteChamadasIA: 1, somenteReservationIds: [multi.id] });
    const { data: vTotal } = await db().from("audit_status").select("status, confirmacao_parcial").eq("reservation_id", multi.id).single();
    verificar("Parcial: depois 2 de 2 → reserva lida de novo e sem confirmação parcial", vTotal?.confirmacao_parcial === false && vTotal?.status !== "AGUARDANDO_RESPOSTA", vTotal);
    verificar("OpenAI simulada: 2 chamadas, nenhuma real", chamadasOpenAI === 2 && respostasOpenAIFake.length === 0, { chamadasOpenAI });

    // --- 8. Cobrança cita o período ------------------------------------------------
    const [reservaCobranca] = idsAmb;
    await db()
      .from("email_sends")
      .update({ created_at: new Date(Date.now() - 48 * 3600 * 1000).toISOString() })
      .eq("reservation_id", reservaCobranca);
    const antes = chamadasGraph.length;
    await processarLoteDeCobranca(admin, { limiteReservas: 5, somenteReservationIds: [reservaCobranca] });
    const corpoCobranca = JSON.stringify(chamadasGraph.slice(antes).map((c) => c.corpo));
    verificar("Cobrança: texto cita o período (10/01/2027 a 12/01/2027)", corpoCobranca.includes("10/01/2027 a 12/01/2027"), corpoCobranca.length);
  } finally {
    console.log("Limpando dados sintéticos...");
    const erros: unknown[] = [];
    if (criados.ambiguasIds.length > 0) {
      const { error } = await db().from("respostas_ambiguas").update({ situacao: "descartada" }).in("id", criados.ambiguasIds);
      if (error) erros.push(error);
    }
    if (criados.reservationIds.size > 0) {
      const { error } = await db().from("reservations").delete().in("id", [...criados.reservationIds]);
      if (error) erros.push(error);
    }
    if (criados.hotelIds.length > 0) {
      const { error } = await db().from("hotels").delete().in("id", criados.hotelIds);
      if (error) erros.push(error);
    }
    verificar("Limpeza: reservas e hotel sintéticos removidos (cascata em reservation_rooms/envios/respostas)", erros.length === 0, erros);
    await usuario.auth.signOut();

    await db().from("audit_log").insert({
      actor_id: ACTOR_ID,
      action: "homologacao_m15_limpeza",
      entity_type: "homologacao",
      entity_id: null,
      metadata: {
        sufixo,
        reservas_removidas: criados.reservationIds.size,
        hoteis_removidos: criados.hotelIds.length,
        respostas_ambiguas_pendentes_remocao: criados.ambiguasIds,
        observacao: "service_role não tem DELETE em respostas_ambiguas; linhas marcadas 'descartada' e removidas via Management API (owner).",
      },
    });
    console.log(`RESPOSTAS_AMBIGUAS_SINTETICAS=${criados.ambiguasIds.join(",")}`);

    const falhas = resultados.filter((r) => !r.ok);
    console.log(`\n${resultados.length - falhas.length}/${resultados.length} verificações OK`);
    console.log(`Chamadas ao Graph (todas simuladas): ${chamadasGraph.length}; OpenAI (simulada): ${chamadasOpenAI}`);
    if (falhas.length > 0) process.exitCode = 1;
  }
}

main().catch((erro) => {
  console.error(erro);
  process.exitCode = 1;
});
