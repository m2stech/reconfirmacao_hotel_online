-- M14 (RF03) — metadados das respostas recebidas, para o histórico completo
-- de comunicação (exportação em PDF prevista no M17).
--
-- Aditiva e compatível com o histórico:
-- - todas as colunas novas são NULLABLE e sem default: registros anteriores
--   ao M14 ficam com NULL ("não capturado"), nunca com valor inventado;
-- - `origem = 'indeterminada'` é diferente de NULL: significa que a resposta
--   foi avaliada pelo M14 e não havia evidência suficiente para classificar;
-- - sem backfill: remetente/assunto nunca foram persistidos e a origem
--   depende de qual conversa casou na leitura do Graph — informação que não
--   existe no banco. Preencher exigiria Graph/OpenAI retroativos (vedado pelo
--   PRD M14 §5.4) ou inventar dado.
-- - recebido_em, internet_message_id (unique), email_send_id e a
--   deduplicação existente não mudam.
--
-- RLS: nenhuma policy nova. As policies de hotel_replies são por linha
-- (select/insert para usuário ativo) e os grants são por tabela — cobrem as
-- colunas novas automaticamente. O job de leitura grava via service_role;
-- o grant/policy de INSERT para `authenticated` é anterior ao M14 e foi
-- mantido (revisão registrada como débito técnico no CHANGELOG).

create type reconfirmacao.reply_origin as enum ('hotel', 'broker', 'indeterminada');

alter table reconfirmacao.hotel_replies
  add column remetente_email text,
  add column remetente_nome  text,
  add column assunto         text,
  add column origem          reconfirmacao.reply_origin,
  add column broker_send_id  uuid references reconfirmacao.broker_sends (id) on delete set null;

create index hotel_replies_broker_send_id_idx on reconfirmacao.hotel_replies (broker_send_id);

-- Coerência: broker_send_id só existe em resposta de origem broker. (O
-- inverso — origem broker exige broker_send_id — não é imposto: o
-- `on delete set null` o quebraria.)
alter table reconfirmacao.hotel_replies
  add constraint hotel_replies_broker_send_id_origem_check
  check (broker_send_id is null or origem = 'broker');

comment on type reconfirmacao.reply_origin is
  'Origem de uma resposta recebida (M14): hotel, broker ou indeterminada (sem evidência suficiente nos vínculos com o envio).';

comment on column reconfirmacao.hotel_replies.remetente_email is
  'Endereço do remetente (from) da mensagem recebida. NULL em registros anteriores ao M14.';
comment on column reconfirmacao.hotel_replies.remetente_nome is
  'Nome de exibição do remetente (from.emailAddress.name). NULL em registros anteriores ao M14 ou quando o Graph não informa.';
comment on column reconfirmacao.hotel_replies.assunto is
  'Assunto da mensagem recebida. NULL em registros anteriores ao M14.';
comment on column reconfirmacao.hotel_replies.origem is
  'Origem da comunicação determinada pelos vínculos com o envio (conversationId, In-Reply-To/References, assunto; remetente exato só como desempate). NULL = não capturado (anterior ao M14); indeterminada = sem evidência suficiente.';
comment on column reconfirmacao.hotel_replies.broker_send_id is
  'Envio ao broker ao qual a resposta foi correlacionada, quando origem = broker.';
