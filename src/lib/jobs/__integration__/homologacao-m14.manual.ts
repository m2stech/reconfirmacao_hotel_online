// Homologação MANUAL do M14 contra o banco Supabase real (não existe banco
// local de teste), SEM nenhum efeito colateral externo:
//
// - Microsoft Graph SIMULADO: `fetch` é interceptado; só o host do Supabase
//   passa; Graph/login da Microsoft respondem com fakes em memória; qualquer
//   outro host (OpenAI, Tavily, ...) aborta. As credenciais Graph/OpenAI/
//   Tavily são sobrescritas com valores falsos dentro do processo, antes de
//   qualquer import — mesmo uma falha do interceptador não teria token real.
// - Dados 100% sintéticos (hotel/hóspede/broker fictícios, domínio
//   `.invalid`, não roteável — PRD §7).
// - Jobs restritos às reservas sintéticas (`somenteReservationIds`) — nenhuma
//   reserva real é selecionada, cobrada ou lida.
// - Limpeza garantida em `finally` (delete das reservas cascateia
//   email_sends → hotel_replies, broker_sends, notificacoes; broker/hotéis
//   sintéticos removidos ao final) e registro em `reconfirmacao.audit_log`.
//
// Uso: npx tsx --conditions=react-server --env-file=.env src/lib/jobs/__integration__/homologacao-m14.manual.ts
// (`--conditions=react-server` resolve o pacote `server-only` para o módulo vazio.)

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
const ACTOR_ID = (process.env.CRON_SYSTEM_USER_ID ?? "").trim();
if (!SUPABASE_URL || !SERVICE_KEY || !ACTOR_ID) throw new Error("Supabase/CRON_SYSTEM_USER_ID ausentes no .env — abortando.");

// --- Neutraliza credenciais externas ANTES de qualquer import do app -------
const CAIXA_FAKE = "caixa-homologacao-m14@exemplo.invalid";
process.env.MS_GRAPH_TENANT_ID = "tenant-homologacao-fake";
process.env.MS_GRAPH_CLIENT_ID = "client-homologacao-fake";
process.env.MS_GRAPH_CLIENT_SECRET = "secret-homologacao-fake";
process.env.MS_GRAPH_AUTHORIZED_EMAIL = CAIXA_FAKE;
process.env.NOTIFICACAO_EQUIPE_EMAIL = "equipe-homologacao-m14@exemplo.invalid";
process.env.OPENAI_API_KEY = "openai-bloqueada-na-homologacao";
process.env.TAVILY_API_KEY = "tavily-bloqueada-na-homologacao";

// --- Graph simulado ---------------------------------------------------------
type MensagemFake = Record<string, unknown>;
const mensagensRecebidasFake: MensagemFake[] = [];
const chamadasGraph: { metodo: string; url: string; corpo?: unknown }[] = [];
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

  if (url.host === "login.microsoftonline.com") {
    return json({ access_token: "token-fake-homologacao", expires_in: 3599 });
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

  throw new Error(`Homologação M14: chamada externa BLOQUEADA para ${url.host}`);
}) as typeof fetch;

// --- Asserções --------------------------------------------------------------
const resultados: { caso: string; ok: boolean; detalhe?: string }[] = [];
function verificar(caso: string, condicao: boolean, detalhe?: unknown) {
  resultados.push({ caso, ok: condicao, detalhe: condicao ? undefined : JSON.stringify(detalhe) });
  console.log(`${condicao ? "OK  " : "FALHA"} ${caso}${condicao ? "" : ` — ${JSON.stringify(detalhe)}`}`);
}

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  type Database = import("@/lib/supabase/types").Database;
  const { processarLoteDeCobranca } = await import("@/features/hotel-replies/collection");
  const { processarLoteDeRespostas } = await import("@/features/hotel-replies/process-batch");
  const { enviarReconfirmacaoInicial } = await import("@/features/email-sends/send");

  const supabase = createClient<Database>(SUPABASE_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const db = () => supabase.schema("reconfirmacao");
  const sufixo = Date.now().toString(36).toUpperCase();
  const DOIS_DIAS_ATRAS = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const UM_DIA_E_MEIO_ATRAS = new Date(Date.now() - 36 * 3600 * 1000).toISOString();

  const EMAIL_CONFIRMADO = "reservas-m14@hotel-sintetico.invalid";
  const EMAIL_OBSOLETO = "antigo-m14@hotel-sintetico.invalid";
  const EMAIL_BROKER = "reservas@broker-sintetico.invalid";

  const criados = { hotelIds: [] as string[], reservationIds: [] as string[], brokerId: null as string | null };

  await db().from("audit_log").insert({
    actor_id: ACTOR_ID,
    action: "homologacao_m14_inicio",
    entity_type: "homologacao",
    entity_id: null,
    metadata: { sufixo, observacao: "Homologação M14 com dados sintéticos e Graph simulado; nenhum envio externo." },
  });

  try {
    // --- Dados sintéticos -------------------------------------------------
    const { data: hotel, error: eH } = await db()
      .from("hotels")
      .insert({ nome: `Hotel Sintético Homologação M14 ${sufixo}`, pais: "Brasil", pais_fonte: "manual", idioma: "pt", confiabilidade_contato: "confirmado" })
      .select()
      .single();
    if (eH || !hotel) throw eH;
    criados.hotelIds.push(hotel.id);
    const { data: hotelObs, error: eH2 } = await db()
      .from("hotels")
      .insert({ nome: `Hotel Sintético Só Obsoleto M14 ${sufixo}`, pais: "Brasil", pais_fonte: "manual", idioma: "pt", confiabilidade_contato: "obsoleto" })
      .select()
      .single();
    if (eH2 || !hotelObs) throw eH2;
    criados.hotelIds.push(hotelObs.id);

    const { error: eE } = await db().from("hotel_emails").insert([
      { hotel_id: hotel.id, email: EMAIL_CONFIRMADO, fonte: "manual", confiabilidade: "confirmado" },
      { hotel_id: hotel.id, email: EMAIL_OBSOLETO, fonte: "manual", confiabilidade: "obsoleto" },
      { hotel_id: hotelObs.id, email: `so-obsoleto-${sufixo.toLowerCase()}@hotel-sintetico.invalid`, fonte: "manual", confiabilidade: "obsoleto" },
    ]);
    if (eE) throw eE;

    const { data: broker, error: eB } = await db()
      .from("brokers")
      .insert({ nome: `Broker Sintético M14 ${sufixo}`, email: EMAIL_BROKER, pais: "Brasil" })
      .select()
      .single();
    if (eB || !broker) throw eB;
    criados.brokerId = broker.id;

    async function criarReserva(chave: string, hotelId: string) {
      const { data, error } = await db()
        .from("reservations")
        .insert({
          localizador: `M14${chave}${sufixo}`,
          hotel_id: hotelId,
          fornecedor: broker!.nome,
          data_checkin: "2027-01-10",
          data_checkout: "2027-01-15",
          tipo_habitacao: "Standard Duplo",
          regime_alimentar: "Café da manhã",
          hospedes: [{ nome: "Hóspede Sintético" }],
          roomlist_arquivo: "homologacao-m14-sintetico.xlsx",
          created_by: ACTOR_ID,
        })
        .select()
        .single();
      if (error || !data) throw error;
      criados.reservationIds.push(data.id);
      return data;
    }

    async function criarEnvioHotel(reserva: { id: string; localizador: string }, destinatario: string, conv: string) {
      const { data, error } = await db()
        .from("email_sends")
        .insert({
          reservation_id: reserva.id,
          tipo: "reconfirmacao_inicial",
          status: "enviado",
          destinatario,
          assunto: `Confirmação de reserva sintética ${reserva.localizador}`,
          corpo_html: "<p>sintético</p>",
          idioma: "pt",
          graph_message_id: `fake-graph-${conv}`,
          graph_conversation_id: conv,
          internet_message_id: `<${conv}@homologacao.invalid>`,
          created_by: ACTOR_ID,
          created_at: DOIS_DIAS_ATRAS,
        })
        .select()
        .single();
      if (error || !data) throw error;
      return data;
    }

    async function criarEnvioBroker(reserva: { id: string; localizador: string }, status: "enviado" | "erro", conv: string | null) {
      const { data, error } = await db()
        .from("broker_sends")
        .insert({
          reservation_id: reserva.id,
          broker_id: broker!.id,
          destinatario: EMAIL_BROKER,
          assunto: `Confirmação de reserva sintética ${reserva.localizador}`,
          corpo_html: "<p>sintético</p>",
          status,
          erro_detalhe: status === "erro" ? "falha simulada" : null,
          graph_message_id: conv ? `fake-graph-${conv}` : null,
          graph_conversation_id: conv,
          internet_message_id: conv ? `<${conv}@homologacao.invalid>` : null,
          created_by: ACTOR_ID,
          created_at: UM_DIA_E_MEIO_ATRAS,
        })
        .select()
        .single();
      if (error || !data) throw error;
      return data;
    }

    const rA = await criarReserva("A", hotel.id); // sem broker → cobrada
    await criarEnvioHotel(rA, EMAIL_CONFIRMADO, `conv-a-${sufixo}`);
    const rB = await criarReserva("B", hotel.id); // broker ok → suspensa + leitura broker
    await criarEnvioHotel(rB, EMAIL_CONFIRMADO, `conv-b-hotel-${sufixo}`);
    const brokerSendB = await criarEnvioBroker(rB, "enviado", `conv-b-broker-${sufixo}`);
    const rC = await criarReserva("C", hotel.id); // broker com erro → cobrada
    await criarEnvioHotel(rC, EMAIL_CONFIRMADO, `conv-c-${sufixo}`);
    await criarEnvioBroker(rC, "erro", null);
    const rD = await criarReserva("D", hotel.id); // broker ok + 3 cobranças → sem sla_esgotado
    await criarEnvioHotel(rD, EMAIL_CONFIRMADO, `conv-d-${sufixo}`);
    await criarEnvioBroker(rD, "enviado", `conv-d-broker-${sufixo}`);
    await db().from("reservations").update({ cobranca_tentativas: 3, cobranca_ultima_em: DOIS_DIAS_ATRAS }).eq("id", rD.id);
    const rE = await criarReserva("E", hotel.id); // destinatário obsoleto → pulada + 1 notificação
    await criarEnvioHotel(rE, EMAIL_OBSOLETO, `conv-e-${sufixo}`);
    const rF = await criarReserva("F", hotelObs.id); // sem envio, hotel só com obsoleto → EMAIL_NAO_ENCONTRADO
    const rH = await criarReserva("H", hotel.id); // leitura: resposta do hotel
    await criarEnvioHotel(rH, EMAIL_CONFIRMADO, `conv-h-${sufixo}`);
    const rI = await criarReserva("I", hotel.id); // leitura: só assunto nas duas conversas → indeterminada
    await criarEnvioHotel(rI, EMAIL_CONFIRMADO, `conv-i-hotel-${sufixo}`);
    await criarEnvioBroker(rI, "enviado", `conv-i-broker-${sufixo}`);

    // --- RF02: view ---------------------------------------------------------
    const { data: statusF } = await db().from("audit_status").select("status").eq("reservation_id", rF.id).single();
    verificar("RF02 view: hotel só com e-mail obsoleto e sem envio → EMAIL_NAO_ENCONTRADO", statusF?.status === "EMAIL_NAO_ENCONTRADO", statusF);

    // --- RF02: chokepoint de envio -----------------------------------------
    const antesGraph = chamadasGraph.length;
    const recusa = await enviarReconfirmacaoInicial(
      supabase,
      {
        id: rF.id,
        localizador: rF.localizador,
        localizadorExterno: null,
        dataCheckin: rF.data_checkin,
        dataCheckout: rF.data_checkout,
        tipoHabitacao: rF.tipo_habitacao,
        regimeAlimentar: rF.regime_alimentar,
        fornecedor: rF.fornecedor,
        hospedes: [{ nome: "Hóspede Sintético" }],
        hotelNome: hotelObs.nome,
        hotelPais: "Brasil",
        hotelId: hotelObs.id,
        destinatario: `so-obsoleto-${sufixo.toLowerCase()}@hotel-sintetico.invalid`,
      },
      ACTOR_ID
    );
    const { count: enviosF } = await db().from("email_sends").select("id", { count: "exact", head: true }).eq("reservation_id", rF.id);
    verificar(
      "RF02 chokepoint: envio para contato obsoleto recusado, sem Graph e sem email_sends",
      !recusa.sucesso && "motivo" in recusa && recusa.motivo === "contato_obsoleto" && chamadasGraph.length === antesGraph && enviosF === 0,
      { recusa, enviosF, graph: chamadasGraph.length - antesGraph }
    );

    // --- RF01/RF02: job de cobrança (2 execuções) ---------------------------
    const idsCobranca = [rA.id, rB.id, rC.id, rD.id, rE.id];
    const resumo1 = await processarLoteDeCobranca(supabase, { limiteReservas: 25, somenteReservationIds: idsCobranca });
    console.log("Resumo cobrança #1:", JSON.stringify(resumo1));
    const resumo2 = await processarLoteDeCobranca(supabase, { limiteReservas: 25, somenteReservationIds: idsCobranca });
    console.log("Resumo cobrança #2:", JSON.stringify(resumo2));

    const { data: resAll } = await db().from("reservations").select("id, cobranca_tentativas").in("id", idsCobranca);
    const tent = new Map((resAll ?? []).map((r) => [r.id, r.cobranca_tentativas]));
    const { data: reenvios } = await db().from("email_sends").select("reservation_id, tipo, destinatario").in("reservation_id", idsCobranca).eq("tipo", "reenvio");
    const reenviosPor = (id: string) => (reenvios ?? []).filter((e) => e.reservation_id === id).length;
    const { data: notifs } = await db().from("notificacoes").select("reservation_id, tipo, mensagem").in("reservation_id", idsCobranca);
    const notifsPor = (id: string, tipo: string) => (notifs ?? []).filter((n) => n.reservation_id === id && n.tipo === tipo).length;

    verificar("RF01 sem envio ao broker → cobrança 1/3 enviada (Graph simulado), tentativas = 1", reenviosPor(rA.id) === 1 && tent.get(rA.id) === 1, { reenvios: reenviosPor(rA.id), t: tent.get(rA.id) });
    verificar("RF01 envio bem-sucedido ao broker → nenhuma cobrança, tentativas inalteradas", reenviosPor(rB.id) === 0 && tent.get(rB.id) === 0, { reenvios: reenviosPor(rB.id), t: tent.get(rB.id) });
    verificar("RF01 envio ao broker com falha → cobrança enviada normalmente", reenviosPor(rC.id) === 1 && tent.get(rC.id) === 1, { reenvios: reenviosPor(rC.id), t: tent.get(rC.id) });
    verificar(
      "RF01 3 cobranças + broker → sem sla_esgotado e sem sentinela",
      notifsPor(rD.id, "sla_esgotado") === 0 && tent.get(rD.id) === 3,
      { sla: notifsPor(rD.id, "sla_esgotado"), t: tent.get(rD.id) }
    );
    verificar(
      "RF02 cobrança com destinatário obsoleto → pulada, sem incremento, notificada UMA vez em 2 execuções",
      reenviosPor(rE.id) === 0 && tent.get(rE.id) === 0 && notifsPor(rE.id, "erro_envio") === 1,
      { reenvios: reenviosPor(rE.id), t: tent.get(rE.id), notifs: notifsPor(rE.id, "erro_envio") }
    );
    verificar("RF01 resumo: suspensas por broker contabilizadas (B e D)", resumo1.suspensasPorBroker === 2, resumo1);
    const destinatariosCobranca = chamadasGraph
      .filter((c) => c.metodo === "PATCH")
      .map((c) => ((c.corpo as { toRecipients?: { emailAddress: { address: string } }[] })?.toRecipients ?? [])[0]?.emailAddress.address);
    verificar(
      "RF02 nenhuma chamada ao Graph endereçada a contato obsoleto",
      destinatariosCobranca.every((d) => d !== EMAIL_OBSOLETO),
      destinatariosCobranca
    );

    // --- RF03: leitura de respostas (Graph simulado) -------------------------
    const agoraIso = new Date().toISOString();
    mensagensRecebidasFake.push(
      {
        id: `fake-in-b-${sufixo}`,
        conversationId: `conv-b-broker-${sufixo}`,
        internetMessageId: `<in-b-${sufixo}@broker-sintetico.invalid>`,
        subject: `RE: Confirmação de reserva sintética ${rB.localizador}`,
        receivedDateTime: agoraIso,
        body: { content: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: SINT-B</p><p>Pagamento: Pago</p>" },
        bodyPreview: "Reserva confirmada: SIM",
        from: { emailAddress: { address: EMAIL_BROKER, name: "Atendimento Broker Sintético" } },
        internetMessageHeaders: [],
      },
      {
        id: `fake-in-h-${sufixo}`,
        conversationId: `conv-h-${sufixo}`,
        internetMessageId: `<in-h-${sufixo}@hotel-sintetico.invalid>`,
        subject: `RE: Confirmação de reserva sintética ${rH.localizador}`,
        receivedDateTime: agoraIso,
        body: { content: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: SINT-H</p><p>Pagamento: Pago</p>" },
        bodyPreview: "Reserva confirmada: SIM",
        from: { emailAddress: { address: "atendente.pessoal@hotel-sintetico.invalid", name: "Atendente Hotel Sintético" } },
        internetMessageHeaders: [],
      },
      {
        id: `fake-in-i-${sufixo}`,
        conversationId: `conv-helpdesk-novo-${sufixo}`,
        internetMessageId: `<in-i-${sufixo}@helpdesk.invalid>`,
        subject: `#123456 RE: Confirmação de reserva sintética ${rI.localizador}`,
        receivedDateTime: agoraIso,
        body: { content: "<p>Reserva confirmada: SIM</p><p>Numero de confirmacao: SINT-I</p><p>Pagamento: Pago</p>" },
        bodyPreview: "Reserva confirmada: SIM",
        from: { emailAddress: { address: "no-reply@helpdesk.invalid" } },
        internetMessageHeaders: [],
      }
    );

    const idsLeitura = [rB.id, rH.id, rI.id];
    const resumoLeitura = await processarLoteDeRespostas(supabase, { limiteReservas: 25, limiteChamadasIA: 1, somenteReservationIds: idsLeitura });
    console.log("Resumo leitura:", JSON.stringify(resumoLeitura));

    const { data: replies } = await db()
      .from("hotel_replies")
      .select("internet_message_id, email_send_id, remetente_email, remetente_nome, assunto, origem, broker_send_id, metodo_interpretacao, email_sends!inner(reservation_id)")
      .in("email_sends.reservation_id", idsLeitura);
    const porMsg = (sub: string) => (replies ?? []).find((r) => r.internet_message_id.includes(sub));
    const rpB = porMsg(`in-b-${sufixo}`);
    const rpH = porMsg(`in-h-${sufixo}`);
    const rpI = porMsg(`in-i-${sufixo}`);

    verificar("Leitura continua para reserva com cobrança suspensa (resposta do broker processada)", Boolean(rpB), replies);
    verificar(
      "RF03 resposta do broker: origem broker, broker_send_id, remetente/nome/assunto",
      rpB?.origem === "broker" &&
        rpB?.broker_send_id === brokerSendB.id &&
        rpB?.remetente_email === EMAIL_BROKER &&
        rpB?.remetente_nome === "Atendimento Broker Sintético" &&
        rpB?.assunto === `RE: Confirmação de reserva sintética ${rB.localizador}`,
      rpB
    );
    verificar(
      "RF03 resposta do hotel de endereço pessoal na mesma conversa: origem hotel, sem broker_send_id",
      rpH?.origem === "hotel" && rpH?.broker_send_id === null && rpH?.remetente_nome === "Atendente Hotel Sintético",
      rpH
    );
    verificar(
      "RF03 resposta só por assunto nas duas conversas, remetente de helpdesk: indeterminada, nome ausente = null",
      rpI?.origem === "indeterminada" && rpI?.remetente_nome === null && rpI?.broker_send_id === null,
      rpI
    );
    verificar("RF03 nenhuma chamada à OpenAI (regex; OpenAI bloqueada pelo interceptador)", resumoLeitura.chamadasIA === 0, resumoLeitura);

    // Dedup: segunda leitura não duplica.
    const resumoLeitura2 = await processarLoteDeRespostas(supabase, { limiteReservas: 25, limiteChamadasIA: 1, somenteReservationIds: idsLeitura });
    const { count: totalReplies } = await db()
      .from("hotel_replies")
      .select("id, email_sends!inner(reservation_id)", { count: "exact", head: true })
      .in("email_sends.reservation_id", idsLeitura);
    verificar("Dedup: segunda leitura não grava duplicata", totalReplies === 3 && resumoLeitura2.respostasProcessadas === 0, { totalReplies, resumoLeitura2 });

    // Constraint de coerência no banco.
    const { error: erroCheck } = await db()
      .from("hotel_replies")
      .insert({
        email_send_id: rpH!.email_send_id,
        internet_message_id: `<check-${sufixo}@homologacao.invalid>`,
        recebido_em: agoraIso,
        corpo_texto: "x",
        metodo_interpretacao: "regex",
        origem: "hotel",
        broker_send_id: brokerSendB.id,
      });
    verificar("Banco recusa broker_send_id com origem diferente de broker (CHECK)", erroCheck?.code === "23514", erroCheck);
  } finally {
    // --- Limpeza -------------------------------------------------------------
    console.log("Limpando dados sintéticos...");
    const erros: unknown[] = [];
    if (criados.reservationIds.length > 0) {
      // Cascata: email_sends → hotel_replies; broker_sends (SET NULL em hotel_replies.broker_send_id); notificacoes.
      const { error } = await db().from("reservations").delete().in("id", criados.reservationIds);
      if (error) erros.push(error);
    }
    if (criados.hotelIds.length > 0) {
      const { error } = await db().from("hotels").delete().in("id", criados.hotelIds);
      if (error) erros.push(error);
    }
    verificar("Limpeza: reservas sintéticas removidas (inclui cascata dupla CASCADE + SET NULL em hotel_replies)", erros.length === 0, erros);
    const { count: restantes } = await db().from("reservations").select("id", { count: "exact", head: true }).in("id", criados.reservationIds);
    verificar("Limpeza: nenhuma reserva sintética restante", restantes === 0, restantes);

    await db().from("audit_log").insert({
      actor_id: ACTOR_ID,
      action: "homologacao_m14_limpeza",
      entity_type: "homologacao",
      entity_id: null,
      metadata: {
        sufixo,
        reservas_removidas: criados.reservationIds.length,
        hoteis_removidos: criados.hotelIds.length,
        broker_sintetico_pendente_remocao: criados.brokerId,
        observacao: "service_role não tem DELETE em brokers; o broker sintético é removido via Management API (owner).",
      },
    });
    console.log(`BROKER_SINTETICO_ID=${criados.brokerId ?? ""}`);

    const falhas = resultados.filter((r) => !r.ok);
    console.log(`\n${resultados.length - falhas.length}/${resultados.length} verificações OK`);
    console.log(`Chamadas ao Graph (todas simuladas): ${chamadasGraph.length}`);
    if (falhas.length > 0) process.exitCode = 1;
  }
}

main().catch((erro) => {
  console.error(erro);
  process.exitCode = 1;
});
