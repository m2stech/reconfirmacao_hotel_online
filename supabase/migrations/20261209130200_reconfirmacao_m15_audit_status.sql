-- M15 — reconfirmacao.audit_status ganha agência, fornecedor, acomodações,
-- quartos e confirmação parcial. Partiu-se da definição VIVA
-- (pg_get_viewdef em 2026-12-09); colunas e lógica de status existentes
-- inalteradas, colunas novas só no FIM (`create or replace` preserva grants;
-- a view continua sem security_invoker — débito registrado no CHANGELOG).
-- O estado acumulado é o da resposta GRAVADA por último (created_at), que é a
-- ordem real da cadeia de acúmulo — uma mensagem antiga processada depois
-- (ex. após falha transitória) já parte do estado mais novo.
--
-- - qtd_acomodacoes: nº de registros em reservation_rooms;
-- - qtd_quartos: soma de quantidade_habitacoes; NULL se qualquer acomodação
--   tem quantidade desconhecida (legado) — nunca exibida como conhecida;
-- - confirmacao_parcial: do estado ACUMULADO mais recente da reserva
--   (`hotel_replies.confirmacoes_acomodacoes` da última resposta da reserva
--   que o tenha, em QUALQUER envio dela — não só o último envio): true quando
--   há acomodação confirmada/parcial E ainda há acomodação parcial/pendente.
--   Base da elegibilidade da leitura de respostas (pending.ts).
--
-- Rollback: supabase/rollback/20261209130200_audit_status_pre_m15.sql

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
        END) AS status,
    r.agencia,
    r.fornecedor,
    acomodacoes.qtd_acomodacoes,
    acomodacoes.qtd_quartos,
    COALESCE(( SELECT bool_or(e.value ->> 'situacao'::text = ANY (ARRAY['CONFIRMADA'::text, 'PARCIAL'::text])) AND bool_or(e.value ->> 'situacao'::text = ANY (ARRAY['PARCIAL'::text, 'PENDENTE'::text]))
           FROM jsonb_array_elements(estado_acomodacoes.confirmacoes_acomodacoes) e(value)), false) AS confirmacao_parcial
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
          ORDER BY hr.created_at DESC, hr.recebido_em DESC
         LIMIT 1) estado_acomodacoes ON true;

grant select on reconfirmacao.audit_status to authenticated;
grant select on reconfirmacao.audit_status to service_role;
