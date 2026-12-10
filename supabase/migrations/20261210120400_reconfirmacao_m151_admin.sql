-- M15.1 — ações administrativas da leitura centralizada (PRD M15.1 §4.6, RF09).
--
-- * domínios de resposta dos brokers: só o administrador edita (o consultor
--   não tem grant de coluna em brokers.dominios_resposta — migration 120100);
-- * sugestões de domínio: aprovar (inclui no cadastro) ou descartar;
-- * falhas de leitura: reabrir para reprocessamento ou descartar.
--
-- Todas `security definer`, `search_path = ''`, execute só para service_role
-- (as rotas chamam após requireAdmin). Defesa em profundidade: cada função
-- confere que p_ator é admin ativo e grava reconfirmacao.audit_log na mesma
-- transação da alteração.

alter table reconfirmacao.leitura_falhas
  add column reprocessar_solicitado_em timestamptz,
  add column reprocessar_solicitado_por uuid references public.profiles(id);

comment on column reconfirmacao.leitura_falhas.reprocessar_solicitado_em is
  'Reabertura pelo administrador: a leitura de produção busca a mensagem pelo id no Graph (GET) e a reprocessa fora do cursor, com o mesmo lease, idempotência e orçamento.';

create index leitura_falhas_reprocessar_idx on reconfirmacao.leitura_falhas (reprocessar_solicitado_em)
  where situacao = 'pendente' and reprocessar_solicitado_em is not null;

create function reconfirmacao.exigir_admin_ativo(p_ator uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles where id = p_ator and role = 'admin' and active
  ) then
    raise exception 'ator não é administrador ativo' using errcode = '42501';
  end if;
end;
$$;

create function reconfirmacao.atualizar_dominios_broker(p_broker_id uuid, p_dominios text[], p_ator uuid)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_anteriores text[];
  v_novos text[];
begin
  perform reconfirmacao.exigir_admin_ativo(p_ator);
  select coalesce(array_agg(distinct lower(trim(d)) order by lower(trim(d))), '{}')
    into v_novos
    from unnest(coalesce(p_dominios, '{}')) as d
   where trim(d) <> '';
  if not reconfirmacao.dominios_validos(v_novos) then
    raise exception 'domínio inválido' using errcode = '22023';
  end if;

  select dominios_resposta into v_anteriores from reconfirmacao.brokers where id = p_broker_id for update;
  if not found then
    raise exception 'broker não encontrado' using errcode = 'P0002';
  end if;

  update reconfirmacao.brokers set dominios_resposta = v_novos where id = p_broker_id;

  -- Sugestão pendente de um domínio agora autorizado deixa de ser pendente.
  update reconfirmacao.broker_dominios_sugeridos
     set situacao = 'aprovado', decidido_por = p_ator, decidido_em = now()
   where broker_id = p_broker_id and situacao = 'pendente' and dominio = any (v_novos);

  insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_ator, 'broker_dominios_atualizados', 'broker', p_broker_id,
          jsonb_build_object('anteriores', to_jsonb(v_anteriores), 'novos', to_jsonb(v_novos)));
  return v_novos;
end;
$$;

create function reconfirmacao.decidir_dominio_sugerido(p_sugestao_id uuid, p_decisao text, p_ator uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v reconfirmacao.broker_dominios_sugeridos%rowtype;
begin
  perform reconfirmacao.exigir_admin_ativo(p_ator);
  if p_decisao not in ('aprovado', 'descartado') then
    raise exception 'decisão inválida' using errcode = '22023';
  end if;

  select * into v from reconfirmacao.broker_dominios_sugeridos where id = p_sugestao_id for update;
  if not found then
    raise exception 'sugestão não encontrada' using errcode = 'P0002';
  end if;
  if v.situacao <> 'pendente' then
    raise exception 'sugestão já decidida' using errcode = '22023';
  end if;

  update reconfirmacao.broker_dominios_sugeridos
     set situacao = p_decisao, decidido_por = p_ator, decidido_em = now()
   where id = p_sugestao_id;

  if p_decisao = 'aprovado' then
    update reconfirmacao.brokers
       set dominios_resposta = (
         select array_agg(distinct d order by d) from unnest(dominios_resposta || array[v.dominio]) as d
       )
     where id = v.broker_id;
  end if;

  insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_ator, 'broker_dominio_sugerido_decidido', 'broker', v.broker_id,
          jsonb_build_object('sugestao_id', v.id, 'dominio', v.dominio, 'decisao', p_decisao,
                             'ocorrencias', v.ocorrencias, 'criterio', v.criterio));
end;
$$;

create function reconfirmacao.decidir_falha_leitura(p_falha_id uuid, p_decisao text, p_ator uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v reconfirmacao.leitura_falhas%rowtype;
begin
  perform reconfirmacao.exigir_admin_ativo(p_ator);
  if p_decisao not in ('reprocessar', 'descartar') then
    raise exception 'decisão inválida' using errcode = '22023';
  end if;

  select * into v from reconfirmacao.leitura_falhas where id = p_falha_id for update;
  if not found then
    raise exception 'falha não encontrada' using errcode = 'P0002';
  end if;
  if v.situacao not in ('pendente', 'esgotada') then
    raise exception 'falha já resolvida' using errcode = '22023';
  end if;

  if p_decisao = 'reprocessar' then
    if v.graph_message_id is null then
      raise exception 'falha sem id do Graph: reprocessar pelo script de recuperação' using errcode = '22023';
    end if;
    update reconfirmacao.leitura_falhas
       set situacao = 'pendente', tentativas = 0,
           reprocessar_solicitado_em = now(), reprocessar_solicitado_por = p_ator
     where id = p_falha_id;
  else
    update reconfirmacao.leitura_falhas set situacao = 'descartada' where id = p_falha_id;
  end if;

  insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (p_ator, 'leitura_falha_decidida', 'leitura_falha', v.id,
          jsonb_build_object('decisao', p_decisao, 'situacao_anterior', v.situacao,
                             'tentativas_anteriores', v.tentativas, 'etapa', v.etapa));
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'reconfirmacao.exigir_admin_ativo(uuid)',
    'reconfirmacao.atualizar_dominios_broker(uuid, text[], uuid)',
    'reconfirmacao.decidir_dominio_sugerido(uuid, text, uuid)',
    'reconfirmacao.decidir_falha_leitura(uuid, text, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- Seed dos domínios de resposta validados no diagnóstico (PRD M15.1 §4.6):
-- a Expedia responde de expediagroup.com, diferente do domínio que recebe os
-- pedidos (chat.expediapartnersolutions.com). Hotelbeds e HotelDo respondem do
-- mesmo domínio do cadastro (já autorizado implicitamente) — registrado aqui
-- para ficar explícito. Por nome exato: em ambiente sem esses brokers, no-op.
update reconfirmacao.brokers b
   set dominios_resposta = (
     select array_agg(distinct d order by d) from unnest(b.dominios_resposta || s.dominios) as d
   )
  from (values
    ('Expedia Group Partner Solutions', array['expediagroup.com']),
    ('Hotelbeds Hoteis', array['hotelbeds.com']),
    ('HotelDo', array['hoteldo.com'])
  ) as s(nome, dominios)
 where b.nome = s.nome;
