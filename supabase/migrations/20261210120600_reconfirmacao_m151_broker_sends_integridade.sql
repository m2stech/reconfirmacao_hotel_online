-- M15.1 — correção de auditoria independente (Codex, achado alto A2).
--
-- broker_sends.status/graph_conversation_id/internet_message_id/
-- graph_message_id passaram a ser evidência de correlação para a leitura
-- centralizada (critério localizador_externo, PRD M15.1 §4.6): uma resposta
-- do fornecedor pode ser vinculada a uma reserva com base num envio ao
-- broker "bem-sucedido" cujo id de conversa/mensagem bate com o da resposta.
--
-- A migration 20261103130814 (M14, anterior ao M15.1) deu a `authenticated`
-- INSERT irrestrito em broker_sends — correto na época, porque a tabela só
-- alimentava o histórico de cópias ao broker, sem papel em correlação. Hoje
-- isso permite que qualquer consultor INSIRA uma linha com
-- status='enviado' e um graph_conversation_id/internet_message_id
-- arbitrário, fabricando evidência de correlação para uma mensagem futura
-- qualquer (contorna a aprovação administrativa dos domínios de resposta,
-- que só vale quando a correlação É pelo localizador externo — a por
-- conversa/cabeçalho nem olha domínio).
--
-- Correção: a única rotina que grava broker_sends
-- (registrarEnvioBroker, chamada por src/app/api/reservations/[id]/
-- enviar-para-broker/route.ts) passa a usar createServiceRoleClient() —
-- authenticated não precisa mais de nenhum grant de escrita nesta tabela,
-- só SELECT (histórico exibido na UI).
revoke insert, update on reconfirmacao.broker_sends from authenticated;
grant insert, update on reconfirmacao.broker_sends to service_role;

comment on table reconfirmacao.broker_sends is
  'Histórico de cópias da reconfirmação enviadas ao Broker, por reserva. Escrita só por service_role (Codex A2: status/graph_* são evidência de correlação do critério localizador_externo — authenticated não pode fabricar um registro "enviado" com ids arbitrários). authenticated mantém SELECT para o histórico na UI.';
