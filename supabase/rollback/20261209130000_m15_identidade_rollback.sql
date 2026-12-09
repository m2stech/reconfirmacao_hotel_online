-- Rollback PARCIAL do M15 (banco). PRÉ-REQUISITO: suspender ANTES o cron de
-- leitura de respostas (o código do M14 associa por "primeira processada
-- vence" e não enxerga acomodações). Ler antes: o retorno do código ao M14 NÃO é
-- plenamente seguro (PLAN M15 §12). Antes de rodar: importações suspensas
-- (IMPORTACAO_SUSPENSA=true), cron de leitura de respostas suspenso e Instant
-- Rollback da Vercel feito. Estratégia preferida: fix-forward.
--
-- Ordem: 1) view (20261209130200_audit_status_pre_m15.sql); 2) este script.
--
-- Tabelas, colunas e funções novas são aditivas e FICAM (reservation_rooms,
-- respostas_ambiguas, colunas de identidade, confirmacoes_acomodacoes):
-- removê-las apagaria a composição das reservas do M15. Este script só
-- devolve ao código do M14 o que ele precisa para funcionar: INSERT/UPDATE
-- de `authenticated` em reservations e a constraint (hotel_id, localizador)
-- — esta última apenas se não houver duplicidade (senão aborta).

begin;

-- Consulta de acompanhamento (rodar e guardar o resultado antes):
-- reservas do M15 com hotel+localizador repetido ou com mais de uma
-- acomodação — o código do M14 não as distingue/enxerga corretamente.
--
-- select r.id, r.localizador, r.hotel_id, r.data_checkin, r.data_checkout,
--        (select count(*) from reconfirmacao.reservation_rooms rr where rr.reservation_id = r.id) as acomodacoes
-- from reconfirmacao.reservations r
-- where r.identidade_versao is not null
--   and (exists (select 1 from reconfirmacao.reservations o
--                where o.id <> r.id and o.hotel_id = r.hotel_id and o.localizador = r.localizador)
--        or (select count(*) from reconfirmacao.reservation_rooms rr where rr.reservation_id = r.id) > 1
--        or exists (select 1 from reconfirmacao.reservation_rooms rr
--                   where rr.reservation_id = r.id and rr.quantidade_habitacoes > 1));

-- A RPC de importação deixa de ser chamável pelo navegador (a flag
-- IMPORTACAO_SUSPENSA é só do app; sem o índice único ela falharia de
-- qualquer forma, mas não fica exposta).
revoke execute on function reconfirmacao.importar_reserva(jsonb, jsonb) from authenticated;
revoke execute on function reconfirmacao.classificar_reservas(jsonb) from authenticated;

-- O código do M14 só INSERE reservas e atualiza as mesmas colunas manuais
-- (e hotel_id no merge) que o M15 já concede por coluna: devolve-se só o
-- INSERT. O UPDATE continua por coluna e o trigger de identidade continua
-- ativo — assinatura/agência/identidade_versao não voltam a ser editáveis.
-- O trigger exigir_assinatura_via_rpc também fica: o M14 grava reservas sem
-- assinatura (formato legado), que ele aceita.
grant insert on reconfirmacao.reservations to authenticated;
create policy reservations_insert on reconfirmacao.reservations
  for insert to authenticated
  with check (reconfirmacao.is_active_authenticated_user());

do $$
begin
  if exists (
    select 1 from reconfirmacao.reservations
    where hotel_id is not null and localizador is not null
    group by hotel_id, localizador having count(*) > 1
  ) then
    raise exception 'Há reservas distintas com o mesmo hotel+localizador: a constraint do M14 não pode voltar. Manter importações suspensas e corrigir para frente.';
  end if;
end $$;

drop index reconfirmacao.reservations_identidade_uniq;
alter table reconfirmacao.reservations
  add constraint reservations_hotel_id_localizador_key unique (hotel_id, localizador);

commit;
