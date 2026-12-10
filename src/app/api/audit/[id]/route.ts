import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { STATUS_AUDITORIA, validarStatusManual, type StatusAuditoria } from "@/features/audit/status";
import { buscarBrokerPorNome } from "@/features/brokers/queries";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const { data: reserva, error: erroReserva } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .select("*, hotels(nome, pais, idioma), reservation_rooms(*)")
    .eq("id", id)
    .single();

  if (erroReserva || !reserva) {
    return NextResponse.json({ ok: false, erro: "Reserva não encontrada." }, { status: 404 });
  }

  const { data: envios, error: erroEnvios } = await supabase
    .schema("reconfirmacao")
    .from("email_sends")
    // M15.1 (migration 20261210120100) adicionou email_send_correlacionado_id,
    // uma segunda FK de hotel_replies para email_sends — sem o nome explícito
    // da constraint, o embed fica ambíguo (PGRST201) e o PostgREST recusa a
    // query inteira. O histórico da UI sempre foi pelo envio original
    // (email_send_id), não pelo envio correlacionado (conceito novo do M15.1).
    .select("*, hotel_replies!hotel_replies_email_send_id_fkey(*)")
    .eq("reservation_id", id)
    .order("created_at", { ascending: true });

  if (erroEnvios) {
    console.error("Falha ao buscar histórico de email_sends para reserva", id, erroEnvios);
  }

  const { data: enviosBroker, error: erroEnviosBroker } = await supabase
    .schema("reconfirmacao")
    .from("broker_sends")
    .select("*, brokers(nome, email, pais)")
    .eq("reservation_id", id)
    .order("created_at", { ascending: true });

  if (erroEnviosBroker) {
    console.error("Falha ao buscar histórico de broker_sends para reserva", id, erroEnviosBroker);
  }

  // M16 (PRD §7.5/RF04): sem isto, uma falha de consulta virava `[]` e o
  // histórico completo do PDF ficava indistinguível de "nenhuma comunicação" —
  // o client precisa saber que os dados estão incompletos para recusar a
  // exportação em vez de gerar um PDF com histórico aparentemente vazio.
  const comunicacoesIncompletas = Boolean(erroEnvios || erroEnviosBroker);

  // Qualquer e-mail (confirmado ou sugerido pelo Tavily) já dispara o envio
  // automático — ver migration 20261026140000. "Sem e-mail" significa
  // nenhuma linha *não obsoleta* em hotel_emails (M14 RF02 — obsoleto nunca
  // é destinatário, então não conta como e-mail disponível).
  let temEmailDisponivel = false;
  if (reserva.hotel_id) {
    const { count } = await supabase
      .schema("reconfirmacao")
      .from("hotel_emails")
      .select("id", { count: "exact", head: true })
      .eq("hotel_id", reserva.hotel_id)
      .neq("confiabilidade", "obsoleto");
    temEmailDisponivel = (count ?? 0) > 0;
  }

  const broker = reserva.fornecedor ? await buscarBrokerPorNome(supabase, reserva.fornecedor) : null;

  // M15/M15.1: estado acumulado MAIS RECENTE das confirmações por acomodação —
  // da última resposta da reserva que o tenha, em qualquer envio, pela ordem de
  // RECEBIMENTO (desempate pela gravação), mesma regra da view audit_status e do
  // reencadeamento cronológico: uma resposta antiga recuperada nunca vira a ponta.
  const respostasComEstado = (envios ?? [])
    .flatMap((envio) => (envio.hotel_replies ?? []) as { created_at: string; recebido_em: string; confirmacoes_acomodacoes: unknown }[])
    .filter((resposta) => resposta.confirmacoes_acomodacoes !== null && resposta.confirmacoes_acomodacoes !== undefined)
    .sort((a, b) => b.recebido_em.localeCompare(a.recebido_em) || b.created_at.localeCompare(a.created_at));
  const estadoAcomodacoes = respostasComEstado[0]?.confirmacoes_acomodacoes ?? null;
  const acomodacoes = ((reserva.reservation_rooms ?? []) as { ordem: number }[]).sort((a, b) => a.ordem - b.ordem);

  // M15.1: indicador de comunicação recebida depois de um status manual.
  // M16: também expõe o status calculado (`status`) — já consolidado pela
  // view, nunca recalculado pelo exportador de PDF (PRD §5 "não realizar
  // novas interpretações ou cálculos de status exclusivamente para a
  // exportação").
  const { data: auditoria } = await supabase
    .schema("reconfirmacao")
    .from("audit_status")
    .select("nova_comunicacao_apos_status_manual, status")
    .eq("reservation_id", id)
    .maybeSingle();

  // M16 RF09.2: identificação de quem exporta vem do perfil compartilhado
  // (public.profiles), nunca de um novo endpoint client-side.
  const { data: perfil } = await supabase.from("profiles").select("full_name, email").eq("id", user.id).single();
  const usuarioResponsavel = perfil?.full_name ?? perfil?.email ?? user.email ?? "—";

  return NextResponse.json({
    ok: true,
    novaComunicacaoAposStatusManual: auditoria?.nova_comunicacao_apos_status_manual === true,
    statusAtual: auditoria?.status ?? null,
    usuarioResponsavel,
    comunicacoesIncompletas,
    reserva: { ...reserva, reservation_rooms: acomodacoes },
    estadoAcomodacoes,
    envios: envios ?? [],
    enviosBroker: enviosBroker ?? [],
    broker,
    temEmailDisponivel,
  });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, erro: "Não autenticado." }, { status: 401 });
  }

  const corpo = await request.json();
  const statusManual: StatusAuditoria | null = corpo.statusManual ?? null;
  const regimeAlimentarConfirmadoManual: boolean | null = corpo.regimeAlimentarConfirmadoManual ?? null;
  const pagamentoManual: string | null = corpo.pagamentoManual ?? null;
  const tipoPendenciaManual: string | null = corpo.tipoPendenciaManual ?? null;

  if (statusManual !== null && !STATUS_AUDITORIA.includes(statusManual)) {
    return NextResponse.json({ ok: false, erro: "Status inválido." }, { status: 400 });
  }

  const erroValidacao = validarStatusManual(statusManual, regimeAlimentarConfirmadoManual);
  if (erroValidacao) {
    return NextResponse.json({ ok: false, erro: erroValidacao }, { status: 422 });
  }

  const { data: reservaAnterior } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .select("localizador")
    .eq("id", id)
    .single();

  if (!reservaAnterior) {
    return NextResponse.json({ ok: false, erro: "Reserva não encontrada." }, { status: 404 });
  }

  const { error } = await supabase
    .schema("reconfirmacao")
    .from("reservations")
    .update({
      status_manual: statusManual,
      regime_alimentar_confirmado_manual: regimeAlimentarConfirmadoManual,
      pagamento_manual: pagamentoManual,
      tipo_pendencia_manual: tipoPendenciaManual,
      auditoria_atualizada_em: new Date().toISOString(),
      auditoria_atualizada_por: user.id,
    })
    .eq("id", id);

  if (error) {
    return NextResponse.json({ ok: false, erro: "Falha ao salvar auditoria." }, { status: 500 });
  }

  // audit_log não tem policy de INSERT para o client (CLAUDE.md "Banco de
  // dados"): todo insert é feito com a service role no backend.
  const supabaseServiceRole = createServiceRoleClient();
  await supabaseServiceRole.schema("reconfirmacao").from("audit_log").insert({
    actor_id: user.id,
    action: "audit_status_updated",
    entity_type: "reservation",
    entity_id: id,
    metadata: {
      localizador: reservaAnterior.localizador,
      status_manual: statusManual,
      regime_alimentar_confirmado_manual: regimeAlimentarConfirmadoManual,
      pagamento_manual: pagamentoManual,
      tipo_pendencia_manual: tipoPendenciaManual,
    },
  });

  return NextResponse.json({ ok: true });
}
