-- M15 — Identificação de reservas, deduplicação e múltiplas acomodações.
--
-- O que muda:
-- 1. `reservations` ganha a identidade da reserva consolidada:
--    `agencia`, `assinatura_identidade` (SHA-256 calculado SÓ no banco) e
--    `identidade_versao` (1 = M15; NULL = reserva anterior ao M15, "legado").
-- 2. `reservation_rooms` (nova): 1 linha por acomodação (linha válida da
--    RoomingList). `quantidade_habitacoes` = coluna Habs (uma linha com
--    Habs=2 é 1 registro representando 2 quartos — nunca é dividida). NULL
--    só em acomodação legada (quantidade desconhecida).
-- 3. `respostas_ambiguas` (nova): mensagens recebidas que casaram com mais de
--    uma reserva e por isso NÃO foram associadas (decisão do responsável).
-- 4. Normalização, assinatura, regra de legado e gravação atômica ficam no
--    SQL (fonte única): `normalizar_texto`, `canonico_reserva`,
--    `assinatura_reserva`, `validar_reserva_importacao`,
--    `classificar_reservas` (preview/confirm) e `importar_reserva` (único
--    caminho de criação de reserva por usuário autenticado).
-- 5. Anti-contorno via API direta: INSERT revogado de `authenticated` em
--    `reservations`; UPDATE só nas colunas que o produto altera; triggers
--    impedem alterar identidade/resumo e compor acomodações fora da RPC.
-- 6. Constraint `unique (hotel_id, localizador)` sai (bloqueava reservas
--    legítimas com o mesmo localizador) — entra unicidade por
--    (hotel_id, assinatura_identidade).
--
-- Compatível com o histórico: nenhum id muda; email_sends, hotel_replies,
-- broker_sends, notificacoes e audit_log não são tocados. Cada reserva
-- existente ganha 1 acomodação `legado = true` montada só com os dados já
-- gravados (quantidade de quartos NULL = desconhecida, nunca inventada).
--
-- Rollback: supabase/rollback/20261209130000_m15_identidade_rollback.sql
-- (avaliar antes: o retorno ao M14 NÃO é plenamente seguro — ver PLAN M15).

-- ---------------------------------------------------------------------------
-- 0. Pré-condições: nomes novos não existem (CLAUDE.md: nunca supor).
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('reconfirmacao.reservation_rooms') is not null then
    raise exception 'reconfirmacao.reservation_rooms já existe';
  end if;
  if to_regclass('reconfirmacao.respostas_ambiguas') is not null then
    raise exception 'reconfirmacao.respostas_ambiguas já existe';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'reconfirmacao' and table_name = 'reservations'
      and column_name in ('agencia', 'assinatura_identidade', 'identidade_versao')
  ) then
    raise exception 'colunas de identidade já existem em reconfirmacao.reservations';
  end if;
  if exists (
    select 1 from pg_proc
    where pronamespace = 'reconfirmacao'::regnamespace
      and proname in ('normalizar_texto', 'canonico_reserva', 'assinatura_reserva',
                      'validar_reserva_importacao', 'classificar_reservas', 'importar_reserva',
                      'proteger_acomodacoes', 'impedir_identidade_alterada')
  ) then
    raise exception 'funções do M15 já existem no schema reconfirmacao';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Colunas de identidade em reservations
-- ---------------------------------------------------------------------------
alter table reconfirmacao.reservations
  add column agencia text,
  add column assinatura_identidade text,
  add column identidade_versao smallint;

alter table reconfirmacao.reservations
  add constraint reservations_identidade_coerente_check
    check ((assinatura_identidade is null) = (identidade_versao is null)),
  add constraint reservations_assinatura_formato_check
    check (assinatura_identidade is null or assinatura_identidade ~ '^[0-9a-f]{64}$'),
  add constraint reservations_identidade_versao_check
    check (identidade_versao is null or identidade_versao = 1);

comment on column reconfirmacao.reservations.agencia is
  'Agência (coluna Agencia da RoomingList), valor original. NULL em reservas anteriores ao M15.';
comment on column reconfirmacao.reservations.assinatura_identidade is
  'SHA-256 (hex) da representação canônica da reserva consolidada (agência, localizador, datas, fornecedor e acomodações), calculado por reconfirmacao.assinatura_reserva. NULL = reserva anterior ao M15.';
comment on column reconfirmacao.reservations.identidade_versao is
  'Versão do algoritmo de identidade (1 = M15). NULL = reserva anterior ao M15 (legado).';
comment on column reconfirmacao.reservations.hospedes is
  'Resumo denormalizado (união dos hóspedes de todas as acomodações). Fonte de verdade a partir do M15: reconfirmacao.reservation_rooms.';

-- ---------------------------------------------------------------------------
-- 2. Normalização (fonte única — o TypeScript só espelha para agrupar)
-- ---------------------------------------------------------------------------
-- NFKC → decomposição NFD → remove marcas combinantes U+0300–U+036F →
-- maiúsculas só ASCII (collate "C": independe do locale do servidor) →
-- colapsa espaços (inclui NBSP, \t, \r\n e espaços Unicode) → trim. Vazio
-- vira NULL (ausência nunca vira texto).
create function reconfirmacao.normalizar_texto(p_valor text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select nullif(
    btrim(
      regexp_replace(
        upper(
          regexp_replace(normalize(normalize(p_valor, nfkc), nfd), '[\u0300-\u036f]', '', 'g')
          collate "C"
        ),
        '[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+',
        ' ',
        'g'
      ),
      ' '
    ),
    ''
  );
$$;

comment on function reconfirmacao.normalizar_texto(text) is
  'Normalização de texto do M15 (fonte única de comparação/assinatura): NFKC, remoção de diacríticos, maiúsculas ASCII, espaços colapsados; vazio = NULL. Espelhada em src/features/reservations/normalize.ts (vetores compartilhados).';

-- ---------------------------------------------------------------------------
-- 3. Validação do payload de importação
-- ---------------------------------------------------------------------------
-- Retorna NULL se válido, senão a descrição do problema. Usada pela RPC
-- (que aborta) e pela classificação (que marca o grupo como inválido).
create function reconfirmacao.validar_reserva_importacao(p_reserva jsonb, p_acomodacoes jsonb)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_room jsonb;
  v_hospede jsonb;
  v_total integer;
  v_campo text;
  v_num text;
begin
  if p_reserva is null or jsonb_typeof(p_reserva) <> 'object' then
    return 'reserva ausente';
  end if;
  if reconfirmacao.normalizar_texto(p_reserva->>'localizador') is null then
    return 'localizador vazio';
  end if;
  if jsonb_typeof(p_reserva->'localizador') <> 'string' or length(p_reserva->>'localizador') > 100 then
    return 'localizador inválido';
  end if;
  foreach v_campo in array array['agencia', 'fornecedor', 'roomlist_arquivo'] loop
    if p_reserva ? v_campo and jsonb_typeof(p_reserva->v_campo) not in ('string', 'null') then
      return v_campo || ' inválido';
    end if;
    if length(p_reserva->>v_campo) > 500 then
      return v_campo || ' muito longo';
    end if;
  end loop;
  foreach v_campo in array array['data_checkin', 'data_checkout'] loop
    if p_reserva ? v_campo and jsonb_typeof(p_reserva->v_campo) not in ('string', 'null') then
      return v_campo || ' inválida';
    end if;
    if p_reserva->>v_campo is not null and p_reserva->>v_campo !~ '^\d{4}-\d{2}-\d{2}$' then
      return v_campo || ' fora do formato AAAA-MM-DD';
    end if;
    if p_reserva->>v_campo is not null then
      begin
        if to_char((p_reserva->>v_campo)::date, 'YYYY-MM-DD') <> p_reserva->>v_campo then
          return v_campo || ' inexistente';
        end if;
      exception when others then
        return v_campo || ' inexistente';
      end;
    end if;
  end loop;

  if p_acomodacoes is null or jsonb_typeof(p_acomodacoes) <> 'array' then
    return 'acomodações ausentes';
  end if;
  v_total := jsonb_array_length(p_acomodacoes);
  if v_total < 1 then
    return 'reserva sem acomodação';
  end if;
  if v_total > 100 then
    return 'acomodações demais';
  end if;

  for v_room in select value from jsonb_array_elements(p_acomodacoes) loop
    if jsonb_typeof(v_room) <> 'object' then
      return 'acomodação inválida';
    end if;
    if jsonb_typeof(v_room->'ordem') <> 'number' or (v_room->>'ordem') !~ '^\d+$' then
      return 'ordem da acomodação inválida';
    end if;
    if jsonb_typeof(v_room->'quantidade_habitacoes') is distinct from 'number'
       or (v_room->>'quantidade_habitacoes') !~ '^\d+$'
       or (v_room->>'quantidade_habitacoes')::numeric < 1
       or (v_room->>'quantidade_habitacoes')::numeric > 50 then
      return 'quantidade de quartos inválida (exige inteiro de 1 a 50)';
    end if;
    foreach v_campo in array array['adultos', 'criancas', 'bebes'] loop
      if v_room ? v_campo and jsonb_typeof(v_room->v_campo) <> 'null' then
        v_num := v_room->>v_campo;
        if jsonb_typeof(v_room->v_campo) <> 'number' or v_num !~ '^\d+$' or v_num::numeric > 99 then
          return v_campo || ' inválido';
        end if;
      end if;
    end loop;
    foreach v_campo in array array['localizador_externo', 'categoria', 'regime_alimentar'] loop
      if v_room ? v_campo and jsonb_typeof(v_room->v_campo) not in ('string', 'null') then
        return v_campo || ' inválido';
      end if;
      if length(v_room->>v_campo) > 500 then
        return v_campo || ' muito longo';
      end if;
    end loop;
    if jsonb_typeof(v_room->'hospedes') is distinct from 'array' then
      return 'hóspedes da acomodação inválidos';
    end if;
    if jsonb_array_length(v_room->'hospedes') > 50 then
      return 'hóspedes demais numa acomodação';
    end if;
    for v_hospede in select value from jsonb_array_elements(v_room->'hospedes') loop
      if jsonb_typeof(v_hospede) <> 'object'
         or jsonb_typeof(v_hospede->'nome') is distinct from 'string'
         or reconfirmacao.normalizar_texto(v_hospede->>'nome') is null
         or length(v_hospede->>'nome') > 300
         or (v_hospede ? 'titular' and jsonb_typeof(v_hospede->'titular') <> 'boolean') then
        return 'hóspede inválido';
      end if;
    end loop;
  end loop;

  -- ordem = 1..N, sem lacunas nem repetição
  if (select array_agg((value->>'ordem')::int order by (value->>'ordem')::int)
        from jsonb_array_elements(p_acomodacoes))
     is distinct from (select array_agg(g order by g) from generate_series(1, v_total) g) then
    return 'ordem das acomodações deve ser sequencial a partir de 1';
  end if;

  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Forma canônica e assinatura
-- ---------------------------------------------------------------------------
-- ["v1", agência, localizador, check-in, check-out, fornecedor, [acomodações]]
-- acomodação = [ext, categoria, regime, [hóspedes ordenados], habs, ad, chd, inf]
-- Texto normalizado; ausência = null JSON (null = null; null ≠ valor).
-- Acomodações ordenadas pela representação textual (collate "C"), SEM
-- deduplicar: dois quartos idênticos continuam sendo dois. O hotel não
-- entra no texto: a unicidade é (hotel_id, assinatura).
create function reconfirmacao.canonico_reserva(p_reserva jsonb, p_acomodacoes jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_array(
    'v1',
    reconfirmacao.normalizar_texto(p_reserva->>'agencia'),
    reconfirmacao.normalizar_texto(p_reserva->>'localizador'),
    nullif(p_reserva->>'data_checkin', ''),
    nullif(p_reserva->>'data_checkout', ''),
    reconfirmacao.normalizar_texto(p_reserva->>'fornecedor'),
    coalesce((
      select jsonb_agg(room order by room::text collate "C")
      from (
        select jsonb_build_array(
                 reconfirmacao.normalizar_texto(a->>'localizador_externo'),
                 reconfirmacao.normalizar_texto(a->>'categoria'),
                 reconfirmacao.normalizar_texto(a->>'regime_alimentar'),
                 coalesce((
                   select jsonb_agg(nome order by nome collate "C")
                   from (
                     select reconfirmacao.normalizar_texto(h->>'nome') as nome
                     from jsonb_array_elements(coalesce(a->'hospedes', '[]'::jsonb)) h
                   ) hs
                   where nome is not null
                 ), '[]'::jsonb),
                 (a->>'quantidade_habitacoes')::int,
                 (a->>'adultos')::int,
                 (a->>'criancas')::int,
                 (a->>'bebes')::int
               ) as room
        from jsonb_array_elements(p_acomodacoes) a
      ) rooms
    ), '[]'::jsonb)
  );
$$;

create function reconfirmacao.assinatura_reserva(p_reserva jsonb, p_acomodacoes jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(
    sha256(convert_to(reconfirmacao.canonico_reserva(p_reserva, p_acomodacoes)::text, 'UTF8')),
    'hex'
  );
$$;

-- ---------------------------------------------------------------------------
-- 5. reservation_rooms
-- ---------------------------------------------------------------------------
create table reconfirmacao.reservation_rooms (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references reconfirmacao.reservations (id) on delete cascade,
  ordem smallint not null check (ordem >= 1),
  localizador_externo text,
  categoria text,
  regime_alimentar text,
  hospedes jsonb not null default '[]'::jsonb check (jsonb_typeof(hospedes) = 'array'),
  quantidade_habitacoes smallint,
  adultos smallint check (adultos is null or adultos >= 0),
  criancas smallint check (criancas is null or criancas >= 0),
  bebes smallint check (bebes is null or bebes >= 0),
  legado boolean not null default false,
  created_at timestamptz not null default now(),
  constraint reservation_rooms_reservation_ordem_key unique (reservation_id, ordem),
  -- Semântica de NULL no CHECK: uma expressão que resulta NULL PASSA no
  -- CHECK. Por isso a regra é escrita só com `is null`/`is not null`
  -- (sempre true/false) e `legado` é NOT NULL: acomodação não legada exige
  -- quantidade conhecida (>= 1); legada exige NULL (desconhecida).
  constraint reservation_rooms_quantidade_check check (
    (legado and quantidade_habitacoes is null)
    or (not legado and quantidade_habitacoes is not null and quantidade_habitacoes >= 1)
  )
);

comment on table reconfirmacao.reservation_rooms is
  'Acomodações de uma reserva consolidada (M15): 1 linha por linha válida da RoomingList. Gravada só por reconfirmacao.importar_reserva; imutável depois.';
comment on column reconfirmacao.reservation_rooms.quantidade_habitacoes is
  'Quantidade de quartos representada por esta acomodação (coluna Habs). NULL = desconhecida (só acomodação legada, anterior ao M15).';
comment on column reconfirmacao.reservation_rooms.legado is
  'true = acomodação montada pela migration do M15 a partir dos dados já gravados da reserva anterior ao M15.';

alter table reconfirmacao.reservation_rooms enable row level security;

create policy reservation_rooms_select on reconfirmacao.reservation_rooms
  for select to authenticated
  using (reconfirmacao.is_active_authenticated_user());

revoke all on reconfirmacao.reservation_rooms from public, anon, authenticated, service_role;
grant select on reconfirmacao.reservation_rooms to authenticated, service_role;

-- Composição imutável: INSERT só dentro de importar_reserva (flag de
-- transação), nunca UPDATE, DELETE só em cascata da reserva.
create function reconfirmacao.proteger_acomodacoes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(current_setting('reconfirmacao.importacao_rpc', true), '') <> 'on' then
      raise exception 'Acomodações só podem ser gravadas pela importação de reservas.'
        using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    raise exception 'Acomodações de uma reserva não podem ser alteradas.'
      using errcode = '42501';
  else
    if exists (select 1 from reconfirmacao.reservations r where r.id = old.reservation_id) then
      raise exception 'Acomodações só são removidas junto com a reserva.'
        using errcode = '42501';
    end if;
    return old;
  end if;
end;
$$;

create trigger reservation_rooms_proteger
  before insert or update or delete on reconfirmacao.reservation_rooms
  for each row execute function reconfirmacao.proteger_acomodacoes();

-- ---------------------------------------------------------------------------
-- 6. Backfill: 1 acomodação legada por reserva existente
-- ---------------------------------------------------------------------------
select set_config('reconfirmacao.importacao_rpc', 'on', true);

insert into reconfirmacao.reservation_rooms
  (reservation_id, ordem, localizador_externo, categoria, regime_alimentar, hospedes, quantidade_habitacoes, legado)
select r.id, 1, r.localizador_externo, r.tipo_habitacao, r.regime_alimentar,
       case when jsonb_typeof(r.hospedes) = 'array' then r.hospedes else '[]'::jsonb end,
       null, true
from reconfirmacao.reservations r;

select set_config('reconfirmacao.importacao_rpc', 'off', true);

-- ---------------------------------------------------------------------------
-- 7. Unicidade: sai (hotel_id, localizador), entra (hotel_id, assinatura)
-- ---------------------------------------------------------------------------
alter table reconfirmacao.reservations drop constraint reservations_hotel_id_localizador_key;

create unique index reservations_identidade_uniq
  on reconfirmacao.reservations (hotel_id, assinatura_identidade)
  where assinatura_identidade is not null;

create index reservations_hotel_localizador_idx
  on reconfirmacao.reservations (hotel_id, localizador);

create index reservations_hotel_localizador_norm_idx
  on reconfirmacao.reservations (hotel_id, reconfirmacao.normalizar_texto(localizador));

-- ---------------------------------------------------------------------------
-- 8. Classificação (preview e confirm) — somente leitura, security invoker
-- ---------------------------------------------------------------------------
-- p_grupos: [{chave, hotel_id|null, reserva:{...}, acomodacoes:[...]}]
-- Devolve: [{chave, assinatura, classificacao, reservation_id,
--            mesmo_localizador_outros_dados, motivo}]
-- classificacao: nova | duplicada | duplicada_legado | invalida
-- Regra de legado (decisão do responsável): reserva com identidade_versao
-- NULL é duplicata quando hotel, localizador normalizado, check-in,
-- check-out e fornecedor normalizado coincidem (IS NOT DISTINCT FROM —
-- ausência = ausência; ausência ≠ valor). Agência e acomodações não são
-- comparadas no legado (não existem lá).
create function reconfirmacao.classificar_reservas(p_grupos jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_grupo jsonb;
  v_resultado jsonb := '[]'::jsonb;
  v_erro text;
  v_hotel uuid;
  v_assinatura text;
  v_loc text;
  v_forn text;
  v_checkin date;
  v_checkout date;
  v_existente uuid;
  v_classificacao text;
  v_mesmo_loc boolean;
begin
  if not reconfirmacao.is_active_authenticated_user() then
    raise exception 'Usuário não autorizado.' using errcode = '42501';
  end if;
  if p_grupos is null or jsonb_typeof(p_grupos) <> 'array' then
    raise exception 'p_grupos deve ser um array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_grupos) > 2000 then
    raise exception 'grupos demais numa única classificação' using errcode = '22023';
  end if;

  for v_grupo in select value from jsonb_array_elements(p_grupos) loop
    v_erro := reconfirmacao.validar_reserva_importacao(v_grupo->'reserva', v_grupo->'acomodacoes');
    v_existente := null;
    v_mesmo_loc := false;
    v_assinatura := null;

    if v_erro is not null then
      v_classificacao := 'invalida';
    else
      v_assinatura := reconfirmacao.assinatura_reserva(v_grupo->'reserva', v_grupo->'acomodacoes');
      v_hotel := nullif(v_grupo->>'hotel_id', '')::uuid;
      v_classificacao := 'nova';

      if v_hotel is not null then
        v_loc := reconfirmacao.normalizar_texto(v_grupo->'reserva'->>'localizador');
        v_forn := reconfirmacao.normalizar_texto(v_grupo->'reserva'->>'fornecedor');
        v_checkin := nullif(v_grupo->'reserva'->>'data_checkin', '')::date;
        v_checkout := nullif(v_grupo->'reserva'->>'data_checkout', '')::date;

        select r.id into v_existente
        from reconfirmacao.reservations r
        where r.hotel_id = v_hotel and r.assinatura_identidade = v_assinatura
        limit 1;

        if v_existente is not null then
          v_classificacao := 'duplicada';
        else
          select r.id into v_existente
          from reconfirmacao.reservations r
          where r.identidade_versao is null
            and r.hotel_id = v_hotel
            and reconfirmacao.normalizar_texto(r.localizador) = v_loc
            and r.data_checkin is not distinct from v_checkin
            and r.data_checkout is not distinct from v_checkout
            and reconfirmacao.normalizar_texto(r.fornecedor) is not distinct from v_forn
          order by r.created_at
          limit 1;
          if v_existente is not null then
            v_classificacao := 'duplicada_legado';
          end if;
        end if;

        if v_existente is null then
          v_mesmo_loc := exists (
            select 1 from reconfirmacao.reservations r
            where r.hotel_id = v_hotel and reconfirmacao.normalizar_texto(r.localizador) = v_loc
          );
        end if;
      end if;
    end if;

    v_resultado := v_resultado || jsonb_build_array(jsonb_build_object(
      'chave', v_grupo->'chave',
      'assinatura', v_assinatura,
      'classificacao', v_classificacao,
      'reservation_id', v_existente,
      'mesmo_localizador_outros_dados', v_mesmo_loc,
      'motivo', v_erro
    ));
  end loop;

  return v_resultado;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Importação atômica — único caminho de criação por usuário autenticado
-- ---------------------------------------------------------------------------
-- p_reserva: {hotel_id, localizador, agencia, fornecedor, data_checkin,
--             data_checkout, roomlist_arquivo}
-- p_acomodacoes: [{ordem, localizador_externo, categoria, regime_alimentar,
--                  hospedes:[{nome, titular}], quantidade_habitacoes,
--                  adultos, criancas, bebes}]
-- Retorna {criada, motivo?, reservation_id, assinatura}. A assinatura é
-- sempre recalculada aqui (nada vindo do client é confiado).
create function reconfirmacao.importar_reserva(p_reserva jsonb, p_acomodacoes jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_erro text;
  v_hotel uuid;
  v_loc text;
  v_forn text;
  v_checkin date;
  v_checkout date;
  v_assinatura text;
  v_existente uuid;
  v_id uuid;
begin
  if v_uid is null or not reconfirmacao.is_active_authenticated_user() then
    raise exception 'Usuário não autorizado a importar reservas.' using errcode = '42501';
  end if;

  v_erro := reconfirmacao.validar_reserva_importacao(p_reserva, p_acomodacoes);
  if v_erro is not null then
    raise exception 'Reserva inválida: %', v_erro using errcode = '22023';
  end if;

  if jsonb_typeof(p_reserva->'hotel_id') is distinct from 'string'
     or (p_reserva->>'hotel_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Reserva inválida: hotel ausente' using errcode = '22023';
  end if;
  v_hotel := (p_reserva->>'hotel_id')::uuid;
  if not exists (select 1 from reconfirmacao.hotels h where h.id = v_hotel) then
    raise exception 'Reserva inválida: hotel inexistente' using errcode = '22023';
  end if;

  v_loc := reconfirmacao.normalizar_texto(p_reserva->>'localizador');
  v_forn := reconfirmacao.normalizar_texto(p_reserva->>'fornecedor');
  v_checkin := nullif(p_reserva->>'data_checkin', '')::date;
  v_checkout := nullif(p_reserva->>'data_checkout', '')::date;

  -- Serializa importações concorrentes do mesmo hotel + localizador (duplo
  -- clique, duas abas, dois consultores): a segunda espera a primeira
  -- commitar e então a enxerga (READ COMMITTED: novo snapshot por comando).
  perform pg_advisory_xact_lock(
    hashtextextended('reconfirmacao.importar_reserva:' || v_hotel::text || ':' || v_loc, 0)
  );

  select r.id into v_existente
  from reconfirmacao.reservations r
  where r.identidade_versao is null
    and r.hotel_id = v_hotel
    and reconfirmacao.normalizar_texto(r.localizador) = v_loc
    and r.data_checkin is not distinct from v_checkin
    and r.data_checkout is not distinct from v_checkout
    and reconfirmacao.normalizar_texto(r.fornecedor) is not distinct from v_forn
  order by r.created_at
  limit 1;
  if v_existente is not null then
    return jsonb_build_object('criada', false, 'motivo', 'legado', 'reservation_id', v_existente, 'assinatura', null);
  end if;

  v_assinatura := reconfirmacao.assinatura_reserva(p_reserva, p_acomodacoes);

  -- Libera, só nesta transação e até o fim da função, a gravação da reserva
  -- com assinatura e das suas acomodações (triggers exigir_assinatura_via_rpc
  -- e proteger_acomodacoes).
  perform set_config('reconfirmacao.importacao_rpc', 'on', true);

  insert into reconfirmacao.reservations (
    localizador, hotel_id, agencia, fornecedor, data_checkin, data_checkout,
    localizador_externo, tipo_habitacao, regime_alimentar, hospedes,
    roomlist_arquivo, created_by, assinatura_identidade, identidade_versao
  )
  select
    btrim(p_reserva->>'localizador'),
    v_hotel,
    nullif(btrim(p_reserva->>'agencia'), ''),
    nullif(btrim(p_reserva->>'fornecedor'), ''),
    v_checkin,
    v_checkout,
    resumo.localizador_externo,
    resumo.categoria,
    resumo.regime,
    resumo.hospedes,
    nullif(btrim(p_reserva->>'roomlist_arquivo'), ''),
    v_uid,
    v_assinatura,
    1
  from (
    select
      (select string_agg(v, ' | ' order by o) from (
         select a->>'localizador_externo' v, min((a->>'ordem')::int) o
         from jsonb_array_elements(p_acomodacoes) a
         where nullif(btrim(a->>'localizador_externo'), '') is not null
         group by 1) x) as localizador_externo,
      (select string_agg(v, ' | ' order by o) from (
         select a->>'categoria' v, min((a->>'ordem')::int) o
         from jsonb_array_elements(p_acomodacoes) a
         where nullif(btrim(a->>'categoria'), '') is not null
         group by 1) x) as categoria,
      (select string_agg(v, ' | ' order by o) from (
         select a->>'regime_alimentar' v, min((a->>'ordem')::int) o
         from jsonb_array_elements(p_acomodacoes) a
         where nullif(btrim(a->>'regime_alimentar'), '') is not null
         group by 1) x) as regime,
      coalesce((
        select jsonb_agg(jsonb_build_object('nome', h->>'nome') order by (a->>'ordem')::int, hi)
        from jsonb_array_elements(p_acomodacoes) a,
             jsonb_array_elements(a->'hospedes') with ordinality as hh(h, hi)
      ), '[]'::jsonb) as hospedes
  ) resumo
  on conflict (hotel_id, assinatura_identidade) where assinatura_identidade is not null
  do nothing
  returning id into v_id;

  if v_id is null then
    perform set_config('reconfirmacao.importacao_rpc', 'off', true);
    select r.id into v_existente
    from reconfirmacao.reservations r
    where r.hotel_id = v_hotel and r.assinatura_identidade = v_assinatura;
    return jsonb_build_object('criada', false, 'motivo', 'assinatura', 'reservation_id', v_existente, 'assinatura', v_assinatura);
  end if;

  insert into reconfirmacao.reservation_rooms (
    reservation_id, ordem, localizador_externo, categoria, regime_alimentar,
    hospedes, quantidade_habitacoes, adultos, criancas, bebes, legado
  )
  select
    v_id,
    (a->>'ordem')::smallint,
    nullif(btrim(a->>'localizador_externo'), ''),
    nullif(btrim(a->>'categoria'), ''),
    nullif(btrim(a->>'regime_alimentar'), ''),
    coalesce((
      select jsonb_agg(jsonb_build_object('nome', btrim(h->>'nome'), 'titular', coalesce((h->>'titular')::boolean, false)) order by hi)
      from jsonb_array_elements(a->'hospedes') with ordinality as hh(h, hi)
    ), '[]'::jsonb),
    (a->>'quantidade_habitacoes')::smallint,
    (a->>'adultos')::smallint,
    (a->>'criancas')::smallint,
    (a->>'bebes')::smallint,
    false
  from jsonb_array_elements(p_acomodacoes) a;

  perform set_config('reconfirmacao.importacao_rpc', 'off', true);

  return jsonb_build_object('criada', true, 'reservation_id', v_id, 'assinatura', v_assinatura);
end;
$$;

comment on function reconfirmacao.importar_reserva(jsonb, jsonb) is
  'M15: único caminho de criação de reserva por usuário autenticado. Valida, serializa por hotel+localizador, aplica a regra de legado, calcula a assinatura no banco e grava reserva + acomodações atomicamente.';

-- Funções: execute é PUBLIC por padrão no Postgres — fechar explicitamente.
revoke all on function reconfirmacao.normalizar_texto(text) from public, anon;
revoke all on function reconfirmacao.validar_reserva_importacao(jsonb, jsonb) from public, anon;
revoke all on function reconfirmacao.canonico_reserva(jsonb, jsonb) from public, anon;
revoke all on function reconfirmacao.assinatura_reserva(jsonb, jsonb) from public, anon;
revoke all on function reconfirmacao.classificar_reservas(jsonb) from public, anon;
revoke all on function reconfirmacao.importar_reserva(jsonb, jsonb) from public, anon;
revoke all on function reconfirmacao.proteger_acomodacoes() from public, anon, authenticated;

grant execute on function reconfirmacao.normalizar_texto(text) to authenticated, service_role;
grant execute on function reconfirmacao.validar_reserva_importacao(jsonb, jsonb) to authenticated, service_role;
grant execute on function reconfirmacao.canonico_reserva(jsonb, jsonb) to authenticated, service_role;
grant execute on function reconfirmacao.assinatura_reserva(jsonb, jsonb) to authenticated, service_role;
grant execute on function reconfirmacao.classificar_reservas(jsonb) to authenticated;
grant execute on function reconfirmacao.importar_reserva(jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Anti-contorno em reservations
-- ---------------------------------------------------------------------------
-- Criação só via importar_reserva. UPDATE de `authenticated` restrito às
-- colunas que o produto altera (edição manual da auditoria, corrigir e-mail
-- e reenviar, mescla de hotéis). service_role mantém o acesso atual
-- (cobrança, homologação) — mas identidade e resumo também lhe são
-- imutáveis pelo trigger abaixo.
drop policy reservations_insert on reconfirmacao.reservations;
revoke insert, update on reconfirmacao.reservations from authenticated;
grant update (
  status_manual,
  regime_alimentar_confirmado_manual,
  pagamento_manual,
  tipo_pendencia_manual,
  auditoria_atualizada_em,
  auditoria_atualizada_por,
  hotel_id
) on reconfirmacao.reservations to authenticated;

-- Assinatura de identidade só nasce dentro da RPC importar_reserva (mesma
-- flag de transação que libera reservation_rooms): nenhum papel (inclusive
-- service_role em scripts) grava reserva "do M15" com hash arbitrário ou
-- sem acomodações. Fora da RPC, só reserva no formato legado.
create function reconfirmacao.exigir_assinatura_via_rpc()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.assinatura_identidade is not null or new.identidade_versao is not null)
     and coalesce(current_setting('reconfirmacao.importacao_rpc', true), '') <> 'on' then
    raise exception 'Reserva com assinatura de identidade só pode ser criada por reconfirmacao.importar_reserva.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger reservations_exigir_assinatura_via_rpc
  before insert on reconfirmacao.reservations
  for each row execute function reconfirmacao.exigir_assinatura_via_rpc();

revoke all on function reconfirmacao.exigir_assinatura_via_rpc() from public, anon, authenticated;

create function reconfirmacao.impedir_identidade_alterada()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Manutenção via migration/Management API (fix-forward). `session_user`
  -- (não `current_user`): dentro de uma função SECURITY DEFINER chamada por
  -- `authenticated`, current_user seria o dono da função; session_user
  -- continua sendo o papel da conexão (pelo PostgREST, `authenticator`).
  if session_user = 'postgres' then
    return new;
  end if;
  -- O merge de hotéis só reatribui para outro hotel existente (FK); nunca
  -- tira a reserva do hotel — sem hotel, ela sairia do índice único e da
  -- regra de legado e uma reimportação a duplicaria.
  if old.hotel_id is not null and new.hotel_id is null then
    raise exception 'A reserva não pode ficar sem hotel.' using errcode = '42501';
  end if;
  if new.localizador is distinct from old.localizador
     or new.agencia is distinct from old.agencia
     or new.fornecedor is distinct from old.fornecedor
     or new.data_checkin is distinct from old.data_checkin
     or new.data_checkout is distinct from old.data_checkout
     or new.assinatura_identidade is distinct from old.assinatura_identidade
     or new.identidade_versao is distinct from old.identidade_versao
     or new.localizador_externo is distinct from old.localizador_externo
     or new.tipo_habitacao is distinct from old.tipo_habitacao
     or new.regime_alimentar is distinct from old.regime_alimentar
     or new.hospedes is distinct from old.hospedes
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
  then
    raise exception 'A identidade da reserva (localizador, agência, fornecedor, datas, acomodações e assinatura) não pode ser alterada.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function reconfirmacao.impedir_identidade_alterada() from public, anon, authenticated;

create trigger reservations_impedir_identidade_alterada
  before update on reconfirmacao.reservations
  for each row execute function reconfirmacao.impedir_identidade_alterada();

-- ---------------------------------------------------------------------------
-- 11. respostas_ambiguas
-- ---------------------------------------------------------------------------
create table reconfirmacao.respostas_ambiguas (
  id uuid primary key default gen_random_uuid(),
  internet_message_id text not null,
  graph_message_id text,
  graph_conversation_id text,
  remetente_email text,
  assunto text,
  recebido_em timestamptz,
  candidatas jsonb not null check (jsonb_typeof(candidatas) = 'array' and jsonb_array_length(candidatas) >= 2),
  situacao text not null default 'pendente' check (situacao in ('pendente', 'associada', 'descartada')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint respostas_ambiguas_internet_message_id_key unique (internet_message_id)
);

comment on table reconfirmacao.respostas_ambiguas is
  'M15: mensagens recebidas que casaram com mais de uma reserva e por isso NÃO foram associadas a nenhuma (sem hotel_replies, sem IA). 1 linha e 1 notificação por mensagem. O corpo não é guardado (recuperável pelo graph_message_id).';
comment on column reconfirmacao.respostas_ambiguas.candidatas is
  'Reservas candidatas: [{reservation_id, localizador, email_send_id|null, broker_send_id|null, origem, criterio}].';

create trigger respostas_ambiguas_set_updated_at
  before update on reconfirmacao.respostas_ambiguas
  for each row execute function reconfirmacao.set_updated_at();

alter table reconfirmacao.respostas_ambiguas enable row level security;

create policy respostas_ambiguas_select on reconfirmacao.respostas_ambiguas
  for select to authenticated
  using (reconfirmacao.is_active_authenticated_user());

revoke all on reconfirmacao.respostas_ambiguas from public, anon, authenticated, service_role;
grant select on reconfirmacao.respostas_ambiguas to authenticated;
grant select, insert, update on reconfirmacao.respostas_ambiguas to service_role;
