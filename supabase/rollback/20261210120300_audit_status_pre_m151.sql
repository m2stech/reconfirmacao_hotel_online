-- Rollback do M15.1 (20261210120300): definição VIVA de
-- reconfirmacao.audit_status antes do M15.1 (pg_get_viewdef em 2026-12-09,
-- idêntica à do M15), com UMA diferença deliberada: mantém
-- security_invoker = true (a correção de segurança não é revertida — sem
-- ela, usuário inativo volta a ler a view).
--
-- Compatibilidade com dados do M15.1 (decisão D-c):
-- - `cobranca`: a view antiga não filtra por tipo (último envio de qualquer
--   tipo), então cobrança se comporta como o antigo `reenvio` automático;
-- - `aviso_automatico` / `falha_entrega`: a view antiga não filtra método;
--   a linha gravada tem pendência preenchida ⇒ REVISAR, como a antiga
--   "Mensagem automática";
-- - a leitura antiga NÃO volta a gravar: o trigger
--   `exigir_gravacao_pela_leitura` (migration 20261210120100) permanece e
--   recusa INSERT fora das RPCs. Não remova esse trigger num rollback de
--   código: o mecanismo antigo perde/associa mensagens indevidamente.
--
-- Para aplicar: executar este arquivo inteiro (transação explícita).

begin;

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
   COALESCE(( SELECT bool_or((e.value ->> 'situacao'::text) = ANY (ARRAY['CONFIRMADA'::text, 'PARCIAL'::text])) AND bool_or((e.value ->> 'situacao'::text) = ANY (ARRAY['PARCIAL'::text, 'PENDENTE'::text]))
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

revoke all on reconfirmacao.audit_status from public, anon;
grant select on reconfirmacao.audit_status to authenticated;
grant select on reconfirmacao.audit_status to service_role;

-- OPCIONAL (só com aprovação): devolver as cobranças legadas a `reenvio`,
-- pela lista registrada no audit_log pela migration (cobranças criadas
-- depois do M15.1 permanecem `cobranca`).
-- update reconfirmacao.email_sends es
--    set tipo = 'reenvio'
--  where es.tipo = 'cobranca'
--    and es.id in (select entity_id from reconfirmacao.audit_log
--                   where action = 'reclassificacao_tipo_envio'
--                     and metadata ->> 'migration' = '20261210120300');

commit;
