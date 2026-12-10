-- M15.1 (3/5) — RPCs da leitura centralizada.
--
-- Todas: security definer, search_path vazio, execução só por service_role.
-- Toda RPC que grava estado da leitura confere o token de exclusividade
-- (lease) DENTRO da própria transação (`exigir_lease`, que trava a linha do
-- cursor em modo compartilhado): uma execução cujo lease expirou e foi
-- tomado por outra não consegue gravar resposta, falha, notificação nem
-- mover o cursor — a tomada do lease (UPDATE) espera a transação em curso.

-- ============================================================================
-- Lease e cursor
-- ============================================================================

create function reconfirmacao.exigir_lease(p_token uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1
    from reconfirmacao.leitura_caixa
   where contexto = 'producao'
     and lease_token = p_token
     and lease_ate > clock_timestamp()
     for share;
  if not found then
    raise exception 'lease_perdido' using errcode = 'P0001', hint = 'Outra execução detém a leitura ou o lease expirou.';
  end if;
  -- Libera o INSERT em hotel_replies/respostas_ambiguas nesta transação.
  perform set_config('reconfirmacao.gravacao_leitura', 'on', true);
end;
$$;

create function reconfirmacao.inicializar_leitura_caixa(p_cursor timestamptz, p_inicio_processamento timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_cursor is null or p_inicio_processamento is null then
    raise exception 'Cursor e início do processamento automático são obrigatórios.';
  end if;
  insert into reconfirmacao.leitura_caixa (contexto, cursor_recebido_em, cursor_chave, inicio_processamento_automatico)
  values ('producao', p_cursor, '', p_inicio_processamento)
  on conflict (contexto) do nothing;
  return found;
end;
$$;

-- Devolve {situacao: concedido|ocupado|nao_inicializado, token, cursor…}.
create function reconfirmacao.tomar_lease_leitura(p_origem text, p_duracao_segundos integer default 90)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v reconfirmacao.leitura_caixa;
begin
  if p_duracao_segundos is null or p_duracao_segundos < 10 or p_duracao_segundos > 600 then
    raise exception 'Duração de lease inválida.';
  end if;

  update reconfirmacao.leitura_caixa
     set lease_token = gen_random_uuid(),
         lease_ate = clock_timestamp() + make_interval(secs => p_duracao_segundos),
         lease_origem = left(p_origem, 100),
         atualizado_em = clock_timestamp()
   where contexto = 'producao'
     and (lease_ate is null or lease_ate <= clock_timestamp())
  returning * into v;

  if not found then
    if exists (select 1 from reconfirmacao.leitura_caixa where contexto = 'producao') then
      return jsonb_build_object('situacao', 'ocupado');
    end if;
    return jsonb_build_object('situacao', 'nao_inicializado');
  end if;

  return jsonb_build_object(
    'situacao', 'concedido',
    'token', v.lease_token,
    'lease_ate', v.lease_ate,
    'cursor_recebido_em', v.cursor_recebido_em,
    'cursor_chave', v.cursor_chave,
    'inicio_processamento_automatico', v.inicio_processamento_automatico,
    'ultima_reconciliacao_curta_em', v.ultima_reconciliacao_curta_em,
    'ultima_reconciliacao_longa_em', v.ultima_reconciliacao_longa_em,
    'reconciliacao_curta_pendente_desde', v.reconciliacao_curta_pendente_desde,
    'reconciliacao_longa_pendente_desde', v.reconciliacao_longa_pendente_desde
  );
end;
$$;

create function reconfirmacao.renovar_lease_leitura(p_token uuid, p_duracao_segundos integer default 90)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_duracao_segundos is null or p_duracao_segundos < 10 or p_duracao_segundos > 600 then
    raise exception 'Duração de lease inválida.';
  end if;
  update reconfirmacao.leitura_caixa
     set lease_ate = clock_timestamp() + make_interval(secs => p_duracao_segundos),
         atualizado_em = clock_timestamp()
   where contexto = 'producao'
     and lease_token = p_token
     and lease_ate > clock_timestamp();
  return found;
end;
$$;

create function reconfirmacao.liberar_lease_leitura(p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update reconfirmacao.leitura_caixa
     set lease_token = null, lease_ate = null, lease_origem = null, atualizado_em = clock_timestamp()
   where contexto = 'producao' and lease_token = p_token;
  return found;
end;
$$;

-- Só avança (par recebido_em, chave); nunca retrocede.
create function reconfirmacao.avancar_cursor_leitura(p_token uuid, p_recebido_em timestamptz, p_chave text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);
  update reconfirmacao.leitura_caixa
     set cursor_recebido_em = p_recebido_em,
         cursor_chave = coalesce(p_chave, ''),
         atualizado_em = clock_timestamp()
   where contexto = 'producao'
     and (cursor_recebido_em, cursor_chave) < (p_recebido_em, coalesce(p_chave, ''));
  return found;
end;
$$;

create function reconfirmacao.registrar_reconciliacao_leitura(p_token uuid, p_tipo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);
  -- Codex (achado médio): ao concluir, limpa a âncora pendente (se havia)
  -- junto com o timestamp de "última reconciliação" — a próxima janela
  -- volta a ser calculada normalmente a partir de agora().
  if p_tipo = 'curta' then
    update reconfirmacao.leitura_caixa set ultima_reconciliacao_curta_em = clock_timestamp(), reconciliacao_curta_pendente_desde = null where contexto = 'producao';
  elsif p_tipo = 'longa' then
    update reconfirmacao.leitura_caixa set ultima_reconciliacao_longa_em = clock_timestamp(), reconciliacao_longa_pendente_desde = null where contexto = 'producao';
  else
    raise exception 'Tipo de reconciliação inválido: %', p_tipo;
  end if;
end;
$$;

-- Codex (achado médio): âncora do limite inferior da janela de
-- reconciliação enquanto ela não conclui numa execução (ver comentário da
-- coluna, migration 120100). Idempotente e "trava no primeiro valor": uma
-- vez setada, uma nova chamada com `p_desde` diferente NÃO move a âncora —
-- só `registrar_reconciliacao_leitura` (conclusão) a limpa. Isso garante que
-- o limite inferior nunca avança enquanto a mesma janela ainda não foi
-- totalmente decidida, mesmo que a execução seja interrompida e retomada
-- várias vezes.
create function reconfirmacao.marcar_reconciliacao_pendente(p_token uuid, p_tipo text, p_desde timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);
  if p_tipo = 'curta' then
    update reconfirmacao.leitura_caixa set reconciliacao_curta_pendente_desde = p_desde where contexto = 'producao' and reconciliacao_curta_pendente_desde is null;
  elsif p_tipo = 'longa' then
    update reconfirmacao.leitura_caixa set reconciliacao_longa_pendente_desde = p_desde where contexto = 'producao' and reconciliacao_longa_pendente_desde is null;
  else
    raise exception 'Tipo de reconciliação inválido: %', p_tipo;
  end if;
end;
$$;

-- ============================================================================
-- Notificação idempotente (uso interno das RPCs)
-- ============================================================================

-- p_notificacao: {tipo, mensagem, reservation_id?, chave, email?: {assunto, corpo, destinatarios[]}}
create function reconfirmacao.inserir_notificacao_idempotente(p_notificacao jsonb, p_hotel_reply_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_email jsonb := p_notificacao -> 'email';
  v_destinatarios text[];
begin
  if p_notificacao is null or jsonb_typeof(p_notificacao) <> 'object' then
    return null;
  end if;
  if coalesce(p_notificacao ->> 'chave', '') = '' then
    raise exception 'Notificação da leitura exige chave de idempotência.';
  end if;

  if v_email is not null and jsonb_typeof(v_email -> 'destinatarios') = 'array' then
    select coalesce(array_agg(d), '{}') into v_destinatarios
      from jsonb_array_elements_text(v_email -> 'destinatarios') d
     where d <> '';
  else
    v_destinatarios := '{}';
  end if;

  insert into reconfirmacao.notificacoes (
    reservation_id, tipo, mensagem, hotel_reply_id, chave_idempotencia,
    email_status, assunto_email, corpo_email, destinatarios
  ) values (
    nullif(p_notificacao ->> 'reservation_id', '')::uuid,
    (p_notificacao ->> 'tipo')::reconfirmacao.notificacao_tipo,
    p_notificacao ->> 'mensagem',
    p_hotel_reply_id,
    p_notificacao ->> 'chave',
    case when cardinality(v_destinatarios) > 0 then 'pendente' else 'nao_aplicavel' end::reconfirmacao.notificacao_email_status,
    v_email ->> 'assunto',
    v_email ->> 'corpo',
    v_destinatarios
  )
  on conflict (chave_idempotencia) where chave_idempotencia is not null do nothing
  returning id into v_id;

  return v_id;
end;
$$;

-- ============================================================================
-- Registro de resposta (resposta + reencadeamento + notificação + auditoria)
-- ============================================================================

-- p_resposta: colunas de hotel_replies (sem id/created_at).
-- p_reencadeamento: [{id, confirmacoes_acomodacoes, reserva_confirmada,
--   regime_alimentar_confirmado, pendencias}] — respostas POSTERIORES (por
--   recebido_em) da mesma reserva, recalculadas na aplicação. Só respostas
--   do M15.1 (com acomodacoes_da_mensagem) podem ser recalculadas: as
--   anteriores são pontos fixos. O valor anterior vai para audit_log.
-- p_auditoria: {action, metadata} opcional (ex.: recuperação histórica).
-- Retorno: {situacao: registrada|ja_registrada, id, notificacao_id}.
create function reconfirmacao.registrar_resposta(
  p_token uuid,
  p_ator uuid,
  p_resposta jsonb,
  p_reencadeamento jsonb default '[]'::jsonb,
  p_notificacao jsonb default null,
  p_auditoria jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_existente uuid;
  v_reserva uuid;
  v_item jsonb;
  v_antigo reconfirmacao.hotel_replies;
  v_reserva_item uuid;
  v_notificacao uuid;
  v_imid text := p_resposta ->> 'internet_message_id';
begin
  perform reconfirmacao.exigir_lease(p_token);

  if coalesce(v_imid, '') = '' then
    raise exception 'internet_message_id obrigatório.';
  end if;

  select id into v_existente from reconfirmacao.hotel_replies where internet_message_id = v_imid;
  if found then
    return jsonb_build_object('situacao', 'ja_registrada', 'id', v_existente);
  end if;

  select reservation_id into v_reserva
    from reconfirmacao.email_sends where id = (p_resposta ->> 'email_send_id')::uuid;
  if v_reserva is null then
    raise exception 'Envio vigente inexistente.';
  end if;

  insert into reconfirmacao.hotel_replies (
    email_send_id, internet_message_id, recebido_em, corpo_texto, metodo_interpretacao,
    reserva_confirmada, regime_alimentar_confirmado, numeros_confirmacao, status_pagamento,
    divergencias, pendencias, resumo, confianca, openai_tokens_input, openai_tokens_output,
    openai_custo_usd, remetente_email, remetente_nome, assunto, origem, broker_send_id,
    confirmacoes_acomodacoes, email_send_correlacionado_id, criterio_correspondencia,
    gerada_automaticamente, acomodacoes_da_mensagem, processado_em
  ) values (
    (p_resposta ->> 'email_send_id')::uuid,
    v_imid,
    (p_resposta ->> 'recebido_em')::timestamptz,
    coalesce(p_resposta ->> 'corpo_texto', ''),
    (p_resposta ->> 'metodo_interpretacao')::reconfirmacao.hotel_reply_interpretation_method,
    (p_resposta ->> 'reserva_confirmada')::boolean,
    (p_resposta ->> 'regime_alimentar_confirmado')::boolean,
    coalesce(p_resposta -> 'numeros_confirmacao', '[]'::jsonb),
    p_resposta ->> 'status_pagamento',
    p_resposta ->> 'divergencias',
    p_resposta ->> 'pendencias',
    p_resposta ->> 'resumo',
    (p_resposta ->> 'confianca')::numeric,
    (p_resposta ->> 'openai_tokens_input')::integer,
    (p_resposta ->> 'openai_tokens_output')::integer,
    (p_resposta ->> 'openai_custo_usd')::numeric,
    p_resposta ->> 'remetente_email',
    p_resposta ->> 'remetente_nome',
    p_resposta ->> 'assunto',
    (p_resposta ->> 'origem')::reconfirmacao.reply_origin,
    (p_resposta ->> 'broker_send_id')::uuid,
    case when jsonb_typeof(p_resposta -> 'confirmacoes_acomodacoes') = 'array' then p_resposta -> 'confirmacoes_acomodacoes' end,
    (p_resposta ->> 'email_send_correlacionado_id')::uuid,
    (p_resposta ->> 'criterio_correspondencia')::reconfirmacao.criterio_correspondencia,
    coalesce((p_resposta ->> 'gerada_automaticamente')::boolean, false),
    case when jsonb_typeof(p_resposta -> 'acomodacoes_da_mensagem') = 'object' then p_resposta -> 'acomodacoes_da_mensagem' end,
    coalesce((p_resposta ->> 'processado_em')::timestamptz, clock_timestamp())
  )
  returning id into v_id;

  -- Reencadeamento cronológico das respostas posteriores.
  for v_item in select * from jsonb_array_elements(coalesce(p_reencadeamento, '[]'::jsonb)) loop
    select * into v_antigo from reconfirmacao.hotel_replies where id = (v_item ->> 'id')::uuid for update;
    if not found then
      raise exception 'Resposta a reencadear inexistente.';
    end if;
    select reservation_id into v_reserva_item from reconfirmacao.email_sends where id = v_antigo.email_send_id;
    if v_reserva_item is distinct from v_reserva then
      raise exception 'Reencadeamento de resposta de outra reserva.';
    end if;
    if v_antigo.acomodacoes_da_mensagem is null then
      raise exception 'Resposta anterior ao M15.1 é ponto fixo e não pode ser recalculada.';
    end if;
    if v_antigo.recebido_em < (p_resposta ->> 'recebido_em')::timestamptz then
      raise exception 'Só respostas posteriores podem ser reencadeadas.';
    end if;

    update reconfirmacao.hotel_replies
       set confirmacoes_acomodacoes = case when jsonb_typeof(v_item -> 'confirmacoes_acomodacoes') = 'array' then v_item -> 'confirmacoes_acomodacoes' end,
           reserva_confirmada = (v_item ->> 'reserva_confirmada')::boolean,
           regime_alimentar_confirmado = (v_item ->> 'regime_alimentar_confirmado')::boolean,
           pendencias = v_item ->> 'pendencias'
     where id = v_antigo.id;

    insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_ator, 'reencadeamento_cronologico', 'hotel_reply', v_antigo.id, jsonb_build_object(
      'motivo_resposta_id', v_id,
      'anterior', jsonb_build_object(
        'confirmacoes_acomodacoes', v_antigo.confirmacoes_acomodacoes,
        'reserva_confirmada', v_antigo.reserva_confirmada,
        'regime_alimentar_confirmado', v_antigo.regime_alimentar_confirmado,
        'pendencias', v_antigo.pendencias
      )
    ));
  end loop;

  v_notificacao := reconfirmacao.inserir_notificacao_idempotente(p_notificacao, v_id);

  if p_auditoria is not null and coalesce(p_auditoria ->> 'action', '') <> '' then
    insert into reconfirmacao.audit_log (actor_id, action, entity_type, entity_id, metadata)
    values (p_ator, p_auditoria ->> 'action', 'hotel_reply', v_id, coalesce(p_auditoria -> 'metadata', '{}'::jsonb));
  end if;

  update reconfirmacao.leitura_falhas
     set situacao = 'reprocessada'
   where internet_message_id = v_imid and situacao in ('pendente', 'esgotada');

  return jsonb_build_object('situacao', 'registrada', 'id', v_id, 'notificacao_id', v_notificacao);
end;
$$;

-- p_ambigua: {internet_message_id, graph_message_id, graph_conversation_id,
--   remetente_email, assunto, recebido_em, candidatas, motivo}
create function reconfirmacao.registrar_resposta_ambigua(p_token uuid, p_ambigua jsonb, p_notificacao jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_imid text := p_ambigua ->> 'internet_message_id';
begin
  perform reconfirmacao.exigir_lease(p_token);

  if coalesce(v_imid, '') = '' then
    raise exception 'internet_message_id obrigatório.';
  end if;

  insert into reconfirmacao.respostas_ambiguas (
    internet_message_id, graph_message_id, graph_conversation_id, remetente_email,
    assunto, recebido_em, candidatas, motivo
  ) values (
    v_imid,
    p_ambigua ->> 'graph_message_id',
    p_ambigua ->> 'graph_conversation_id',
    p_ambigua ->> 'remetente_email',
    p_ambigua ->> 'assunto',
    (p_ambigua ->> 'recebido_em')::timestamptz,
    coalesce(p_ambigua -> 'candidatas', '[]'::jsonb),
    coalesce(nullif(p_ambigua ->> 'motivo', ''), 'multiplas_reservas')
  )
  on conflict (internet_message_id) do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('situacao', 'ja_registrada');
  end if;

  perform reconfirmacao.inserir_notificacao_idempotente(p_notificacao, null);

  update reconfirmacao.leitura_falhas
     set situacao = 'reprocessada'
   where internet_message_id = v_imid and situacao in ('pendente', 'esgotada');

  return jsonb_build_object('situacao', 'registrada', 'id', v_id);
end;
$$;

-- ============================================================================
-- Falhas de leitura
-- ============================================================================

-- p_falha: {internet_message_id, graph_message_id, recebido_em, erro, etapa,
--   permanente, reservation_id_candidata}. Retorno: {situacao, tentativas}.
-- Só erro conta tentativa; adiamento por orçamento NÃO chama esta RPC.
create function reconfirmacao.registrar_falha_leitura(
  p_token uuid,
  p_falha jsonb,
  p_maximo_tentativas integer default 3,
  p_notificacao jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v reconfirmacao.leitura_falhas;
  v_imid text := p_falha ->> 'internet_message_id';
  v_permanente boolean := coalesce((p_falha ->> 'permanente')::boolean, false);
begin
  perform reconfirmacao.exigir_lease(p_token);

  if coalesce(v_imid, '') = '' then
    raise exception 'internet_message_id obrigatório.';
  end if;

  insert into reconfirmacao.leitura_falhas (internet_message_id, graph_message_id, recebido_em)
  values (v_imid, p_falha ->> 'graph_message_id', (p_falha ->> 'recebido_em')::timestamptz)
  on conflict (internet_message_id) do nothing;

  select * into v from reconfirmacao.leitura_falhas where internet_message_id = v_imid for update;

  -- Já esgotada/descartada: não reconta (reprocessamento manual volta a
  -- 'pendente' pela rota de administração).
  if v.situacao in ('esgotada', 'descartada') then
    return jsonb_build_object('situacao', v.situacao, 'tentativas', v.tentativas);
  end if;

  update reconfirmacao.leitura_falhas
     set tentativas = tentativas + 1,
         ultimo_erro = left(p_falha ->> 'erro', 1000),
         etapa = left(p_falha ->> 'etapa', 100),
         ultima_tentativa_em = clock_timestamp(),
         reservation_id_candidata = coalesce(nullif(p_falha ->> 'reservation_id_candidata', '')::uuid, reservation_id_candidata),
         situacao = case
           when v_permanente or tentativas + 1 >= p_maximo_tentativas then 'esgotada'
           else 'pendente'
         end::reconfirmacao.leitura_falha_situacao
   where id = v.id
  returning * into v;

  if v.situacao = 'esgotada' then
    perform reconfirmacao.inserir_notificacao_idempotente(p_notificacao, null);
  end if;

  return jsonb_build_object('situacao', v.situacao, 'tentativas', v.tentativas);
end;
$$;

-- Falha que, ao ser reavaliada, terminou sem registro (sem correspondência,
-- fora da janela…): sai da fila como reprocessada.
create function reconfirmacao.resolver_falha_leitura(p_token uuid, p_internet_message_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);
  update reconfirmacao.leitura_falhas
     set situacao = 'reprocessada'
   where internet_message_id = p_internet_message_id and situacao in ('pendente', 'esgotada');
end;
$$;

-- ============================================================================
-- Sugestão de domínio de broker (nunca altera o cadastro)
-- ============================================================================

create function reconfirmacao.sugerir_dominio_broker(
  p_token uuid,
  p_broker_id uuid,
  p_dominio text,
  p_internet_message_id text,
  p_reservation_id uuid,
  p_criterio reconfirmacao.criterio_correspondencia
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dominio text := lower(trim(p_dominio));
begin
  perform reconfirmacao.exigir_lease(p_token);
  if not reconfirmacao.dominios_validos(array[v_dominio]) then
    return;
  end if;
  -- Domínio já autorizado: nada a sugerir.
  if exists (select 1 from reconfirmacao.brokers where id = p_broker_id and v_dominio = any (dominios_resposta)) then
    return;
  end if;

  insert into reconfirmacao.broker_dominios_sugeridos (broker_id, dominio, internet_message_id, reservation_id, criterio)
  values (p_broker_id, v_dominio, p_internet_message_id, p_reservation_id, p_criterio)
  on conflict (broker_id, dominio) do update
     set ocorrencias = reconfirmacao.broker_dominios_sugeridos.ocorrencias + 1,
         internet_message_id = excluded.internet_message_id
   where reconfirmacao.broker_dominios_sugeridos.situacao = 'pendente'
     and reconfirmacao.broker_dominios_sugeridos.internet_message_id <> excluded.internet_message_id;
end;
$$;

-- ============================================================================
-- Fila de e-mail das notificações (outbox)
-- ============================================================================

-- Reivindica até p_limite notificações com e-mail pendente (ou presas em
-- 'enviando' há mais de p_prazo_segundos). Conta a tentativa na reivindicação.
create function reconfirmacao.reivindicar_notificacoes_email(
  p_token uuid,
  p_limite integer default 10,
  p_prazo_segundos integer default 120,
  p_maximo_tentativas integer default 3
)
returns setof reconfirmacao.notificacoes
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);

  -- Esgotadas presas em 'enviando' viram 'falhou'.
  update reconfirmacao.notificacoes
     set email_status = 'falhou', email_atualizado_em = clock_timestamp()
   where email_status = 'enviando'
     and email_atualizado_em < clock_timestamp() - make_interval(secs => p_prazo_segundos)
     and email_tentativas >= p_maximo_tentativas;

  return query
  update reconfirmacao.notificacoes n
     set email_status = 'enviando',
         email_tentativas = n.email_tentativas + 1,
         email_atualizado_em = clock_timestamp()
   where n.id in (
     select id from reconfirmacao.notificacoes
      where email_tentativas < p_maximo_tentativas
        and (email_status = 'pendente'
             or (email_status = 'enviando' and email_atualizado_em < clock_timestamp() - make_interval(secs => p_prazo_segundos)))
      order by created_at
      limit greatest(p_limite, 0)
      for update skip locked
   )
  returning n.*;
end;
$$;

-- p_situacao: rascunho (grava id do rascunho, mantém 'enviando'), enviado,
-- erro (volta a 'pendente' se restam tentativas; senão 'falhou').
create function reconfirmacao.atualizar_notificacao_email(
  p_token uuid,
  p_id uuid,
  p_situacao text,
  p_rascunho_id text default null,
  p_erro text default null,
  p_maximo_tentativas integer default 3
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform reconfirmacao.exigir_lease(p_token);

  if p_situacao = 'rascunho' then
    update reconfirmacao.notificacoes
       set email_rascunho_id = p_rascunho_id, email_atualizado_em = clock_timestamp()
     where id = p_id and email_status = 'enviando';
  elsif p_situacao = 'enviado' then
    update reconfirmacao.notificacoes
       set email_status = 'enviado', email_ultimo_erro = null, email_atualizado_em = clock_timestamp()
     where id = p_id;
  elsif p_situacao = 'erro' then
    update reconfirmacao.notificacoes
       set email_status = case when email_tentativas >= p_maximo_tentativas then 'falhou' else 'pendente' end::reconfirmacao.notificacao_email_status,
           email_ultimo_erro = left(p_erro, 1000),
           email_atualizado_em = clock_timestamp()
     where id = p_id;
  else
    raise exception 'Situação inválida: %', p_situacao;
  end if;
end;
$$;

-- ============================================================================
-- Permissões: só service_role executa
-- ============================================================================

do $$
declare
  f text;
begin
  foreach f in array array[
    'reconfirmacao.exigir_lease(uuid)',
    'reconfirmacao.inicializar_leitura_caixa(timestamptz, timestamptz)',
    'reconfirmacao.tomar_lease_leitura(text, integer)',
    'reconfirmacao.renovar_lease_leitura(uuid, integer)',
    'reconfirmacao.liberar_lease_leitura(uuid)',
    'reconfirmacao.avancar_cursor_leitura(uuid, timestamptz, text)',
    'reconfirmacao.registrar_reconciliacao_leitura(uuid, text)',
    'reconfirmacao.marcar_reconciliacao_pendente(uuid, text, timestamptz)',
    'reconfirmacao.inserir_notificacao_idempotente(jsonb, uuid)',
    'reconfirmacao.registrar_resposta(uuid, uuid, jsonb, jsonb, jsonb, jsonb)',
    'reconfirmacao.registrar_resposta_ambigua(uuid, jsonb, jsonb)',
    'reconfirmacao.registrar_falha_leitura(uuid, jsonb, integer, jsonb)',
    'reconfirmacao.resolver_falha_leitura(uuid, text)',
    'reconfirmacao.sugerir_dominio_broker(uuid, uuid, text, text, uuid, reconfirmacao.criterio_correspondencia)',
    'reconfirmacao.reivindicar_notificacoes_email(uuid, integer, integer, integer)',
    'reconfirmacao.atualizar_notificacao_email(uuid, uuid, text, text, text, integer)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- Funções de trigger/validação também não são chamáveis pelo client.
revoke all on function reconfirmacao.validar_vinculos_resposta() from public, anon, authenticated;
revoke all on function reconfirmacao.exigir_gravacao_pela_leitura() from public, anon, authenticated;
