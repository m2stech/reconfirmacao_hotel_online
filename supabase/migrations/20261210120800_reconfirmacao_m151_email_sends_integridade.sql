-- M15.1 — correção de auditoria independente (Codex, revisão final, achado A2).
--
-- `email_sends.graph_message_id`/`graph_conversation_id`/
-- `internet_message_id`/`sent_at_graph` são evidência de envio e de
-- correlação para a leitura centralizada (envio vigente por
-- `created_at`/`sent_at_graph`, correlação por conversa/cabeçalho/assunto e
-- pelo índice de `mailbox-data.ts`) — exatamente a mesma classe de risco já
-- corrigida em `broker_sends` (migration 20261210120600): a migration
-- 20261020174225/20261022123000 (ambas anteriores ao papel de evidência que
-- `email_sends` passou a ter no M15.1) deram a `authenticated` INSERT/UPDATE
-- irrestrito na tabela. Isso permitia que um consultor, chamando o
-- PostgREST diretamente (fora do código da aplicação), inserisse ou
-- alterasse uma linha com `graph_message_id`/`graph_conversation_id`/
-- `internet_message_id`/`sent_at_graph` arbitrários, fabricando evidência de
-- envio/correlação para uma reserva qualquer.
--
-- Correção: as três rotinas que gravam email_sends com evidência do Graph
-- (`executarEnvioEregistrar` em src/features/email-sends/send.ts;
-- src/app/api/email-sends/[id]/responder/route.ts; o job de cobrança em
-- src/features/hotel-replies/collection.ts, que já usava service_role)
-- passam todas a usar createServiceRoleClient() — authenticated não precisa
-- mais de nenhum grant de escrita nesta tabela, só SELECT (histórico
-- exibido na UI e usado pelo índice da leitura).
revoke insert, update on reconfirmacao.email_sends from authenticated;
grant insert, update on reconfirmacao.email_sends to service_role;

comment on table reconfirmacao.email_sends is
  'Histórico de envios ao hotel, por reserva. Escrita só por service_role (Codex A2, revisão final: graph_message_id/graph_conversation_id/internet_message_id/sent_at_graph são evidência de envio e correlação da leitura — authenticated não pode fabricar um registro "enviado" com ids arbitrários). authenticated mantém SELECT para o histórico na UI e para o índice da leitura.';
