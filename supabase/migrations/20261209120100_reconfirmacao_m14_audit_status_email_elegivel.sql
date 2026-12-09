-- M14 (RF02) — e-mail `obsoleto` não conta como "hotel tem e-mail" na view
-- reconfirmacao.audit_status.
--
-- Antes: `algum_email` aceitava qualquer linha de hotel_emails, inclusive
-- obsoleta — hotel só com e-mails obsoletos ficava NAO_ENVIADO (o job de
-- envio em massa o pulava em todo disparo, ocupando vaga do lote) e o
-- detalhe da reserva escondia a caixa de e-mail manual. Depois: esse caso
-- passa ao status JÁ EXISTENTE `EMAIL_NAO_ENCONTRADO` (nenhum status novo).
-- Reservas com envio já registrado não mudam (a regra só vale quando
-- `last_send.id is null`).
--
-- Partiu-se da definição VIVA (pg_get_viewdef em 2026-12-09), não de uma
-- migration anterior (lição do CHANGELOG 2026-10-28). Única mudança: o filtro
-- `he.confiabilidade <> 'obsoleto'` em `algum_email`. Mesma lista de colunas
-- → `create or replace` (preserva grants; a view não usa security_invoker).
-- Rollback: supabase/rollback/20261209120100_audit_status_pre_m14.sql

create or replace view reconfirmacao.audit_status as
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
    last_reply.id AS last_hotel_reply_id,
    last_reply.reserva_confirmada,
    COALESCE(r.regime_alimentar_confirmado_manual, last_reply.regime_alimentar_confirmado) AS regime_alimentar_confirmado,
    last_reply.recebido_em AS last_hotel_reply_at,
    r.pagamento_manual,
    r.tipo_pendencia_manual,
    r.auditoria_atualizada_em,
    r.auditoria_atualizada_por,
    COALESCE(r.status_manual::text,
        CASE
            WHEN last_send.id IS NULL AND algum_email.email IS NULL THEN 'EMAIL_NAO_ENCONTRADO'::text
            WHEN last_send.id IS NULL THEN 'NAO_ENVIADO'::text
            WHEN last_send.status = 'erro'::reconfirmacao.email_send_status THEN 'ERRO_NO_ENVIO'::text
            WHEN last_reply.id IS NULL THEN 'AGUARDANDO_RESPOSTA'::text
            WHEN last_reply.reserva_confirmada IS TRUE AND last_reply.regime_alimentar_confirmado IS TRUE THEN 'CONFIRMADA'::text
            WHEN last_reply.reserva_confirmada IS FALSE AND last_reply.pendencias IS NULL AND last_reply.divergencias IS NULL THEN 'NAO_CONFIRMADA'::text
            ELSE 'REVISAR'::text
        END) AS status
   FROM reconfirmacao.reservations r
     LEFT JOIN reconfirmacao.hotels h ON h.id = r.hotel_id
     LEFT JOIN LATERAL ( SELECT es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
          ORDER BY es.created_at
         LIMIT 1) first_send ON true
     LEFT JOIN LATERAL ( SELECT es.id,
            es.reservation_id,
            es.tipo,
            es.status,
            es.destinatario,
            es.assunto,
            es.corpo_html,
            es.idioma,
            es.erro_detalhe,
            es.graph_message_id,
            es.graph_conversation_id,
            es.internet_message_id,
            es.created_by,
            es.created_at
           FROM reconfirmacao.email_sends es
          WHERE es.reservation_id = r.id
          ORDER BY es.created_at DESC
         LIMIT 1) last_send ON true
     LEFT JOIN LATERAL ( SELECT hr.id,
            hr.email_send_id,
            hr.internet_message_id,
            hr.recebido_em,
            hr.corpo_texto,
            hr.metodo_interpretacao,
            hr.reserva_confirmada,
            hr.regime_alimentar_confirmado,
            hr.numeros_confirmacao,
            hr.status_pagamento,
            hr.divergencias,
            hr.pendencias,
            hr.resumo,
            hr.confianca,
            hr.openai_tokens_input,
            hr.openai_tokens_output,
            hr.openai_custo_usd,
            hr.created_at
           FROM reconfirmacao.hotel_replies hr
          WHERE hr.email_send_id = last_send.id
          ORDER BY hr.recebido_em DESC
         LIMIT 1) last_reply ON true
     LEFT JOIN LATERAL ( SELECT he.email
           FROM reconfirmacao.hotel_emails he
          WHERE he.hotel_id = r.hotel_id
            AND he.confiabilidade <> 'obsoleto'::reconfirmacao.contact_reliability
         LIMIT 1) algum_email ON true;

grant select on reconfirmacao.audit_status to authenticated;
grant select on reconfirmacao.audit_status to service_role;
