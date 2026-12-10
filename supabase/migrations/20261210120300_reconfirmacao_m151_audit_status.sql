-- M15.1 (4/5) — cobranças legadas, regra de status com novos envios e
-- segurança das views.
--
-- 1) `reenvio` automático (cobrança do M11) → `cobranca`. Critério: sem autor
--    (criado pelo job) E marcador de cobrança no assunto — formato atual
--    " - cobrança n/3" e o formato inicial "Cobrança n/3 — <localizador>"
--    (3 linhas de 28–31/10, encontradas pela própria asserção na comparação
--    com a cópia dos dados de produção). Asserção: nenhum
--    `reenvio` pode ter só uma das duas características — se tiver, aborta
--    (a recontagem esperada em produção, 64, é conferida no procedimento de
--    implantação antes de aplicar). Ids e valor anterior: audit_log.
--
-- 2) reconfirmacao.audit_status recriada a partir da definição VIVA
--    (pg_get_viewdef em 2026-12-09; rollback em
--    supabase/rollback/20261210120300_audit_status_pre_m151.sql):
--    - colunas e ordem existentes preservadas; novas só no fim;
--    - ÂNCORA = último envio ao hotel bem-sucedido que solicita nova
--      manifestação: reconfirmacao_inicial, reenvio (manual) ou
--      resposta_manual com solicita_resposta true/NULL (legado). Cobrança
--      nunca é âncora;
--    - RESPOSTA DE STATUS = resposta mais recente da reserva (qualquer envio,
--      por recebido_em), exceto aviso automático, recebida a partir da
--      âncora. Sem ela: AGUARDANDO_RESPOSTA;
--    - colunas exibidas (last_hotel_reply_*, reserva_confirmada, regime) vêm
--      da ÚLTIMA RESPOSTA RELEVANTE independentemente da âncora — um novo
--      pedido nunca apaga confirmação/HCN já recebidos (PRD M15.1 §10.3);
--    - NAO_ENVIADO / EMAIL_NAO_ENCONTRADO / ERRO_NO_ENVIO: Codex A6 — uma
--      COBRANÇA com erro não pode sobrepor uma confirmação já recebida (ex.
--      reserva CONFIRMADA virando ERRO_NO_ENVIO só porque a cobrança
--      automática seguinte falhou, mesmo com resposta_status presente).
--      Passam a usar o último envio EXCLUINDO cobrança (`status_send`);
--      `last_email_send_*` (exibição) continua pelo último de qualquer tipo;
--    - estado acumulado por acomodação ordenado por recebimento
--      (recebido_em, desempate created_at) — com o reencadeamento cronológico
--      a resposta de recebimento mais recente sempre traz o estado completo;
--    - status_manual continua soberano;
--    - security_invoker: a view passa a respeitar o RLS das tabelas base
--      (usuário inativo não lê — falha pré-existente corrigida).
--
-- 3) reconfirmacao.audit_log_detalhado: mesma falha (sem security_invoker,
--    SELECT para authenticated ⇒ qualquer autenticado lia o log restrito a
--    admin). Corrigida.

-- ============================================================================
-- 1) Cobranças legadas
-- ============================================================================

-- O ator do audit_log (NOT NULL) é resolvido ANTES do UPDATE: se houver
-- linha a alterar e nenhum admin ativo, a migration aborta em vez de alterar
-- o tipo sem conseguir registrar a auditoria (revisão supabase-rls-reviewer,
-- item 5 — o `cross join lateral` anterior descartava o INSERT em silêncio).
do $$
declare
  v_inconsistentes integer;
  v_afetados integer;
  v_ator uuid;
begin
  select count(*) into v_inconsistentes
    from reconfirmacao.email_sends
   where tipo = 'reenvio'
     and (created_by is null) <> (assunto ~* '(^|[^[:alpha:]])(cobran.a|reclamo|reminder) [1-3]/3');
  if v_inconsistentes > 0 then
    raise exception 'Backfill de cobrança abortado: % reenvio(s) com autoria e sufixo inconsistentes.', v_inconsistentes;
  end if;

  select count(*) into v_afetados
    from reconfirmacao.email_sends
   where tipo = 'reenvio'
     and created_by is null
     and assunto ~* '(^|[^[:alpha:]])(cobran.a|reclamo|reminder) [1-3]/3';

  if v_afetados > 0 then
    select id into v_ator from public.profiles where role = 'admin' and active order by created_at limit 1;
    if v_ator is null then
      raise exception 'Backfill de cobrança abortado: % linha(s) a alterar mas nenhum admin ATIVO para registrar em audit_log.', v_afetados;
    end if;

    with alterados as (
      update reconfirmacao.email_sends
         set tipo = 'cobranca'
       where tipo = 'reenvio'
         and created_by is null
         and assunto ~* '(^|[^[:alpha:]])(cobran.a|reclamo|reminder) [1-3]/3'
      returning id
    )
    insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
    select v_ator, 'reclassificacao_tipo_envio', 'email_send', a.id,
           jsonb_build_object('anterior', 'reenvio', 'novo', 'cobranca', 'migration', '20261210120300')
      from alterados a;
  end if;
end;
$$;

-- ============================================================================
-- 2) audit_status
-- ============================================================================

drop view reconfirmacao.audit_status;

create view reconfirmacao.audit_status
with (security_invoker = true)
as
SELECT r.id AS reservation_id,
    r.localizador,
    r.hotel_id,
    h.nome AS hotel_nome,
    r.data_checkin,
    r.data_checkout,
    r.cobranca_tentativas,
    r.cobranca_ultima_em,
    first_send.created_at AS first_email_send_at,
    last_send.id AS last_email_send_id,
    last_send.status AS last_email_send_status,
    last_send.created_at AS last_email_send_at,
    ultima_relevante.id AS last_hotel_reply_id,
    ultima_relevante.reserva_confirmada,
    COALESCE(r.regime_alimentar_confirmado_manual, ultima_relevante.regime_alimentar_confirmado) AS regime_alimentar_confirmado,
    ultima_relevante.recebido_em AS last_hotel_reply_at,
    r.pagamento_manual,
    r.tipo_pendencia_manual,
    r.auditoria_atualizada_em,
    r.auditoria_atualizada_por,
    COALESCE(r.status_manual::text,
        CASE
            WHEN status_send.id IS NULL AND algum_email.email IS NULL THEN 'EMAIL_NAO_ENCONTRADO'::text
            WHEN status_send.id IS NULL THEN 'NAO_ENVIADO'::text
            -- Codex A6: uma resposta relevante já recebida (resposta_status)
            -- tem precedência sobre o erro do envio mais recente SEM
            -- cobrança — uma cobrança automática com erro nunca apaga uma
            -- confirmação já registrada.
            WHEN resposta_status.id IS NULL AND status_send.status = 'erro'::reconfirmacao.email_send_status THEN 'ERRO_NO_ENVIO'::text
            WHEN resposta_status.id IS NULL THEN 'AGUARDANDO_RESPOSTA'::text
            WHEN resposta_status.reserva_confirmada IS TRUE AND resposta_status.regime_alimentar_confirmado IS TRUE THEN 'CONFIRMADA'::text
            WHEN resposta_status.reserva_confirmada IS FALSE AND resposta_status.pendencias IS NULL AND resposta_status.divergencias IS NULL THEN 'NAO_CONFIRMADA'::text
            ELSE 'REVISAR'::text
        END) AS status,
    r.agencia,
    r.fornecedor,
    acomodacoes.qtd_acomodacoes,
    acomodacoes.qtd_quartos,
    COALESCE(( SELECT bool_or((e.value ->> 'situacao'::text) = ANY (ARRAY['CONFIRMADA'::text, 'PARCIAL'::text])) AND bool_or((e.value ->> 'situacao'::text) = ANY (ARRAY['PARCIAL'::text, 'PENDENTE'::text]))
           FROM jsonb_array_elements(estado_acomodacoes.confirmacoes_acomodacoes) e(value)), false) AS confirmacao_parcial,
    ancora.id AS ancora_envio_id,
    resposta_status.id AS resposta_status_id,
    (r.status_manual IS NOT NULL AND EXISTS ( SELECT 1
           FROM reconfirmacao.hotel_replies hr
             JOIN reconfirmacao.email_sends es ON es.id = hr.email_send_id
          WHERE es.reservation_id = r.id
            AND hr.metodo_interpretacao <> 'aviso_automatico'::reconfirmacao.hotel_reply_interpretation_method
            AND hr.recebido_em > COALESCE(r.auditoria_atualizada_em, '-infinity'::timestamptz))) AS nova_comunicacao_apos_status_manual
   FROM reconfirmacao.reservations r
     LEFT JOIN reconfirmacao.hotels h ON h.id = r.hotel_id
     LEFT JOIN LATERAL ( SELECT es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
          ORDER BY es.created_at
         LIMIT 1) first_send ON true
     LEFT JOIN LATERAL ( SELECT es.id,
            es.status,
            es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
          ORDER BY es.created_at DESC
         LIMIT 1) last_send ON true
     -- Codex A6: igual a last_send, mas SEM cobrança — base da coluna
     -- `status` (NAO_ENVIADO/ERRO_NO_ENVIO); last_send (qualquer tipo)
     -- continua só para os campos de EXIBIÇÃO last_email_send_*.
     LEFT JOIN LATERAL ( SELECT es.id,
            es.status,
            es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
            AND es.tipo <> 'cobranca'::reconfirmacao.email_send_kind
          ORDER BY es.created_at DESC
         LIMIT 1) status_send ON true
     LEFT JOIN LATERAL ( SELECT es.id,
            es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
            AND es.status = 'enviado'::reconfirmacao.email_send_status
            AND (es.tipo = ANY (ARRAY['reconfirmacao_inicial'::reconfirmacao.email_send_kind, 'reenvio'::reconfirmacao.email_send_kind])
                 OR (es.tipo = 'resposta_manual'::reconfirmacao.email_send_kind AND COALESCE(es.solicita_resposta, true)))
          ORDER BY es.created_at DESC
         LIMIT 1) ancora ON true
     LEFT JOIN LATERAL ( SELECT hr.id,
            hr.recebido_em,
            hr.reserva_confirmada,
            hr.regime_alimentar_confirmado,
            hr.pendencias,
            hr.divergencias
           FROM reconfirmacao.hotel_replies hr
             JOIN reconfirmacao.email_sends es ON es.id = hr.email_send_id
          WHERE es.reservation_id = r.id
            AND hr.metodo_interpretacao <> 'aviso_automatico'::reconfirmacao.hotel_reply_interpretation_method
            AND hr.recebido_em >= COALESCE(ancora.created_at, '-infinity'::timestamptz)
          ORDER BY hr.recebido_em DESC, hr.created_at DESC
         LIMIT 1) resposta_status ON true
     LEFT JOIN LATERAL ( SELECT hr.id,
            hr.recebido_em,
            hr.reserva_confirmada,
            hr.regime_alimentar_confirmado
           FROM reconfirmacao.hotel_replies hr
             JOIN reconfirmacao.email_sends es ON es.id = hr.email_send_id
          WHERE es.reservation_id = r.id
            AND hr.metodo_interpretacao <> 'aviso_automatico'::reconfirmacao.hotel_reply_interpretation_method
          ORDER BY hr.recebido_em DESC, hr.created_at DESC
         LIMIT 1) ultima_relevante ON true
     LEFT JOIN LATERAL ( SELECT he.email
           FROM reconfirmacao.hotel_emails he
          WHERE he.hotel_id = r.hotel_id AND he.confiabilidade <> 'obsoleto'::reconfirmacao.contact_reliability
         LIMIT 1) algum_email ON true
     LEFT JOIN LATERAL ( SELECT count(*)::integer AS qtd_acomodacoes,
                CASE
                    WHEN count(*) = 0 OR bool_or(rr.quantidade_habitacoes IS NULL) THEN NULL::integer
                    ELSE sum(rr.quantidade_habitacoes)::integer
                END AS qtd_quartos
           FROM reconfirmacao.reservation_rooms rr
          WHERE rr.reservation_id = r.id) acomodacoes ON true
     LEFT JOIN LATERAL ( SELECT hr.confirmacoes_acomodacoes
           FROM reconfirmacao.hotel_replies hr
             JOIN reconfirmacao.email_sends es ON es.id = hr.email_send_id
          WHERE es.reservation_id = r.id AND hr.confirmacoes_acomodacoes IS NOT NULL
          ORDER BY hr.recebido_em DESC, hr.created_at DESC
         LIMIT 1) estado_acomodacoes ON true;

comment on view reconfirmacao.audit_status is
  'Status de auditoria por reserva (M15.1: âncora = último pedido de manifestação; status pela resposta relevante mais recente desde a âncora; campos exibidos pela resposta relevante mais recente; security_invoker).';

revoke all on reconfirmacao.audit_status from public, anon;
grant select on reconfirmacao.audit_status to authenticated;
grant select on reconfirmacao.audit_status to service_role;

-- ============================================================================
-- 3) audit_log_detalhado
-- ============================================================================

alter view reconfirmacao.audit_log_detalhado set (security_invoker = true);
