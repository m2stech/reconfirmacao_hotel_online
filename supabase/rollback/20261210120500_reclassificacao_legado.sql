-- Rollback da migration 20261210120500 (reclassificação das respostas legadas).
-- Só com aprovação. Restaura método e gerada_automaticamente a partir do
-- audit_log gravado pela própria migration. Não apaga o registro de auditoria.
--
-- Só restaura linhas cujo método ATUAL ainda é o que a migration gravou
-- (`metodo_novo`): se algo reinterpretou a linha depois (ex.: recuperação
-- histórica, §10), essa mudança posterior não é sobrescrita (revisão
-- supabase-rls-reviewer, item 16). O próprio rollback também é auditado.

with restauradas as (
  update reconfirmacao.hotel_replies hr
     set metodo_interpretacao = (al.metadata ->> 'metodo_anterior')::reconfirmacao.hotel_reply_interpretation_method,
         gerada_automaticamente = coalesce((al.metadata ->> 'gerada_automaticamente_anterior')::boolean, false)
    from reconfirmacao.audit_log al
   where al.action = 'reclassificacao_resposta_legada'
     and al.metadata ->> 'migration' = '20261210120500'
     and al.entity_id = hr.id
     and hr.metodo_interpretacao = (al.metadata ->> 'metodo_novo')::reconfirmacao.hotel_reply_interpretation_method
  returning hr.id, al.metadata ->> 'metodo_anterior' as metodo_restaurado
)
insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
select al.actor_id, 'rollback_reclassificacao_resposta_legada', 'hotel_reply', r.id,
       jsonb_build_object('metodo_restaurado', r.metodo_restaurado, 'rollback_de', '20261210120500')
  from restauradas r
  join reconfirmacao.audit_log al on al.action = 'reclassificacao_resposta_legada' and al.entity_id = r.id and al.metadata ->> 'migration' = '20261210120500';
