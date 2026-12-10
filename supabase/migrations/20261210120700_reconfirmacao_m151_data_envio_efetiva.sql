-- M15.1 — correção de auditoria independente (Codex, achado médio).
--
-- `email_sends.created_at`/`broker_sends.created_at` são o instante de
-- PERSISTÊNCIA no banco (depois de criar o rascunho, chamar /send e buscar
-- metadados no Graph) — não o instante em que o Graph de fato enviou
-- (`sentDateTime`). Em "mensagem é posterior ao envio" (envioVigente,
-- candidatasPorLocalizadorExterno), o gap normalmente é de segundos, mas
-- uma resposta automática extremamente rápida do fornecedor, combinada com
-- latência de rede/fila na escrita no banco, podia (em teoria) chegar com
-- `recebido_em` < `created_at`, descartando um envio que na realidade já
-- tinha sido enviado antes da resposta.
--
-- Coluna nova, nullável (legado sem valor = usa created_at, sem mudança de
-- comportamento). Preenchida pelo backend a partir do `sentDateTime` que o
-- Graph devolve ao confirmar o envio — nunca pelo client.
alter table reconfirmacao.email_sends add column sent_at_graph timestamptz;
alter table reconfirmacao.broker_sends add column sent_at_graph timestamptz;

comment on column reconfirmacao.email_sends.sent_at_graph is
  'Instante de envio reportado pelo Graph (sentDateTime), quando disponível. NULL no legado e em qualquer envio cujo GET de metadados falhou — nesse caso created_at (persistência) continua sendo o melhor proxy disponível.';
comment on column reconfirmacao.broker_sends.sent_at_graph is
  'Mesmo propósito de email_sends.sent_at_graph, para o envio de cópia ao broker.';
