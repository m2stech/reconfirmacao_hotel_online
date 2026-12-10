-- M15.1 — reclassificação das respostas legadas "Mensagem automática"
-- (PRD M15.1 RF02 §4.4; ponto de atenção 3 da autorização de 09/12/2026).
--
-- Lista EXPLÍCITA, validada em 09/12/2026 pelo classificador
-- (src/features/hotel-replies/message-classifier.ts) sobre os cabeçalhos e o
-- corpo da mensagem original no Graph (somente GET) — ver relatório final do
-- M15.1. Só avisos e devoluções COMPROVADOS mudam de método:
--   * falha_entrega (6): devolução — continua contando para o status como
--     antes (REVISAR), só passa a ser identificada;
--   * aviso_automatico (5): deixa de contar para o status (as 5 reservas
--     afetadas têm status manual, que continua soberano).
-- As 2 classificadas como "relevante" (b26de27b, d671c9b6) NÃO mudam aqui:
-- vão para a lista de reinterpretação da recuperação histórica.
--
-- Nenhum campo de CONTEÚDO muda (resumo, pendências, confirmação, acúmulo) —
-- só o método e `gerada_automaticamente` (marca a mensagem como automática,
-- coerente com a nova classificação; estava false por ser anterior ao
-- classificador do M15.1). Valor anterior de cada linha em audit_log
-- (reclassificacao_resposta_legada).
--
-- Em ambiente sem essas linhas (local/teste), não faz nada. Se ALGUMA existir
-- fora do estado validado (método 'ia' + pendência "Mensagem automática"),
-- aborta tudo.

create temporary table m151_reclassificacao (id uuid primary key, metodo reconfirmacao.hotel_reply_interpretation_method);

insert into m151_reclassificacao (id, metodo) values
  ('d47d0808-e9a9-4328-bad2-e3bfc63853d2', 'falha_entrega'),
  ('8dbaabda-6ec8-480b-8c4f-7bdf28531700', 'falha_entrega'),
  ('f7c138f8-c014-4fbc-a104-f9dd1a21cb6d', 'falha_entrega'),
  ('12e93600-36a3-4416-8c68-ac8f9f92b54e', 'falha_entrega'),
  ('3669a69c-059b-4307-ab7c-27b8247dfcd7', 'falha_entrega'),
  ('ca70f05b-52d5-4f61-b3e6-287e5711ddcd', 'falha_entrega'),
  ('ac70943b-b525-4706-9eb0-53bba63280c1', 'aviso_automatico'),
  ('67f501e4-ba20-494d-9820-ef7989a71971', 'aviso_automatico'),
  ('73ed222c-3141-4018-8edd-ced02dad9ebd', 'aviso_automatico'),
  ('f4e5a694-cc40-4eb6-9bdd-54d50201f8cc', 'aviso_automatico'),
  ('84b7dc60-5825-4b5c-9c87-490524751303', 'aviso_automatico');

do $$
declare
  v_existentes integer;
  v_validas integer;
begin
  select count(*), count(*) filter (where hr.metodo_interpretacao = 'ia' and hr.pendencias like 'Mensagem automática%')
    into v_existentes, v_validas
    from reconfirmacao.hotel_replies hr
    join m151_reclassificacao r on r.id = hr.id;
  if v_existentes not in (0, 11) or v_validas <> v_existentes then
    raise exception 'Reclassificação legada abortada: % de 11 linhas encontradas, % no estado validado.', v_existentes, v_validas;
  end if;
end;
$$;

-- Ator resolvido ANTES do UPDATE: com linhas a alterar e sem admin ativo,
-- aborta em vez de reclassificar sem conseguir auditar (mesmo ajuste da
-- migration 20261210120300, revisão supabase-rls-reviewer item 5).
do $$
declare
  v_ator uuid;
  v_afetados integer;
begin
  -- Linhas REALMENTE existentes em hotel_replies (não o tamanho da lista
  -- estática): a asserção acima já garante que é 0 ou 11.
  select count(*) into v_afetados
    from reconfirmacao.hotel_replies hr
    join m151_reclassificacao r on r.id = hr.id;
  if v_afetados > 0 then
    select id into v_ator from public.profiles where role = 'admin' and active order by created_at limit 1;
    if v_ator is null then
      raise exception 'Reclassificação legada abortada: % linha(s) a alterar mas nenhum admin ATIVO para registrar em audit_log.', v_afetados;
    end if;

    with anteriores as (
      select hr.id, hr.metodo_interpretacao as metodo_anterior, hr.gerada_automaticamente as gerada_anterior, r.metodo as metodo_novo
        from reconfirmacao.hotel_replies hr
        join m151_reclassificacao r on r.id = hr.id
    ),
    alterados as (
      update reconfirmacao.hotel_replies hr
         set metodo_interpretacao = a.metodo_novo,
             gerada_automaticamente = true
        from anteriores a
       where hr.id = a.id
      returning hr.id
    )
    insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
    select v_ator, 'reclassificacao_resposta_legada', 'hotel_reply', a.id,
           jsonb_build_object('metodo_anterior', a.metodo_anterior, 'gerada_automaticamente_anterior', a.gerada_anterior,
                              'metodo_novo', a.metodo_novo, 'migration', '20261210120500')
      from anteriores a
      join alterados x on x.id = a.id;
  end if;
end;
$$;

drop table m151_reclassificacao;
