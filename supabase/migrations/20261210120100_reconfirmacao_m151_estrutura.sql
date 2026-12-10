-- M15.1 (2/5) — estrutura da captura estrutural de respostas (PRD §4.6).
-- Tudo aditivo e compatível com o código anterior (colunas opcionais ou com
-- default; tabelas novas). Exceções deliberadas, ambas de segurança:
-- - gravação em hotel_replies/respostas_ambiguas só pelas RPCs da leitura
--   centralizada (trigger abaixo) — bloqueia o mecanismo antigo de leitura
--   num eventual rollback de código (decisão D-c: nunca retomar a leitura
--   por reserva, que perde/associa mensagens indevidamente);
-- - `brokers.dominios_resposta` editável só pelo backend (admin), nunca pelo
--   client: ampliar domínios amplia a correspondência automática.

-- ============================================================================
-- hotel_replies — metadados de correspondência e cronologia
-- ============================================================================

alter table reconfirmacao.hotel_replies
  add column email_send_correlacionado_id uuid references reconfirmacao.email_sends(id),
  add column criterio_correspondencia reconfirmacao.criterio_correspondencia,
  add column gerada_automaticamente boolean not null default false,
  add column acomodacoes_da_mensagem jsonb,
  add column processado_em timestamptz;

comment on column reconfirmacao.hotel_replies.email_send_id is
  'Envio ao hotel VIGENTE no recebimento (último envio bem-sucedido ao hotel com created_at <= recebido_em; M15.1). Antes do M15.1: o último envio da reserva no momento do processamento.';
comment on column reconfirmacao.hotel_replies.email_send_correlacionado_id is
  'Envio ao hotel com o qual a mensagem efetivamente se correlacionou (NULL quando a correlação foi com o envio ao broker — ver broker_send_id — ou registro anterior ao M15.1).';
comment on column reconfirmacao.hotel_replies.criterio_correspondencia is
  'Critério da correlação (conversa, cabecalho, assunto, localizador_externo). NULL = anterior ao M15.1.';
comment on column reconfirmacao.hotel_replies.gerada_automaticamente is
  'Mensagem com sinal de geração automática (cabeçalho/remetente) que, por trazer informação operacional, foi interpretada normalmente.';
comment on column reconfirmacao.hotel_replies.acomodacoes_da_mensagem is
  'Contribuição DESTA mensagem às confirmações por acomodação (antes do acúmulo) — base do reencadeamento cronológico. NULL = 1 acomodação/1 quarto ou registro anterior ao M15.1 (ponto fixo).';
comment on column reconfirmacao.hotel_replies.processado_em is
  'Quando a mensagem foi interpretada (recebido_em = chegada; created_at = gravação).';

create index hotel_replies_recebido_em_idx on reconfirmacao.hotel_replies (recebido_em);

-- Integridade referencial (PRD M15.1 §9.3): todos os envios ligados a uma
-- resposta pertencem à MESMA reserva.
create function reconfirmacao.validar_vinculos_resposta()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_reserva uuid;
  v_outra uuid;
begin
  select reservation_id into v_reserva from reconfirmacao.email_sends where id = new.email_send_id;
  if v_reserva is null then
    raise exception 'Envio vigente % inexistente.', new.email_send_id;
  end if;

  if new.email_send_correlacionado_id is not null then
    select reservation_id into v_outra from reconfirmacao.email_sends where id = new.email_send_correlacionado_id;
    if v_outra is distinct from v_reserva then
      raise exception 'Envio correlacionado de outra reserva.';
    end if;
  end if;

  if new.broker_send_id is not null then
    select reservation_id into v_outra from reconfirmacao.broker_sends where id = new.broker_send_id;
    if v_outra is distinct from v_reserva then
      raise exception 'Envio ao broker de outra reserva.';
    end if;
  end if;

  return new;
end;
$$;

create trigger hotel_replies_validar_vinculos
  before insert or update of email_send_id, email_send_correlacionado_id, broker_send_id on reconfirmacao.hotel_replies
  for each row execute function reconfirmacao.validar_vinculos_resposta();

-- Gravação só pela leitura centralizada: as RPCs ligam a flag de transação
-- `reconfirmacao.gravacao_leitura`; INSERT direto (inclusive do código de
-- leitura anterior ao M15.1, com service_role) é recusado.
create function reconfirmacao.exigir_gravacao_pela_leitura()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('reconfirmacao.gravacao_leitura', true), '') <> 'on' then
    raise exception 'Registro de respostas só pela leitura centralizada (M15.1).' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger hotel_replies_exigir_gravacao_pela_leitura
  before insert on reconfirmacao.hotel_replies
  for each row execute function reconfirmacao.exigir_gravacao_pela_leitura();

create trigger respostas_ambiguas_exigir_gravacao_pela_leitura
  before insert on reconfirmacao.respostas_ambiguas
  for each row execute function reconfirmacao.exigir_gravacao_pela_leitura();

-- ============================================================================
-- email_sends — "Aguardar nova resposta" e tipo `cobranca`
-- ============================================================================

alter table reconfirmacao.email_sends add column solicita_resposta boolean;

comment on column reconfirmacao.email_sends.solicita_resposta is
  'Resposta manual: a opção "Aguardar nova resposta" (padrão marcada). NULL = registro anterior ao M15.1, tratado como "sim" (comportamento anterior). Envios iniciais e reenvios manuais sempre aguardam; cobrança nunca é âncora.';

-- Cobrança só é criada pelo job (service_role): o client não grava esse tipo.
drop policy email_sends_insert on reconfirmacao.email_sends;
create policy email_sends_insert on reconfirmacao.email_sends
  for insert to authenticated
  with check (reconfirmacao.is_active_authenticated_user() and tipo <> 'cobranca');

-- `using` também exclui `tipo = 'cobranca'` (não só o `with check`): sem essa
-- cláusula, authenticated alcança uma linha JÁ cobrança e consegue convertê-la
-- para outro tipo (vira âncora indevidamente) ou alterar qualquer outra
-- coluna dela (revisão supabase-rls-reviewer, item 1).
drop policy email_sends_update on reconfirmacao.email_sends;
create policy email_sends_update on reconfirmacao.email_sends
  for update to authenticated
  using (reconfirmacao.is_active_authenticated_user() and tipo <> 'cobranca')
  with check (reconfirmacao.is_active_authenticated_user() and tipo <> 'cobranca');

-- Mesmo com a policy acima, o grant de UPDATE em `email_sends` concedido a
-- authenticated (20261022123000) cobre TODAS as colunas, incluindo
-- `reservation_id`/`graph_conversation_id`/`internet_message_id` — a base da
-- correlação da leitura centralizada. Authenticated nunca deve mudar a
-- reserva de um envio já existente (revisão supabase-rls-reviewer, item 2).
create or replace function reconfirmacao.impedir_realocacao_email_send()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.reservation_id <> old.reservation_id then
    raise exception 'email_sends.reservation_id é imutável (seria realocação de envio para outra reserva).';
  end if;
  return new;
end;
$$;

drop trigger if exists email_sends_impedir_realocacao on reconfirmacao.email_sends;
create trigger email_sends_impedir_realocacao
  before update on reconfirmacao.email_sends
  for each row execute function reconfirmacao.impedir_realocacao_email_send();

-- ============================================================================
-- notificacoes — vínculo com a resposta, idempotência e fila de e-mail
-- ============================================================================

alter table reconfirmacao.notificacoes
  add column hotel_reply_id uuid references reconfirmacao.hotel_replies(id) on delete set null,
  add column chave_idempotencia text,
  add column email_status reconfirmacao.notificacao_email_status not null default 'nao_aplicavel',
  add column email_rascunho_id text,
  add column email_tentativas integer not null default 0,
  add column email_ultimo_erro text,
  add column email_atualizado_em timestamptz,
  add column assunto_email text,
  add column corpo_email text,
  add column destinatarios text[] not null default '{}';

-- Falha de leitura sem reserva conhecida também precisa ser notificada.
alter table reconfirmacao.notificacoes alter column reservation_id drop not null;
alter table reconfirmacao.notificacoes
  add constraint notificacoes_reserva_obrigatoria check (reservation_id is not null or tipo = 'falha_leitura');

create unique index notificacoes_chave_idempotencia_key
  on reconfirmacao.notificacoes (chave_idempotencia) where chave_idempotencia is not null;
create index notificacoes_email_fila_idx
  on reconfirmacao.notificacoes (created_at) where email_status in ('pendente', 'enviando');

-- Imutabilidade (M11) estendida a TODAS as colunas além de lida_em — o
-- GRANT de coluna já restringe; o trigger é a defesa em profundidade.
create or replace function reconfirmacao.impedir_alteracao_notificacao()
returns trigger
language plpgsql
as $$
begin
  if auth.role() = 'service_role' then
    return new;
  end if;

  if (to_jsonb(new) - 'lida_em') is distinct from (to_jsonb(old) - 'lida_em') then
    raise exception 'Apenas lida_em pode ser alterado em reconfirmacao.notificacoes.';
  end if;

  return new;
end;
$$;

-- ============================================================================
-- respostas_ambiguas — motivo
-- ============================================================================

alter table reconfirmacao.respostas_ambiguas
  add column motivo text not null default 'multiplas_reservas'
    check (motivo in ('multiplas_reservas', 'dominio_nao_reconhecido'));

-- Ambígua por domínio não reconhecido tem UMA candidata (a reserva dona do
-- localizador externo); a de múltiplas reservas continua exigindo 2+.
alter table reconfirmacao.respostas_ambiguas drop constraint respostas_ambiguas_candidatas_check;
alter table reconfirmacao.respostas_ambiguas
  add constraint respostas_ambiguas_candidatas_check check (
    jsonb_typeof(candidatas) = 'array'
    and jsonb_array_length(candidatas) >= case when motivo = 'multiplas_reservas' then 2 else 1 end
  );

comment on column reconfirmacao.respostas_ambiguas.motivo is
  'multiplas_reservas (M15) ou dominio_nao_reconhecido (M15.1: localizador externo de uma única reserva, remetente fora dos domínios autorizados do broker — nunca associada automaticamente).';

-- ============================================================================
-- brokers — domínios de resposta autorizados + sugestões
-- ============================================================================

create function reconfirmacao.dominios_validos(p_dominios text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(bool_and(d ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$'), true)
  from unnest(p_dominios) as d;
$$;

alter table reconfirmacao.brokers
  add column dominios_resposta text[] not null default '{}'
    check (reconfirmacao.dominios_validos(dominios_resposta));

comment on column reconfirmacao.brokers.dominios_resposta is
  'Domínios dos quais o broker RESPONDE (pode diferir do endereço que recebe os pedidos). Critério complementar da correspondência por localizador externo — nunca prova isolada. Editável só pelo administrador (backend).';

-- O client (consultor) continua gravando as colunas que já gravava
-- (enviar-para-broker / tela de brokers); dominios_resposta fica de fora.
revoke insert, update on reconfirmacao.brokers from authenticated;
grant insert (id, nome, email, pais, ultima_confirmacao_em, ultima_confirmacao_por, created_at, updated_at)
  on reconfirmacao.brokers to authenticated;
grant update (id, nome, email, pais, ultima_confirmacao_em, ultima_confirmacao_por, created_at, updated_at)
  on reconfirmacao.brokers to authenticated;

create table reconfirmacao.broker_dominios_sugeridos (
  id uuid primary key default gen_random_uuid(),
  broker_id uuid not null references reconfirmacao.brokers(id) on delete cascade,
  dominio text not null check (reconfirmacao.dominios_validos(array[dominio])),
  internet_message_id text not null,
  reservation_id uuid references reconfirmacao.reservations(id) on delete set null,
  criterio reconfirmacao.criterio_correspondencia not null,
  ocorrencias integer not null default 1,
  situacao text not null default 'pendente' check (situacao in ('pendente', 'aprovado', 'descartado')),
  decidido_por uuid references public.profiles(id),
  decidido_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (broker_id, dominio)
);

comment on table reconfirmacao.broker_dominios_sugeridos is
  'Domínios observados em respostas vinculadas por conversa/cabeçalho a um envio ao broker e ainda não autorizados. Nunca alteram o cadastro sozinhos: o administrador aprova ou descarta (M15.1, PRD §4.6 item 5).';

-- ============================================================================
-- Leitura centralizada: cursor/lease, falhas e métricas
-- ============================================================================

create table reconfirmacao.leitura_caixa (
  contexto text primary key check (contexto = 'producao'),
  cursor_recebido_em timestamptz not null,
  cursor_chave text not null default '',
  inicio_processamento_automatico timestamptz not null,
  lease_token uuid,
  lease_ate timestamptz,
  lease_origem text,
  ultima_reconciliacao_curta_em timestamptz,
  ultima_reconciliacao_longa_em timestamptz,
  reconciliacao_curta_pendente_desde timestamptz,
  reconciliacao_longa_pendente_desde timestamptz,
  atualizado_em timestamptz not null default now()
);

comment on table reconfirmacao.leitura_caixa is
  'Posição da leitura centralizada da caixa (cursor composto recebido_em + chave) e lease com token de exclusividade. Só alterável pelas RPCs (service_role). Sem linha = leitura não inicializada (o job não lê).';
comment on column reconfirmacao.leitura_caixa.reconciliacao_curta_pendente_desde is
  'Codex (achado médio): âncora do limite inferior da janela de reconciliação curta enquanto ela não conclui. Sem isso, cada tentativa recalculava o limite inferior como agora() − janela — numa reconciliação que nunca conclui (sempre interrompida/com adiadas), o limite inferior avança a cada tentativa e uma mensagem perto da ponta antiga da janela podia sair da janela sem nunca ter sido decidida. NULL = sem reconciliação pendente (usa agora() − janela normalmente).';
comment on column reconfirmacao.leitura_caixa.reconciliacao_longa_pendente_desde is
  'Mesmo propósito de reconciliacao_curta_pendente_desde, para a reconciliação longa.';
comment on column reconfirmacao.leitura_caixa.inicio_processamento_automatico is
  'Corte de implantação: mensagens recebidas ANTES dele que não estejam no banco não são gravadas pela leitura automática — ficam para a recuperação histórica com lista aprovada.';

create table reconfirmacao.leitura_falhas (
  id uuid primary key default gen_random_uuid(),
  internet_message_id text not null unique,
  graph_message_id text,
  recebido_em timestamptz,
  tentativas integer not null default 0,
  ultimo_erro text,
  etapa text,
  ultima_tentativa_em timestamptz,
  situacao reconfirmacao.leitura_falha_situacao not null default 'pendente',
  reservation_id_candidata uuid references reconfirmacao.reservations(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table reconfirmacao.leitura_falhas is
  'Mensagens cuja leitura falhou (erro transitório ou permanente). Adiamento por tempo/orçamento de IA NÃO é falha. Esgotada (3 tentativas) libera o cursor e gera notificação única; permanece reprocessável.';

create table reconfirmacao.leitura_execucoes (
  id uuid primary key default gen_random_uuid(),
  modo text not null check (modo in ('incremental', 'reconciliacao_curta', 'reconciliacao_longa', 'recuperacao')),
  origem text,
  iniciada_em timestamptz not null,
  concluida_em timestamptz,
  cursor_inicial timestamptz,
  cursor_final timestamptz,
  metricas jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

comment on table reconfirmacao.leitura_execucoes is
  'Indicadores por execução da leitura (PRD M15.1 §15.3): encontradas, processadas, conhecidas, automáticas, ambíguas, sem correspondência, fora da janela, adiadas, falhas, chamadas de IA, duração, cursor inicial/final.';

create index leitura_execucoes_iniciada_em_idx on reconfirmacao.leitura_execucoes (iniciada_em desc);

-- ============================================================================
-- RLS e grants das tabelas novas
-- ============================================================================

alter table reconfirmacao.broker_dominios_sugeridos enable row level security;
alter table reconfirmacao.leitura_caixa enable row level security;
alter table reconfirmacao.leitura_falhas enable row level security;
alter table reconfirmacao.leitura_execucoes enable row level security;

create policy broker_dominios_sugeridos_select_admin on reconfirmacao.broker_dominios_sugeridos
  for select to authenticated using (reconfirmacao.is_active_admin());
create policy leitura_falhas_select_admin on reconfirmacao.leitura_falhas
  for select to authenticated using (reconfirmacao.is_active_admin());
create policy leitura_execucoes_select_admin on reconfirmacao.leitura_execucoes
  for select to authenticated using (reconfirmacao.is_active_admin());
-- leitura_caixa: sem policy para o client (nenhum acesso).

revoke all on reconfirmacao.broker_dominios_sugeridos from public, anon, authenticated, service_role;
revoke all on reconfirmacao.leitura_caixa from public, anon, authenticated, service_role;
revoke all on reconfirmacao.leitura_falhas from public, anon, authenticated, service_role;
revoke all on reconfirmacao.leitura_execucoes from public, anon, authenticated, service_role;

grant select on reconfirmacao.broker_dominios_sugeridos to authenticated;
grant select on reconfirmacao.leitura_falhas to authenticated;
grant select on reconfirmacao.leitura_execucoes to authenticated;

grant select, insert, update on reconfirmacao.broker_dominios_sugeridos to service_role;
grant select, insert, update on reconfirmacao.leitura_caixa to service_role;
grant select, insert, update on reconfirmacao.leitura_falhas to service_role;
grant select, insert on reconfirmacao.leitura_execucoes to service_role;

create trigger broker_dominios_sugeridos_set_updated_at
  before update on reconfirmacao.broker_dominios_sugeridos
  for each row execute function reconfirmacao.set_updated_at();
create trigger leitura_falhas_set_updated_at
  before update on reconfirmacao.leitura_falhas
  for each row execute function reconfirmacao.set_updated_at();
