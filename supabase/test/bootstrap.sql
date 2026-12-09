-- Bootstrap do banco de teste local (PGlite) — reproduz SÓ o que as
-- migrations de `reconfirmacao` usam do projeto Supabase compartilhado:
-- papéis do PostgREST, `auth.uid()`/`auth.role()` (mesma definição do
-- Supabase, lendo `request.jwt.claims`), `auth.users` e `public.profiles`
-- (TripQuote). Nunca aplicado fora do PGlite.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator nologin noinherit;
grant anon, authenticated, service_role to authenticator;

create schema auth;
create table auth.users (id uuid primary key, email text);

create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;

create type public.user_role as enum ('consultant', 'admin');
create table public.profiles (
  id uuid primary key references auth.users(id),
  email text not null,
  full_name text,
  role public.user_role not null default 'consultant',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
-- Mesma regra de leitura de produção (TripQuote): o próprio perfil (se
-- ativo) ou qualquer perfil para admin.
create function public.current_user_role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;
create function public.current_user_is_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select active from public.profiles where id = auth.uid()), false)
$$;
create policy profiles_select_own_or_admin on public.profiles for select
  using (((id = auth.uid()) and public.current_user_is_active()) or (public.current_user_role() = 'admin'));
grant usage on schema public to anon, authenticated, service_role;
grant select on public.profiles to authenticated, service_role;

-- TripQuote: log de auditoria original (a migration 20261110120000 copia os
-- registros deste domínio para reconfirmacao.audit_log).
create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
