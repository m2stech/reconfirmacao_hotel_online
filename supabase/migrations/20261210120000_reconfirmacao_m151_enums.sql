-- M15.1 (1/5) — valores de enum e tipos novos. Migration própria porque um
-- valor novo de enum só pode ser USADO depois do commit da transação que o
-- criou (as migrations seguintes já o utilizam).
--
-- - hotel_reply_interpretation_method: `aviso_automatico` (recebimento,
--   chamado, ausência — registrado sem efeito operacional) e `falha_entrega`
--   (devolução — mantém o comportamento anterior: revisão humana). Antes do
--   M15.1 as duas eram gravadas como `ia` (persist.ts).
-- - email_send_kind: `cobranca` (cobrança automática 1/3–3/3). Antes era
--   `reenvio`, igual ao reenvio manual de um envio com erro.
-- - notificacao_tipo: `nova_comunicacao` (resposta relevante em reserva com
--   status manual) e `falha_leitura` (mensagem que esgotou as tentativas).
-- PRD §4.6.

alter type reconfirmacao.hotel_reply_interpretation_method add value if not exists 'aviso_automatico';
alter type reconfirmacao.hotel_reply_interpretation_method add value if not exists 'falha_entrega';
alter type reconfirmacao.email_send_kind add value if not exists 'cobranca';
alter type reconfirmacao.notificacao_tipo add value if not exists 'nova_comunicacao';
alter type reconfirmacao.notificacao_tipo add value if not exists 'falha_leitura';

create type reconfirmacao.criterio_correspondencia as enum (
  'conversa',            -- conversationId do Exchange
  'cabecalho',           -- In-Reply-To/References
  'assunto',             -- assunto original ou localizador Snow no assunto
  'localizador_externo'  -- localizador externo da acomodação (broker em conversa nova)
);

create type reconfirmacao.leitura_falha_situacao as enum ('pendente', 'esgotada', 'reprocessada', 'descartada');

create type reconfirmacao.notificacao_email_status as enum (
  'nao_aplicavel',  -- notificação criada fora da fila (notificar(): e-mail já tentado na hora)
  'pendente',
  'enviando',
  'enviado',
  'falhou'
);
