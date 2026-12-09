-- M15 — estado acumulado das confirmações por acomodação.
--
-- `confirmacoes_acomodacoes` guarda, em cada resposta de reserva com mais de
-- uma acomodação ou com acomodação de mais de um quarto, o estado ACUMULADO
-- de todas as respostas da reserva até esta (todas as tratativas: envio ao
-- hotel, reenvios, cobranças, broker). Formato:
--   [{acomodacao, quantidade, reserva_confirmada, regime_alimentar_confirmado,
--     quartos_confirmados, numeros_confirmacao[], situacao}]
--   situacao: CONFIRMADA | PARCIAL | PENDENTE | RECUSADA
-- NULL = reserva de 1 acomodação com 1 quarto, reserva legada ou resposta
-- anterior ao M15 (comportamento atual preservado).
--
-- Aditiva, sem backfill. Endurecimento (achado do supabase-rls-reviewer no
-- M15, débito registrado no M14): a coluna nova define `confirmacao_parcial`
-- na view e a elegibilidade da leitura automática, então `authenticated`
-- deixa de poder inserir respostas pelo PostgREST. Só o job grava respostas,
-- sempre com service_role (process-batch → persist → queries.registrarResposta,
-- inclusive no botão "Verificar respostas agora").

alter table reconfirmacao.hotel_replies
  add column confirmacoes_acomodacoes jsonb
    check (confirmacoes_acomodacoes is null or jsonb_typeof(confirmacoes_acomodacoes) = 'array');

comment on column reconfirmacao.hotel_replies.confirmacoes_acomodacoes is
  'M15: estado acumulado das confirmações por acomodação após esta resposta. NULL = reserva de 1 acomodação/1 quarto, legada ou resposta anterior ao M15.';

revoke insert on reconfirmacao.hotel_replies from authenticated;
drop policy if exists hotel_replies_insert on reconfirmacao.hotel_replies;
