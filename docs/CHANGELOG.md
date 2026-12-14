# CHANGELOG — Reconfirmação de Hotéis (Web)

Histórico de mudanças pós-lançamento. `docs/PLAN.md` cobre a construção inicial (Milestones 0–13) e está concluído; a partir daqui, toda melhoria, correção ou débito técnico entra aqui, em ordem cronológica reversa (mais recente no topo).

Formato de cada entrada: data, título curto, o que mudou e por quê (não só o "o quê" — commits já contam isso).

---

## 2026-12-14 — Correção emergencial: `gpt-5-nano` desativado pela OpenAI (falha de leitura em toda resposta que precisava de IA)

Evelyn Travassos reportou pelo e-mail (thread "Reconfirmação de Hotéis | Exportação do histórico completo de comunicações em PDF") respostas de hotel normais — "sem prints, mensagem no corpo do email" — aparecendo como falha de leitura no dashboard, a partir de 11/12/2026 à noite, reincidente em 12/12, 13/12 e 14/12.

**Causa raiz.** A OpenAI desativou o modelo `gpt-5-nano` em **2026-12-11** (https://developers.openai.com/api/docs/deprecations). Toda chamada de `interpretarRespostaIA`/`traduzirTextoIA` passou a retornar HTTP 404 `model_not_found`; como é erro 4xx (permanente), `mailbox-reader.ts` esgota na 1ª tentativa e grava em `reconfirmacao.leitura_falhas` com `situacao = 'esgotada'` — gerando a notificação "falha ao processar uma mensagem" mesmo para e-mails perfeitamente normais. **14 mensagens** (2026-12-11T18:25 a 2026-12-14T08:15) ficaram presas nesse estado; nenhuma resposta de hotel foi perdida (a listagem/decisão continuou funcionando — só a etapa de IA falhava), mas nenhuma delas foi interpretada/registrada em `hotel_replies` até esta correção.

**Correção.** `src/lib/openai/client.ts`: modelo trocado para **`gpt-6-luna`** (substituto oficialmente recomendado pela OpenAI para `gpt-5-nano`), agora configurável via env var `OPENAI_MODEL` (padrão `gpt-6-luna`) para a próxima depreciação não exigir deploy de código. Preço por modelo em `PRECOS_POR_MODELO` (US$ 0,10/1M input, US$ 0,50/1M output para `gpt-6-luna` — 2x a 2,5x o preço de `gpt-5-nano`, conferido em https://developers.openai.com/api/docs/models/gpt-6-luna); o módulo falha no boot se `OPENAI_MODEL` apontar para um modelo sem preço cadastrado, para nunca contabilizar custo errado em silêncio. **Nota técnica**: no diagnóstico inicial outro agente de IA (ChatGPT, fora deste projeto) sugeriu `gpt-5.4-nano` como substituto; a própria tabela de depreciações da OpenAI mostra que `gpt-5.4-nano` já está marcado "Deprecated" (desligamento 01/04/2027) e aponta `gpt-6-luna` como substituto também dele — por isso a escolha final foi `gpt-6-luna` diretamente, validada contra a página oficial antes de aplicar.

**Validação antes do deploy.** Chamada real à API da OpenAI (chave de produção) confirmando: (1) `gpt-5-nano` de fato retorna `model_not_found` (reprodução do bug); (2) `gpt-6-luna` responde 200 em `/v1/chat/completions` com `response_format: json_schema, strict: true` usando o `SCHEMA_INTERPRETACAO` real do projeto e um e-mail de hotel sintético — saída validável pelo schema, números de confirmação e regime alimentar extraídos corretamente; (3) `traduzirTextoIA` (sem schema) também funciona. Suíte completa (485 testes — nenhum dependia do valor exato das constantes de preço) e `tsc --noEmit` limpos após a troca.

**Deploy.** Commit `0a75a8d`, push para `main`, deploy automático da Vercel promovido a produção (`dpl_TZXG6T24dc3bduR6rREHpBrWxTU7`, `reconfirmacao-hotel-online.vercel.app`). Confirmado chamando `/api/jobs/ler-respostas` manualmente logo após: `chamadasIA: 1`, `custoIAUsd: 0.00062`, `falhas: 0` — IA funcionando em produção com o modelo novo.

**Reprocessamento das 14 mensagens presas.** Reabertas via a RPC administrativa `decidir_falha_leitura` (decisão "reprocessar", a mesma usada pela tela de administração "Leitura da caixa" — nenhum caminho de gravação novo, nenhum bypass do trigger `exigir_gravacao_pela_leitura`), e processadas pelo próprio job de produção em 4 execuções sucessivas (o reprocessamento tem orçamento de tempo próprio por execução, dentro do prazo de 45 s). Resultado: **14 de 14 interpretadas e registradas em `hotel_replies`** (todas por IA, zero fallback regex necessário), nenhuma falha remanescente. Reservas afetadas (10, algumas com mais de uma mensagem presa):

| Localizador | Hotel | Status manual preexistente |
|---|---|---|
| K22443 | Mont Blanc Diamond Flat. | — |
| 141HT2 | Cross Hotel Kyoto (2 mensagens) | — |
| 4CZW6P | Tivoli President Milano | — |
| YH66NQ | Prodigy Santos Dumont by Wish | — |
| 5K2K1F | Crowne Plaza Copenhagen Towers by IHG | — |
| P4XN2C | HF Fénix Porto | AGUARDANDO_RESPOSTA |
| BP326R | Hotel Soho Boutique Congreso (2 mensagens) | — |
| HG7TRM | Aloft by Marriott San Jose Cupertino | CONFIRMADA |
| RHG2P4 | Caesars Palace | CONFIRMADA |
| 8TN85F | Ibis Petrolina (2 mensagens) | RESERVA_CANCELADA |

Nas 4 reservas com status manual preexistente (`P4XN2C`, `HG7TRM`, `RHG2P4`, `8TN85F`), o status não foi alterado pela gravação (`registrar_resposta` nunca escreve `status_manual`): a notificação gerada para cada uma foi `nova_comunicacao` ("resposta recebida após o status definido manualmente"), nunca `revisao_humana`, e cada uma com `chave` própria (`resposta:<internet_message_id>:nova_comunicacao`) — sem risco de notificação duplicada mesmo com as 4 execuções de reprocessamento. As 10 reservas sem status manual seguiram o fluxo normal (`revisao_humana` quando a interpretação indicou revisão, silenciosa quando não).

**Verificação pós-correção.** Nenhuma nova entrada em `leitura_falhas` desde o deploy (consultado às 13:38 UTC, ~6 min e 6 execuções depois); todas as execuções pós-deploy reportam `falhas: 0, falhasEsgotadas: 0`, com 2 chamadas de IA reais bem-sucedidas em mensagens novas (não relacionadas às 14) chegadas nesse intervalo. Diagnóstico considerado encerrado.

---

## 2026-12-10 — M16: exportação completa do histórico de comunicações em PDF

Evelyn Travassos (04/12/2026): o botão "Baixar PDF" trazia só a última resposta recebida — nesse formato não dava para entender as tratativas realizadas com o hotel/fornecedor. PRD M16 v1.0 aprovado; plano técnico revisado com o usuário (logo só texto, sem asset dedicado; dedupe de citação só exato) e homologação visual de 3 PDFs sintéticos aprovada antes deste merge.

**O que mudou.** O antigo `hotel-replies/export-pdf.ts` gerava um PDF por resposta individual (um botão dentro do loop de `hotel_replies`, só na mais recente de cada envio, fonte padrão do jsPDF, sem cabeçalho/rodapé/paginação). Substituído por um único botão "Baixar PDF" no cabeçalho de `ReservationDetailDialog`, que gera um documento com a reserva, suas acomodações/confirmações (dados já consolidados do M15, sem recálculo) e **todo** o histórico de comunicações — envios ao hotel, reenvios, cobranças, respostas do hotel, encaminhamentos ao broker, respostas do broker, avisos automáticos e falhas de entrega — numa única linha do tempo cronológica.

**Módulos novos (`src/features/audit/`):**
- `comunicacoes-historico.ts`: normaliza `email_sends`+`hotel_replies`+`broker_sends` (já retornados por `/api/audit/[id]`) numa lista única ordenada por data efetiva. Nunca lê `respostas_ambiguas`. Confirmado (e coberto por teste) que não há risco de duplicação de resposta de broker pelos dois vínculos existentes (`email_send_id`/`broker_send_id`): `hotel_replies` só se aninha sob `email_send_id` — o envio ao hotel vigente no recebimento, M15.1 — mesmo quando `origem = 'broker'`; `broker_sends` nunca carrega respostas aninhadas nesta query. Dedupe defensivo por `id` mantido mesmo assim.
- `html-para-texto-completo.ts`: conversor HTML→texto próprio da exportação, deliberadamente diferente de `hotel-replies/text.ts` (que corta histórico citado para fins de **interpretação** da resposta). Este preserva tudo — parágrafos, listas, tabelas, conteúdo dentro de `<blockquote>`, entidades HTML nomeadas (acentos PT/ES) e numéricas — porque o PRD proíbe truncar o histórico exportado.
- `citacao.ts`: único mecanismo de redução de conteúdo admitido (RF08.3/8.4) — corta o final de uma mensagem de saída só quando é cópia **exata** de uma mensagem já exibida antes no mesmo PDF, substituindo por uma referência ("conteúdo idêntico ao da comunicação nº X"); qualquer caso incerto preserva o texto completo. Validado nos 3 PDFs sintéticos: a cobrança do cenário 2 e o reenvio/cobrança/encaminhamento do cenário 3 deduplicam corretamente contra a mensagem mais recente idêntica.
- `acomodacoes.ts`: tipos e formatação de acomodações/confirmações (`formatarData`, `descreverEstado`) extraídos de `ReservationDetailDialog` para reuso sem duplicar a regra entre o diálogo e o PDF.
- `export-historico-pdf.ts` + `pdf-utils.ts`: renderizador jsPDF com identidade visual SNOW (navy `#122b45`/azul `#008fbd`/laranja `#f26522`, cabeçalho e rodapé com "Página X de Y" em todas as páginas) e fonte **DejaVu Sans** (Unicode amplo, licença Bitstream Vera) embutida via `addFileToVFS`/`addFont`, carregada por `fetch("/fonts/DejaVuSans*.ttf")` — arquivos em `public/fonts/`, ~700 KB cada, carregados só sob demanda (import dinâmico do jsPDF, igual ao módulo anterior). Falha no carregamento da fonte cai, silenciosamente, para a fonte padrão do jsPDF (WinAnsi, cobre PT/ES/EN) em vez de quebrar a exportação. Cada tipo de evento tem uma tag textual (`[ENVIADO AO HOTEL]`, `[RECEBIDO DO HOTEL]`, `[COBRANÇA]`, `[ENCAMINHADO AO BROKER]`, `[RECEBIDO DO BROKER]`, `[AVISO AUTOMÁTICO]`, `[FALHA DE ENTREGA]`) além da cor da barra lateral, para permanecer legível em preto e branco. `construirHistoricoPdf` (monta o documento) e `baixarHistoricoComoPdf` (soma o `doc.save(...)`) foram separados para permitir gerar o PDF fora do navegador (script de homologação).

**Falha de leitura nunca vira "sem histórico" (ponto levantado explicitamente pelo usuário na aprovação do plano).** Antes, um erro na consulta de `email_sends`/`broker_sends` em `/api/audit/[id]` virava silenciosamente `[]` (só `console.error`) — indistinguível de uma reserva sem nenhuma comunicação. A rota agora calcula `comunicacoesIncompletas = Boolean(erroEnvios || erroEnviosBroker)` e devolve no payload; `ReservationDetailDialog` recusa gerar o PDF (toast de erro) enquanto essa flag estiver ligada, em vez de produzir um documento com histórico aparentemente vazio. A mesma rota passou a devolver também `statusAtual` (da view `audit_status`, sem recalcular) e `usuarioResponsavel` (de `public.profiles`, para o rodapé do PDF — RF09.2).

**Removido:** `src/features/hotel-replies/export-pdf.ts` (exportação por resposta individual) e os botões "Baixar PDF" dentro do loop de respostas em `ReservationDetailDialog`.

**Homologação.** `scripts/gerar-pdfs-homologacao-m16.ts` (não faz parte do build nem da suíte — roda sob demanda via `vite-node`, dados 100% sintéticos) gerou os 3 PDFs do PRD §14.1: (1) reserva simples confirmada; (2) múltiplas acomodações com confirmação parcial, broker sem histórico de troca; (3) histórico extenso — hotel, Snow e broker, com reenvio após bounce, aviso automático, cobrança com dedupe de citação e encaminhamento ao broker, 2 páginas com paginação correta. Lidos e aprovados visualmente pelo usuário antes deste merge.

**Verificação.** Suíte completa (485 testes, incluindo toda a regressão de M14/M15/M15.1), `tsc --noEmit`, `eslint .` e `next build` — todos limpos. Nenhuma migration, nenhuma chamada nova a Microsoft Graph/OpenAI/Tavily, nenhuma alteração em M14/M15/M15.1.

**Débito técnico já registrado (sem correção neste milestone, por instrução explícita do usuário):** `authenticated` continua com INSERT em `hotel_replies` — ver entrada existente em "Débito técnico conhecido"; um dado forjado por esse caminho chegaria também ao PDF deste milestone.

---

## 2026-12-10 — Adequação de infraestrutura: remoção do Cron redundante da Vercel

Autorização recebida: o n8n é o único agendador oficial do projeto. A entrada anterior ("M15.1: implantação em produção") havia reportado, sem corrigir, que `vercel.json` ainda declarava `crons` para as mesmas três rotas que o n8n já aciona (`enviar-pendentes`/`cobrar-hoteis` no mesmo horário exato; `ler-respostas` 1x/dia, redundante com o disparo de 15 min do n8n), e que `enviar-pendentes`/`cobrar-hoteis` não têm lease nem lock contra execução concorrente. Esta entrada registra a correção pontual autorizada.

**Alteração:** `crons` removido integralmente de `vercel.json` (arquivo passa a `{}` — nenhuma outra configuração nativa de agendamento da Vercel existia no projeto; verificado que não há `crons` em nenhum outro `vercel.json`/config e que o projeto na Vercel não tinha nenhum outro Cron Job cadastrado fora do que vinha desse arquivo). Os três endpoints (`enviar-pendentes`, `ler-respostas`, `cobrar-hoteis`), sua autenticação (`CRON_SECRET` via `requisicaoAutenticadaComoCron`) e toda regra de negócio foram preservados sem alteração — só os comentários de documentação no topo de cada rota (e em `cron-auth.ts`/`middleware.ts`) foram corrigidos de "Vercel Cron" para "agendador externo (n8n)", sem tocar lógica.

**Débito técnico registrado (futuro, fora do escopo desta correção):** `enviar-pendentes` (`batch-send.ts`) e `cobrar-hoteis` (`collection.ts`) continuam sem lease/lock algum contra execução concorrente da mesma rota — hoje isso só importava pela duplicidade Vercel+n8n (já eliminada); mas o risco de concorrência interna ao próprio n8n (reexecução manual, retry, timeout de 55s com nova tentativa) continua existindo e não foi tratado aqui, por instrução explícita ("não implementar novos mecanismos de lock").

**Verificação pós-deploy.** Commit `c905e0c`, push para `main`, deploy automático da Vercel promovido a produção (`dpl_jJK7ZVTS22M4GEywYBxCRrDR2Pt3`, `reconfirmacao-hotel-online.vercel.app`). `vercel inspect` do novo deployment (resumo e build logs) não mostra nenhuma seção/menção de Cron Jobs, consistente com `vercel.json` vazio (`{}`); `vercel project inspect` também não lista nenhum cron associado ao projeto. Nenhum job de envio/cobrança foi disparado manualmente para teste, por instrução explícita.

---

## 2026-12-10 — M15.1: implantação em produção (encerramento do milestone)

Autorização recebida para executar o procedimento de implantação (migrations, merge, deploy, reativação) documentado na entrada anterior. Executado integralmente nesta sessão, nesta ordem, sem incidentes.

**Pré-checagem.** Nenhuma execução antiga em andamento (sem risco de colisão: horário da aplicação das migrations, 15h18 UTC, fora das janelas do Cron diário — 10h e 11h UTC — por margem de >18h). Schema `reconfirmacao` confirmado como pré-M15.1 (13 tabelas do M1–M15 presentes; nenhuma tabela nova do M15.1; enums sem os valores novos) antes de aplicar qualquer migration — a listagem de migrations da Management API não reflete essa história porque as migrations deste sistema sempre foram aplicadas via execução direta de SQL (não pelo endpoint de migrations versionado), então a verificação foi feita direto no catálogo do Postgres, não na lista de versões.

**Migrations aplicadas (produção, via Management API, uma de cada vez, nesta ordem):** `20261210120000` (enums) → `20261210120100` (estrutura: `leitura_caixa`, `leitura_falhas`, `leitura_execucoes`, triggers de integridade e de exigência de gravação pela leitura) → `20261210120200` (RPCs) → `20261210120300` (view `audit_status` nova) → `20261210120400` (admin) → `20261210120500` (reclassificação do legado — guarda de contagem validada: 13 "Mensagem automática" na produção, igual ao esperado; resultado 5 `aviso_automatico` + 6 `falha_entrega` = 11 reclassificadas, igual ao diagnóstico) → `20261210120600` (integridade `broker_sends`) → `20261210120700` (`sent_at_graph`) → `20261210120800` (integridade `email_sends`). Todas sem erro, sem abort de guarda.

**Resultado da homologação em produção (antes/depois, §11.3).** Comparação `audit_status` real, 90 reservas, antes e imediatamente depois de aplicar as migrations estruturais e de dados: **zero mudança de status**; 5 diferenças, todas do mesmo formato esperado (`last_hotel_reply_id` que a view antiga escondia por causa da âncora e a nova expõe, com o `reserva_confirmada` correspondente) — exatamente o comportamento do §10.3 ("informação operacional nunca some"), conferido reserva a reserva, nenhuma inesperada. Grants confirmados: `authenticated` só com SELECT em `email_sends`; `service_role` com INSERT/UPDATE/SELECT. Triggers `hotel_replies_exigir_gravacao_pela_leitura` e `respostas_ambiguas_exigir_gravacao_pela_leitura` confirmados ativos.

**Desempenho da `audit_status` nova (medição real, não estimativa).** `EXPLAIN (ANALYZE, BUFFERS)` direto em produção: **Execution Time 10.9 ms**, Planning Time 6.0 ms, 100% cache hit (3.452 buffers, todos `shared hit`, zero leitura de disco). Consistente com a estimativa da entrada anterior (8.3 ms na view antiga).

**Merge e deploy.** Merge `--no-ff` de `feat/m15-1-captura-respostas` em `main`: commit `ddbac3c` (15 commits, sem conflito — branch era fast-forward de `main`). Push para `origin/main`; deploy automático da Vercel (integração Git) promovido à produção. Suíte completa (453 testes), `tsc --noEmit` e `next build` reexecutados em `main` pós-merge: todos limpos.

**Reativação controlada.** `LEITURA_BLOQUEADA=true` definida na Vercel ANTES do deploy (efetiva só a partir do código novo — ver achado A5 da entrada anterior); confirmada em produção (`GET /api/jobs/ler-respostas` com `CRON_SECRET` real → 503 "em manutenção"). `leitura_caixa` inicializada (`inicializar_leitura_caixa`): cursor = deploy − 48h, `inicio_processamento_automatico` = instante do deploy, sem lease. Flag removida (redeploy necessário para a Vercel aplicar a remoção às funções já em execução — confirmado: a primeira chamada após remover a variável ainda respondia 503 até o redeploy).

**Primeira execução real em produção (homologação pós-deploy, não simulação).** `GET /api/jobs/ler-respostas` com `CRON_SECRET` real, HTTP 200: 90 mensagens encontradas na janela de 48h, 31 processadas, 6 já conhecidas, 53 nossas, 26 sem correspondência, 5 anteriores ao corte (corretamente delegadas à recuperação, não gravadas), **0 registradas** (nenhuma resposta nova nessa janela recente — esperado, dado que o replay do dia já tinha coberto o histórico até agora), **zero ambíguas, zero domínio não reconhecido, zero `sem_envio_vigente`, zero falhas**, 0 chamadas de IA (custo zero), reconciliação longa concluída sem achados, outbox sem notificações pendentes, **cursor avançou** (de 2026-12-08 15:25 para 2026-12-10 14:38 UTC) e o lease foi liberado corretamente ao final (`lease_token`/`lease_ate` voltam a `null`). Execução registrada em `leitura_execucoes` (9 segundos de duração). Nenhum e-mail real foi enviado a hotel nenhum (a leitura nunca envia; o outbox só envia notificação interna, e não houve nenhuma pendente nesta execução).

**Agendadores.** **Correção registrada em 2026-12-10, logo após esta entrada ser escrita:** o parágrafo original aqui afirmava, incorretamente, que não havia agendador externo em produção — presunção errada, feita sem verificar a infraestrutura real. **O agendamento de produção é feito por uma instância externa de n8n**, com três workflows chamando as rotas por HTTP autenticado (timeout 55s): `enviar-pendentes` (`0 10 * * *`), `ler-respostas` (`*/15 * * * *` — a cada 15 min, como a arquitetura original do PRD sempre previu), `cobrar-hoteis` (`0 12 * * *`). `vercel.json` também declara cron para as três rotas (`0 10 * * *`, `0 11 * * *`, `0 12 * * *`) — **redundante** com o n8n desde que ele existe; `enviar-pendentes` e `cobrar-hoteis` ficam com DOIS disparos automáticos no mesmo horário exato (10h e 12h UTC), um da Vercel e um do n8n. Risco de execução concorrente da mesma rota no mesmo instante — para `ler-respostas` isso já é seguro (lease com token, a segunda chamada simultânea recebe "ocupada"); **verificado que `enviar-pendentes` (`batch-send.ts`) e `cobrar-hoteis` (`collection.ts`) NÃO têm lease nem lock algum — qualquer concorrência (dois disparos simultâneos, Vercel + n8n no mesmo segundo) processaria o mesmo lote duas vezes em paralelo**, com risco real de reenvio/cobrança duplicada se as duas execuções lerem o "pendente" antes de qualquer uma escrever. Reportado para decisão do usuário (remover o cron de `vercel.json`, já que o n8n cobre as três rotas, e/ou adicionar lease às outras duas rotas); nenhuma alteração de código feita agora, por instrução explícita.

**Débitos técnicos remanescentes (aceitos, não bloqueantes):**
- Recuperação histórica (mensagens perdidas antes deste deploy) permanece fora de escopo, aguardando autorização separada; scripts de escrita continuam bloqueados.
- Resíduos de A3 (teto de reanálise cobre só alguns tipos de campo) e A4 (orçamento de IA/transacionalidade/validação por associação da reinterpretação) ficam como pendências específicas da recuperação histórica.
- ~~Sem agendador externo de 15 min~~ **Removido em 2026-12-10** — existe agendador externo (n8n), ver correção acima.
- ~~Cron redundante em `vercel.json`~~ **Removido em 2026-12-10** — `crons` eliminado de `vercel.json` (ver entrada "Adequação de infraestrutura" acima). O n8n é o único agendador. Débito técnico real remanescente: `enviar-pendentes`/`cobrar-hoteis` ainda sem lease/lock contra concorrência interna do próprio n8n (retry/reexecução manual).

**Commit do merge:** `ddbac3c`. **Status do deploy:** Ready, produção, alias `reconfirmacao-hotel-online.vercel.app` promovido. **M15.1 encerrado. M16 liberado para planejamento.**

---

## 2026-12-10 — M15.1: encerramento — correções finais de C1/A1/A2/A5 (commit final abaixo)

Decisão de escopo do usuário: a recuperação histórica deixa de ser requisito para encerrar o M15.1 ou iniciar o M16 — passa a ser atividade de manutenção independente, posterior à implantação. Esta entrega corrige **exclusivamente** C1, A1, A2 e A5, reproduzindo os três cenários exatos que o Codex reproduziu contra o commit `be5b918` (verdict "REPROVADO PARA IMPLANTAÇÃO"). C2 e A6 permanecem encerrados (entrada anterior). Os resíduos de A3/A4 (teto de reanálise para vários tipos de campo; orçamento de IA/transacionalidade/validação por associação da reinterpretação) ficam registrados como pendências **específicas da recuperação histórica**, que continua bloqueada de produção até autorização e resolução delas; o orçamento de 30 chamadas de IA da recuperação é preservado.

**C1 — paginação sem progresso com páginas inteiramente empatadas.** Reproduzido o cenário exato: 3+ páginas com o MESMO `receivedDateTime`, cada requisição levando 16 s, prazo de 45 s — a listagem anterior retinha a página inteira na borda (mescla com a próxima) e, com várias páginas seguidas inteiramente empatadas, a retenção se acumulava indefinidamente e a execução esgotava o prazo sem processar nada; a retomada reiniciava da mesma página. Corrigido separando dois problemas que estavam conflados:
- **Processamento** (gravação/decisão) passa a ser sempre seguro por página — `listarMensagensDesde` entrega (`aoPagina`) toda página assim que chega, sem retenção, porque a deduplicação idempotente e a sobreposição de 60 min já protegem a correção entre execuções.
- **Avanço do cursor** continua sendo cauteloso: nova função pura `limiteAnteriorAoUltimoGrupo` calcula o último instante distinto ANTES do grupo final (possivelmente incompleto) de mensagens empatadas; `null` = toda a janela buscada é um único grupo empatado, nada é seguro ainda. `listarEProcessarIntercalado` (`mailbox-reader.ts`) usa esse limite para TRAVAR o cursor dentro do grupo incerto, mesmo já tendo processado e gravado todas as mensagens do grupo.
- `ErroListagemParcial` preserva esse limite também no caminho de erro (timeout, falha de rede no meio da listagem).
- Tempo restante da execução agora limita cada requisição ao Graph (`AbortSignal.timeout` dinâmico, `min(20s, prazo restante)`), para uma chamada tardia não exceder sozinha o `maxDuration`.
- Regressão: `read-mail.test.ts` (reprodução exata de 4 páginas empatadas de 16 s cada, prazo 45 s, mede o instante de cada entrega) e `mailbox-reader.test.ts` (grupo empatado aberto processa tudo mas não avança o cursor; janela inteira empatada e incompleta não avança nada).

**A1 — resposta de broker descartada quando o primeiro envio bem-sucedido ao hotel acontece DEPOIS do recebimento.** `envioVigente` (`correlation.ts`) já era sensível ao tempo (só considera envios com `dataEnvio <= recebidoEm`); o defeito estava na camada de ÍNDICE: `carregarIndice` (`mailbox-data.ts`) só preenchia o fallback de FK (`ultimoEnvioHotelQualquerStatus`, usado quando não há envio vigente ao hotel) para reservas SEM NENHUM envio ao hotel — uma reserva com envio ao hotel, mas todos datados DEPOIS da mensagem do broker, não tinha o fallback preenchido e a mensagem virava `sem_envio_vigente` em silêncio, mesmo com um envio ao broker anterior perfeitamente vigente. Corrigido: o fallback agora é populado para TODA reserva com qualquer envio ao broker, independente do histórico de envios ao hotel. Origem, integridade de associação e histórico preservados (a correlação continua ancorando pelo broker; o FK ao hotel é só preenchimento de esquema). Regressão: novo teste em `mailbox-reader.test.ts` reproduzindo exatamente o cenário (envio ao hotel datado DEPOIS do recebimento da resposta do broker) — confirma `origem: "broker"`, sem `sem_envio_vigente`.

**A2 — authenticated ainda podia gravar `email_sends` com evidência de Graph fabricada.** `graph_message_id`/`graph_conversation_id`/`internet_message_id`/`sent_at_graph` são evidência de envio e de correlação da leitura; o grant de INSERT/UPDATE de `authenticated` em `email_sends` era irrestrito desde antes do M15.1 (mesmo padrão de risco já corrigido em `broker_sends` na entrega anterior). Dois pontos de escrita legítimos usavam o client por usuário em vez de `service_role`: `send.ts` (`registrarEnvio` do fluxo de envio/reenvio) e `responder/route.ts` (resposta manual, nos dois ramos — sucesso e erro). Corrigidos para usar `service_role`; `collection.ts` (cobrança automática) já era seguro. Nova migration `20261210120800`: `revoke insert, update on reconfirmacao.email_sends from authenticated; grant ... to service_role`. Operações legítimas do consultor (criar envio pela UI, responder manualmente) continuam funcionando normalmente, porque sempre passavam pelo backend — a mudança é só a de que o backend grava com `service_role`, nunca com o client da sessão. Regressão: dois testes existentes em `m151-banco.test.ts` atualizados (a falha agora é "permission denied" do grant, não mais "row-level security" nem 0 linhas afetadas silenciosas).

**A5 — procedimento de implantação não cobria o leitor ANTIGO de fato, só a flag no código NOVO.** O Codex apontou corretamente: `LEITURA_BLOQUEADA` só é lida pelo código deste branch; o binário anterior ao M15.1 (reintroduzido por um rollback do Vercel, por exemplo) nunca ouviu falar dessa variável e a ignoraria por completo. **Não presumimos mais que a flag protege contra o código antigo.** A proteção real contra ESCRITA incorreta do leitor antigo é, e sempre foi, independente de qualquer flag de aplicação: o trigger `hotel_replies_exigir_gravacao_pela_leitura`/`respostas_ambiguas_exigir_gravacao_pela_leitura` (migration `20261210120100`, já existente) recusa QUALQUER INSERT direto — inclusive com `service_role`, exatamente como o leitor antigo (`persistirInterpretacao`/`registrarResposta`, removidos neste branch) sempre escrevia — a menos que a GUC de sessão `reconfirmacao.gravacao_leitura = on` esteja ligada DENTRO DA MESMA TRANSAÇÃO, o que o código antigo nunca fará porque não sabe que ela existe. **Demonstrado**, não só documentado, pelo novo teste "Codex A5 (revisão final)" em `m151-banco.test.ts`: reproduz literalmente a forma de escrita do leitor pré-M15.1 (INSERT direto via `service_role`, sem RPC, sem a GUC) contra o schema migrado e confirma a rejeição. Esse mesmo trigger já era coberto por um teste geral ("INSERT direto... é recusado mesmo para service_role/manutenção"); o novo teste deixa a ligação com o leitor antigo e com o achado A5 explícita.

Com a escrita já estruturalmente bloqueada no banco, o procedimento operacional cobre o restante (chamadas desperdiçadas ao Graph/IA, não corrupção de dados) com ações fora do código — ver checklist ao final desta entrada.

**Validação:** suíte completa (452 testes, 40 arquivos, incluindo os 47 de `m151-banco.test.ts` via PGlite com a migration `20261210120800` aplicada), `tsc --noEmit` limpo, `eslint --max-warnings=0` limpo, `next build` limpo. Replay somente leitura reexecutado (`replay-caixa.manual.ts --pre-m151`, 2026-10-21 → agora, caixa real completa): 2.518 mensagens, 51 páginas, listagem completa, mesmos números da entrega anterior (36 candidatas — 29 hotel + 7 broker, 2 avisos automáticos, 1 falha de entrega, **zero ambíguas, zero domínio não reconhecido, zero `sem_envio_vigente`**) — confirma que as correções de C1/A1 não alteraram o resultado correto já obtido, só a robustez do caminho que leva a ele.

**Checklist operacional de implantação (substitui a confiança em `LEITURA_BLOQUEADA` para o código antigo — plano §12, revisado):**

1. **Antes de tocar em qualquer coisa:** confirmar que nenhuma execução está em andamento — `select lease_token, lease_ate from reconfirmacao.leitura_caixa`; se `lease_ate > now()`, aguardar até o lease expirar (90 s) ou até a execução corrente concluir. Não presumir; conferir.
2. **Agendador externo (dispara a cada 15 min):** pausar/desativar o agendamento na ferramenta externa ANTES de aplicar qualquer migration. Se o agendador for autenticado por `CRON_SECRET` (como a Vercel), confirmar isso lendo a configuração dele — rotacionar `CRON_SECRET` nas variáveis de ambiente é um kill-switch de infraestrutura para ele (401 imediato), independente de qual código esteja implantado, e NÃO afeta o Cron nativo da Vercel (que sempre lê o valor atual da variável no momento do disparo).
3. **Vercel Cron (`vercel.json`, diário):** pausar/remover a entrada pelo painel da Vercel (Project → Settings → Cron Jobs) durante a janela de migração/implantação/rollback — não basta a flag, porque um rollback reintroduz o `vercel.json` da versão antiga, que pode ter uma configuração de cron diferente.
4. **Acionamento manual (botão "Verificar respostas"):** coberto por `LEITURA_BLOQUEADA` apenas enquanto o código NOVO estiver implantado. Durante uma eventual janela de rollback, o botão do código antigo fica acessível a qualquer consultor logado — por isso o passo 1 (lease) e, sobretudo, o trigger de escrita (passo 6) são a proteção real, não a flag.
5. **Drenagem de execuções em andamento:** repetir o passo 1 imediatamente antes de aplicar migrations ou trocar o deploy; o lease de 90 s garante que, no pior caso, uma execução já em voo termina (ou expira) dentro desse intervalo.
6. **Proteção de dados, independente de qual código estiver implantado:** o trigger `hotel_replies_exigir_gravacao_pela_leitura`/`respostas_ambiguas_exigir_gravacao_pela_leitura` já impede qualquer INSERT direto (service_role inclusive) sem a GUC `reconfirmacao.gravacao_leitura` ligada na mesma transação — é a camada que não depende de qual binário está rodando. Confirmar que ele está ativo (`\d+ reconfirmacao.hotel_replies` deve listar o trigger) antes de liberar qualquer um dos passos anteriores.
7. **Rollback (se for inevitável voltar o código):** repetir os passos 1–3 (lease, agendador externo, Vercel Cron) ANTES de promover a versão antiga — nunca depois, e nunca assumindo que a versão antiga vai se conter sozinha. O trigger (passo 6) garante que, mesmo que o código antigo chegue a rodar, nenhuma resposta é gravada incorretamente nem o cursor se move; o pior efeito é leitura (GET ao Graph) desperdiçada, nunca corrupção.
8. Demais passos de implantação (inicialização do cursor, corte, comparação antes/depois, acompanhamento de 48h) permanecem os do plano §12, sem alteração.

Commit final desta entrega: ver `git log` no topo da branch `feat/m15-1-captura-respostas` após este registro.

---

## 2026-12-10 — M15.1: esclarecimentos de A1/A4/A5 e replay final (commit `be5b918`)

Resposta aos esclarecimentos pedidos antes do reenvio ao Codex (ver entrada abaixo para a correção original dos achados).

**A1 (confirmação de integridade).** Revisão de código confirma que o fallback (FK em qualquer envio ao hotel, âncora real = envio ao broker) não afeta status nem histórico: a view `audit_status` só usa `hotel_replies.email_send_id` para o JOIN por `reservation_id` (filtra a reserva certa); toda leitura de `status`/`created_at` de envio que decide a âncora (`ancora`, `status_send`) vem de uma lateral independente sobre `email_sends`, nunca através de `hotel_replies.email_send_id`. A UI de auditoria não expõe esse FK diretamente. Nenhuma mudança de código necessária; achado já estava corrigido e seguro.

**A4 (duas lacunas reais encontradas ao verificar).**
1. `recuperar-respostas-ignoradas.manual.ts` só captura mensagens **ainda não registradas** — as duas respostas legadas aprovadas na migration `20261210120500` (`b26de27b`, `d671c9b6`) já existem em `hotel_replies` e seriam puladas em silêncio. Novo script dedicado `reinterpretar-legado-m151.manual.ts`: UPDATE na linha existente (nunca INSERT), mesmo pipeline de interpretação e reencadeamento cronológico da produção, mesmo orçamento de IA (compartilhado por `--lote` com o script de recuperação), idempotente (audit_log como guarda), conflitos cronológicos individuais no relatório.
2. O arquivo de progresso do orçamento de 30 chamadas de IA era resolvido a partir do diretório do `--lista` — movê-lo ou rodar de outro `cwd` entre execuções do mesmo lote resetava o contador sem aviso. Corrigido: ancorado em `import.meta.dirname` (posição do script no repositório), chave única é o `--lote`. 2 testes novos provam a estabilidade entre `cwd`s distintos.
3. Conflitos cronológicos (ponto fixo legado que não reflete a informação recuperada) só apareciam agregados em `metricas.conflitos`; o relatório final de `--executar` agora lista cada um individualmente (`internetMessageId`, `reservationId`, `conflitos[]`), persistido em arquivo.

**A5 (procedimento de implantação).** Já implementado e testado, não só documentado: flag `LEITURA_BLOQUEADA` (lida por `executarLeituraProducao`, responde 503 "em manutenção" nas duas rotas) cobre a suspensão do botão/agendador antigo nos passos 2 e 12.2(1); `tomar_lease_leitura`/cursor/`inicio_processamento_automatico` cobrem a inicialização do passo 8; reconciliação e métricas (`leitura_execucoes`) cobrem o acompanhamento de 48h do passo 10. Procedimento completo (10 passos de implantação + 4 de rollback) documentado no plano de implementação, revisão 2, §12.

**Performance de `audit_status` (medição real).** `EXPLAIN (ANALYZE, BUFFERS)` na view ATUAL de produção (só leitura, via Management API): 90 reservas, **Execution Time 8.3 ms**, Planning Time 21.3 ms, 100% cache hit (zero leitura de disco). A view nova adiciona 2 JOINs LATERAL sobre índices já existentes (`hotel_replies_email_send_id_idx`, `email_sends_reservation_id_idx`), mesmo padrão assintótico dos 5+ laterals já presentes na view atual — não introduz nenhum full scan novo. Não é possível medir a SQL exata da view nova sem aplicar primeiro as migrations estruturais (colunas/enums que ela referencia), o que não está autorizado agora; a medição final (plano §11.3, comparação "antes/depois") ocorre dentro da janela de implantação já autorizada para isso, não antes.

**Replay final (somente leitura, `--pre-m151`, 2026-10-21 → agora, caixa real completa).** 2.513 mensagens, 51 páginas, listagem completa. 1.471 mensagens nossas, 102 já conhecidas (capturadas pelo sistema atual), 904 sem correspondência. **36 candidatas à recuperação histórica** (29 hotel + 7 broker — os 7 broker batem exatamente com os 7 do diagnóstico original); 2 avisos automáticos + 1 falha de entrega (sem custo de IA); 33 relevantes exigiriam IA (acima do orçamento de 30 por lote — confirma que a recuperação real precisará de pelo menos 2 lotes, consistente com o limite documentado). **Zero ambíguas, zero domínio não reconhecido, zero conflito forte×forte.** Conferência manual de todas as 36 candidatas: nenhuma associação incorreta — os dois casos de localizador repetido entre reservas diferentes (`JVJB7Z`, `377JQC`) são corretamente desambiguados por critério `conversa`/`cabecalho` (thread real), não pelo texto do código. Tempo: listagem 42,4 s + processamento 6,7 s para os 51 dias inteiros de histórico de uma vez (a produção processa só a janela incremental de 15 min por execução, já medida abaixo de 45 s nos testes automatizados).

Commit definitivo para a revisão final do Codex: **`be5b918`**.

---

## 2026-12-10 — M15.1: correção dos achados da auditoria independente Codex (commit `78261a9`)

O Codex auditou de forma independente o commit `78261a9` (entrega inicial do M15.1, abaixo) e reproduziu 8 cenários de falha com parecer "REPROVADO PARA IMPLANTAÇÃO": 2 achados críticos (C1, C2), 6 altos (A1–A6) e 6 médios. Autorizada a implementação das correções na branch atual, sem reabrir PRD/arquitetura/escopo. Matriz de resolução completa (causa, arquivos, teste de regressão, commit) entregue separadamente ao usuário; resumo aqui.

**C1 — paginação podia travar a leitura indefinidamente.** `listarMensagensDesde` buffava a listagem inteira antes de processar qualquer mensagem; uma janela grande/lenta que consumisse todo o `prazo` só listando nunca processava nada, retendo o cursor para sempre. Corrigido com listagem **intercalada**: `aoPagina` entrega cada página do Graph assim que chega, processada antes de buscar a próxima; retenção de desempate (mensagens com o mesmo `receivedDateTime` na borda de uma página são seguradas e mescladas com a próxima, nunca divididas); erro numa página preserva o progresso das anteriores (flush antes de relançar). Extraído em `listarEProcessarIntercalado` (`mailbox-reader.ts`), usado tanto pela leitura incremental quanto pela reconciliação.

**C2 — correlação por localizador externo podia associar à reserva errada.** Três causas: (a) histórico citado em `<blockquote>` sem marcador textual sobrevivia como "texto novo" (`cortarEmBlockquote` em `text.ts`); (b) sub-match de hífen (`999-9999999` casando dentro de outro código maior) por `contemToken` não tratar `-` como caractere de fronteira (`hifenNoToken`); (c) um vínculo fraco por assunto podia prevalecer mesmo com indício de domínio não reconhecido de outra reserva na mesma janela — agora essa combinação vira `respostas_ambiguas` em vez de associar.

**A1 — resposta a um envio só-ao-broker (sem envio bem-sucedido ao hotel) era descartada.** `email_send_id` é FK obrigatória; sem envio ao hotel, a mensagem virava `sem_envio_vigente` em silêncio. Corrigido com fallback: a correlação usa o envio ao broker como âncora de origem/domínio, e o envio ao hotel mais recente **de qualquer status** só preenche a FK (nunca decide origem).

**A2 — aprovação administrativa de domínio contornável; evidência de envio fabricável.** `dominiosAutorizadosDoBroker` incluía o domínio de `brokers.email`/`broker_sends.destinatario` (editáveis por qualquer consultor) além do `dominios_resposta` aprovado pelo admin — restrito só ao segundo. `authenticated` tinha INSERT/UPDATE irrestrito em `broker_sends` desde o M14 (anterior ao papel de correlação que a tabela passou a ter); um consultor podia inserir uma linha com `status='enviado'` e `conversationId`/`internetMessageId` arbitrários. Revogado; `registrarEnvioBroker` passa a usar `service_role` (`enviar-para-broker/route.ts`).

**A3 — cronologia: aviso tratado como ponto fixo; comparação de timestamp por string.** `aviso_automatico` tem contribuição nula, igual ao legado pré-M15.1, mas `reencadearEstados` tratava os dois como "ponto fixo" (bloqueia/reinicia a cadeia) — um aviso automático intercalado entre duas confirmações reais cortava o reencadeamento no meio. Corrigido: só o legado é ponto fixo; aviso é pulado (no-op). Comparações de instante (`.localeCompare`/`<`/`>`) trocadas por `compararInstantes` (`Date.parse` numérico) em `correspondencia.ts`, `mailbox-reader.ts`, `chronology.ts`, `correlation.ts`, `read-mail.ts` — formatos ISO equivalentes mas textualmente diferentes (`+00:00` com fração vs. `Z`) ordenavam errado por string.

**A6 — cobrança automática falha podia sobrescrever status já confirmado; sem reverificação antes do envio.** A `audit_status` decidia `ERRO_NO_ENVIO`/`AGUARDANDO_RESPOSTA` pelo último envio **de qualquer tipo**, incluindo cobrança — uma cobrança que falhasse depois de uma resposta confirmada revertia o status. Corrigido com um lateral join que ignora cobrança para decidir o status (exibição do último envio, de qualquer tipo, mantida). `collection.ts` reverifica `audit_status` imediatamente antes da chamada ao Graph (guarda a corrida resposta × cobrança).

**Achados médios:** data de envio efetiva no lugar de `created_at` quando o Graph confirma `sentDateTime` (`email_sends`/`broker_sends.sent_at_graph`); âncora persistida para o limite inferior da janela de reconciliação, evitando perda de mensagem numa reconciliação que nunca conclui (`leitura_caixa.reconciliacao_{curta,longa}_pendente_desde`); timeout de 20s em toda chamada externa (Graph/OpenAI/Tavily) via `AbortSignal.timeout`; `GET /api/notificacoes` parou de expor metadados internos do outbox (corpo/assunto do e-mail, rascunho, chave de idempotência); fallback fail-closed no middleware para perfil inativo/ausente (`profile?.active !== true`, não `=== false`); recuperação histórica (`recuperar-respostas-ignoradas.manual.ts`) com persistência atômica do orçamento de IA, relatório de ids já conhecidos antes de gastar orçamento e relatório de conflitos entre a lista aprovada e o resultado real.

**A4/A5 (recuperação histórica; procedimento de implantação/rollback):** A4 corrigido junto com os achados médios de recuperação acima. A5 é majoritariamente procedimental — o próprio Codex não executou o replay histórico real, tratando-o como evidência complementar; a verificação automatizada equivalente (aplicação de todo o conjunto de migrations do zero, via PGlite, em `m151-banco.test.ts`) permanece cobrindo esse risco a cada execução da suíte. A homologação de implantação/rollback real em produção continua pendente de autorização explícita (fora do escopo desta branch).

**Testes de regressão:** cada achado reproduzido pelo Codex ganhou teste(s) permanentes, incluindo execução intercalada completa (múltiplas páginas, interrupção, retomada) em `mailbox-reader.test.ts`/`read-mail.test.ts`, e casos de banco via PGlite para A2 (grants) e a âncora de reconciliação. Suíte completa, PGlite, lint, typecheck e build re-executados a cada lote de correção.

**Não declarado pronto para produção:** nenhum achado crítico ou alto resta sem resolução nesta branch; a decisão de implantar em produção, mergear ou rodar a recuperação histórica real continua dependendo de autorização separada, como antes.

---

## 2026-12-10 — M15.1: correção estrutural da captura de respostas (implementado e homologado em modo somente leitura; aguardando autorização de deploy)

Relato da equipe de Produtos (09/12/2026, 14h25, repetindo o de 27/11): respostas de brokers só no Outlook. Diagnóstico somente leitura (Graph, Supabase, logs da Vercel): 14 envios ao broker em 11 reservas, 10 respostas efetivas de broker, só 3 registradas; **7 respostas de broker não capturadas** (6 reservas) e ~15 de hotéis. Causas comprovadas por simulação com as funções do M15:

- **C1** — Expedia responde em conversa nova, de outro domínio, citando só o localizador externo (751RC8, WTRPL8, SS3W14): nenhum critério de correspondência casa.
- **C2** — o aviso de abertura de chamado da Hotelbeds é gravado como resposta (`metodo_interpretacao = 'ia'`, pendência "Mensagem automática"), a view cai em REVISAR e a reserva sai da leitura antes da confirmação real chegar (ZX55R8; mesmo padrão de 26/11).
- **C3** — status manual tira a reserva da leitura (BVL4B1, SS3W14, 3PHS25).
- **C4** — só o último envio de cada canal é buscado; respostas vinculadas a envios anteriores se perdem (lado do hotel: 751RC8/Universal, RHG2P4).
- **C5** — teto de 20 páginas × 50 com ordem crescente cortaria as mensagens mais novas (latente).

Achados adicionais na revisão do plano: a view `audit_status` está sem `security_invoker` (usuário autenticado **inativo** consegue lê-la — falha pré-existente); 12 acomodações têm mais de um localizador externo no mesmo campo (`/`, `~`); as 64 linhas `reenvio` são todas cobranças automáticas; as 13 respostas "Mensagem automática" incluem devoluções, avisos de chamado e mensagens possivelmente relevantes.

PRD M15.1 v1.0 + complemento §21 e plano técnico rev. 2 aprovados com as decisões D-a ("Aguardar nova resposta", marcada por padrão), D-b (domínios em `brokers`, sugestões em tabela auxiliar), D-c (rollback com bloqueio da leitura antiga) e D-d (reconciliação 72 h/6 h e 7 dias/diária). Regras: PRD §4.6; entregáveis e decisões: `docs/PLAN.md` Milestone 15.1. Implantação em produção e recuperação histórica dependem de nova autorização.

### Implementação

**Leitura centralizada da caixa** (`src/features/hotel-replies/mailbox-reader.ts`, `mailbox-run.ts`, `mailbox-data.ts`, `mailbox-cursor` embutido no cursor composto): substitui a leitura por reserva. Toda mensagem da caixa é avaliada uma única vez, em ordem de recebimento, contra o índice de **todos** os envios de **todas** as reservas — não só as reservas `AGUARDANDO`/`REVISAR`, resolvendo C3 (status manual) e C4 (só o último envio de cada canal). Sem teto de páginas (segue `nextLink` até o fim), resolvendo C5. Cursor composto (`recebido_em`, `internetMessageId`) com sobreposição de 60 min, lease com token de exclusividade conferido dentro de cada RPC transacional, e reconciliação periódica (curta 72 h/6 h, longa 7 dias/diária, D-d) para mensagens disponibilizadas tarde pelo Graph.

**Classificação antes da interpretação** (`message-classifier.ts`): toda mensagem recebida é `falha_entrega` (devolução — preserva REVISAR + notificação, comportamento anterior), `aviso_automatico` (sem IA, sem notificação, sem efeito no status — resolve C2) ou `relevante`. Remetente de domínio interno (`DOMINIOS_INTERNOS` + domínio da caixa) nunca é resposta de hotel/broker, exceto devolução — achado da homologação (ver abaixo).

**Localizador externo** (`src/lib/graph/correspondencia.ts`): nova correlação por código da RoomingList, dividido em `/`, `~`, `,`, `;` e espaço, **preservando hífens**; token completo com fronteira, no assunto (forte) ou no texto novo do corpo, não no histórico citado; exige envio prévio ao broker e domínio do remetente autorizado (`brokers.dominios_resposta`, subdomínio incluído). Resolve C1. Domínio não autorizado → `respostas_ambiguas.motivo = 'dominio_nao_reconhecido'`, nunca associação; vínculo forte por conversa/cabeçalho com domínio não cadastrado gera **sugestão pendente** em `broker_dominios_sugeridos` (D-b), decidida só pelo admin — nunca inclusão automática.

**Consistência cronológica** (`chronology.ts`, PRD §21.5): cada resposta do M15.1 grava `acomodacoes_da_mensagem` (resultado da própria mensagem, antes de acumular); respostas anteriores ao M15.1 são pontos fixos imutáveis. `reencadearEstados` reaplica, em ordem de recebimento, as contribuições entre dois pontos fixos — uma resposta recuperada depois nunca apaga uma confirmação posterior. Todo recálculo grava o valor anterior em `audit_log` (`reencadeamento_cronologico`).

**Status e âncora** (PRD §21.1/10.3): âncora = último envio ao hotel que solicita nova manifestação (`reconfirmacao_inicial`, `reenvio` manual, ou `resposta_manual` com `solicita_resposta` true/NULL); **cobrança nunca é âncora**. Campos exibidos (confirmação, regime, HCN) vêm da última resposta relevante **independentemente** da âncora — um novo pedido não apaga o que já foi confirmado. `nova_comunicacao_apos_status_manual`: resposta relevante recebida depois do status manual, com notificação e banner no detalhe da reserva.

**Notificações com outbox** (`src/features/notifications/outbox.ts`): a notificação é gravada na mesma transação da resposta (`registrar_resposta`), com chave de idempotência; o e-mail é enviado por rascunho (`criarRascunho`/`enviarRascunho`) com retomada segura (rascunho sumiu = já foi enviado; ainda existe = reenvia o mesmo rascunho) — "no máximo uma vez por rascunho, com retomada", nunca garantia estrita de exatamente uma vez.

**Migrations** (`supabase/migrations/20261210120000` a `20261210120500`, schema `reconfirmacao`): enums novos; colunas de correlação/cronologia em `hotel_replies`; trigger de integridade referencial entre `email_send_id`/`email_send_correlacionado_id`/`broker_send_id` (mesma reserva); `email_sends.solicita_resposta`; outbox em `notificacoes`; `respostas_ambiguas.motivo`; `brokers.dominios_resposta` + `broker_dominios_sugeridos`; `leitura_caixa`/`leitura_falhas`/`leitura_execucoes`; RPCs `security definer` (lease, cursor, `registrar_resposta`/`_ambigua`/`_falha`, outbox, 4 RPCs administrativas); backfill de `cobranca` (64 linhas, critério: sem autor + sufixo de cobrança no assunto, cobrindo o formato antigo "Cobrança n/3 — LOC" e o atual) e reclassificação das 13 respostas legadas "Mensagem automática" (6 devolução, 5 aviso — validados por dry-run do classificador contra o Graph; as 2 "relevante" não mudam, vão para a recuperação); `audit_status`/`audit_log_detalhado` recriadas com `security_invoker = true` (corrige a falha pré-existente de usuário inativo lendo a view, achado na revisão do plano).

**Interface:** rótulos "Aviso automático", "Falha de entrega", "Confirmação automática do fornecedor", "Cobrança automática"; banner de nova comunicação no detalhe; caixa "Aguardar nova resposta do hotel" (marcada por padrão, D-a); nova página `/admin/leitura` (domínios de broker editáveis, sugestões pendentes com aprovar/descartar, fila de falhas com reprocessar/descartar, últimas execuções).

**Scripts removidos** (substituídos pela leitura centralizada): `process-batch.ts`/`pending.ts`/`persist.ts`/`queries.ts` e os manuais `homologacao-m14.manual.ts`, `homologacao-m15.manual.ts`, `reprocessar-4ppzgw-b6czxs.manual.ts`, `reprocessar-c5x24s-9d15x7.manual.ts`, `reprocessar-xybz9j.manual.ts`, `reprocessar-ydkm7w-jm1xjw.manual.ts`. Novos: `replay-caixa.manual.ts` (homologação somente leitura) e `recuperar-respostas-ignoradas.manual.ts` (`--simular`/`--executar`, lista aprovada, orçamento de 30 chamadas de IA persistido por **lote** — não pelo nome do arquivo da lista, para sobreviver a cópia/renomeação).

### Achados da homologação, corrigidos antes do relatório final

- **Mensagens internas da Snow associadas como resposta de hotel.** 5 e-mails do domínio `snowoperadora.com.br` (conversas internas citando o localizador no assunto) seriam gravados como resposta. Corrigido com o filtro de domínio interno (`DOMINIOS_INTERNOS`), exceto devolução. Configurar `DOMINIOS_INTERNOS=snowoperadora.com.br` na Vercel antes do deploy.
- **Formato antigo de cobrança não reconhecido.** 3 cobranças de 28–31/10 usam "Cobrança n/3 — LOCALIZADOR" (sem " - cobrança n/3" no final); o padrão da migration de backfill foi ampliado para cobrir os dois formatos (64/64 reconhecidas).

### Revisões de segurança (`code-reviewer`, `supabase-rls-reviewer`, `ai-prompt-guard`)

As 3 revisões rodaram sobre a branch. Achados bloqueantes e importantes, corrigidos:
- **Orçamento de 20 chamadas de IA por execução era reiniciado em cada etapa** (incremental, reconciliação, reprocessamento), permitindo até ~50 chamadas numa única execução. Corrigido com um orçamento compartilhado (`criarOrcamentoIA`) passado entre as três etapas.
- **Chamada de IA que falhava depois de gerar tokens não contava no orçamento nem no custo**, e era retentada a cada execução sem limite. Corrigido: o orçamento agora conta a **tentativa**, não o sucesso (`aoChamarIA`, chamado imediatamente antes do fetch); o custo de uma chamada que falha depois de gerar tokens entra nas métricas.
- **Recuperação histórica: o contador de 30 chamadas só era persistido no fim da execução** (uma queda no meio perdia o progresso) **e ficava preso ao nome do arquivo da lista** (cópia/renomeação zerava o limite). Corrigido: persistido por lote, a cada tentativa.
- **Erro HTTP da OpenAI repassava o corpo bruto da resposta** (num 401 a OpenAI devolve um trecho mascarado da própria chave) para `leitura_falhas.ultimo_erro` (painel admin) e, pela rota de tradução, para **qualquer consultor**. `JSON.parse` que falhava também podia expor trecho da saída do modelo. Corrigido (`FalhaOpenAI`): mensagem sanitizada (só status HTTP + código do erro), e a rota de tradução devolve mensagem genérica ao cliente.
- **`email_sends` com `tipo = 'cobranca'` podia ser alterado por `authenticated`** (a policy de UPDATE só impedia o resultado, não a seleção da linha): corrigido incluindo `tipo <> 'cobranca'` também na cláusula `using`.
- **`email_sends.reservation_id` não era protegido contra realocação** (o grant de UPDATE cobre todas as colunas): novo trigger `impedir_realocacao_email_send` torna a coluna imutável para qualquer papel, inclusive `service_role`.
- **Backfill de cobrança e reclassificação legada podiam alterar dados sem conseguir registrar a auditoria** quando não havia admin ativo (o `cross join lateral` descartava o INSERT em silêncio, mas o UPDATE acontecia). Corrigido: o ator é resolvido antes do UPDATE, e a migration aborta se houver linha a alterar e nenhum admin ativo.
- Campos de validação da IA sem teto de tamanho (`resumo_resposta`, `pendencia`, `divergencias`, etc.) receberam `.max()`; módulos sensíveis sem `import "server-only"` (`lib/graph/client.ts`, `read-mail.ts`, `send-mail.ts`, `mailbox-reader.ts`) foram corrigidos.
- Pendente, não bloqueante: regressão de desempenho possível em `audit_status` com `security_invoker` (as policies de SELECT das tabelas base chamam `is_active_authenticated_user()` por linha; sugestão da revisão: `using ((select ...))`). Medir com `EXPLAIN ANALYZE` como consultor antes do deploy — ver "pendências" abaixo.

### Replay somente leitura sobre o histórico real (desde 21/10)

Script `replay-caixa.manual.ts`, só GET no Graph e client que recusa qualquer escrita no banco: 2.494 mensagens, 50 páginas, 167 GETs, **0 escritas**. As 7 respostas de broker do diagnóstico (BVL4B1, as duas de SS3W14, ZX55R8, 751RC8, WTRPL8, 3PHS25) e as respostas de hotel antes perdidas (Universal/751RC8, RHG2P4) seriam capturadas. Conferência manual de cada associação: nenhuma incorreta, inclusive nos localizadores compartilhados entre hotéis (377JQC, JVJB7Z). Comparação da `audit_status` nova com a atual numa cópia local dos dados de produção (91 reservas): nenhuma mudança de status; as 6 diferenças são as esperadas pelo §10.3 (confirmação/HCN voltam a aparecer depois de um novo pedido) e pela separação cobrança/resposta (ZX55R8). Simulação da recuperação: 29 mensagens candidatas, 26 precisariam de IA (dentro do limite de 30).

### Limitação do Graph e procedimento de reconciliação manual

A reconciliação automática cobre até 7 dias (D-d). Uma mensagem disponibilizada pelo Graph **depois** desse prazo (atraso não documentado pela Microsoft, mas observado em caixas grandes) não é capturada nem pela leitura incremental nem pela reconciliação, e segue invisível até uma verificação manual. Procedimento: identificar a janela suspeita (reclamação do consultor, ou comparação periódica da contagem do Graph com `hotel_replies`/`respostas_ambiguas`); rodar `replay-caixa.manual.ts --desde <início da janela> --ate <fim>` para confirmar a mensagem e a associação esperada; se confirmada, incluir o `internetMessageId` numa lista aprovada e rodar `recuperar-respostas-ignoradas.manual.ts --executar` sobre ela (mesmo caminho da recuperação histórica, com aprovação explícita).

### Pendências e riscos residuais (para o relatório final / próxima autorização)

- Reinterpretação das 2 respostas legadas "relevante" (Transamerica, LHH6WF/R6DTFZ) não incluída aqui — fica na lista de recuperação, dentro do orçamento de 30 chamadas de IA.
- Recuperação histórica efetiva não autorizada nesta fase (só simulada).
- Sugestões de domínio de broker pendentes de decisão do admin (nenhuma aprovada automaticamente).
- Possível duplicidade de e-mail de notificação na janela estreita entre o Graph aceitar o envio e o rascunho deixar de existir (outbox com retomada, não exatamente-uma-vez).
- Regressão de desempenho possível em `audit_status` por `security_invoker` — medir com dados reais antes do deploy.
- Débito técnico pré-existente resolvido por este milestone: `audit_status` sem `security_invoker` e chamada de IA que falha sem contar no orçamento/custo (ambos já listados na seção de débito técnico abaixo e agora removidos dali).

---

## 2026-12-09 — M15: identificação de reservas, deduplicação e múltiplas acomodações

PRD M15 (09/12/2026), a partir de um diagnóstico da equipe de Produtos (BV Group). Branch `feat/m15-reservation-identity`. Plano técnico rev. 2 aprovado com pontos complementares. **Implementado e testado localmente; migrations aplicadas em produção em 2026-12-09 (autorizado). Homologação no banco compartilhado: 25/25. Merge em `main` (`ef01d99`) e deploy de produção em 2026-12-09 (20:03 UTC); smoke test OK com a importação suspensa, flag removida às 20:11 UTC e preview sintético conferido sem gravar nada.** Renumeração dos milestones seguintes: M16 PDF, M17 Tavily/contatos, M18 homologação.

**Problema 1 — reservas legítimas descartadas como duplicadas.** A deduplicação usava só hotel + localizador (constraint `UNIQUE (hotel_id, localizador)`, parser e rotas de import). Correção:
- Chave de agrupamento **Agência + Hotel + Localizador + Check-in + Check-out + Fornecedor**; `Agencia` passa a ser coluna obrigatória.
- Assinatura determinística (SHA-256 do JSON canônico `["v1", agência, localizador, check-in, check-out, fornecedor, acomodações ordenadas]`, valores normalizados, ausente = `null`), calculada **só no banco** (`reconfirmacao.assinatura_reserva`); índice único parcial `(hotel_id, assinatura_identidade)` no lugar da constraint antiga.
- Normalização única no SQL (`reconfirmacao.normalizar_texto`: NFKC, remoção de diacríticos, maiúsculas ASCII, espaços colapsados, vazio → null), espelhada em `src/features/reservations/normalize.ts` só para o agrupamento das linhas; equivalência coberta por 21 vetores compartilhados (`normalize-vectors.json`), conferidos também contra o Postgres de produção (somente leitura): 21/21.
- Regra de legado: reserva pré-M15 é duplicata quando hotel, localizador, datas e fornecedor coincidem.
- Gravação só pela RPC `reconfirmacao.importar_reserva` (`security definer`, `search_path` vazio, usuário ativo, validação do payload, advisory lock por hotel + localizador, `on conflict do nothing`). Preview e confirm usam o mesmo pipeline (`import-pipeline.ts`); o confirm recebe o arquivo e reprocessa no servidor; e-mail só quando a RPC devolve `criada: true`. Flag `IMPORTACAO_SUSPENSA` (503 no preview/confirm) para transição e rollback.
- Contorno bloqueado: `authenticated` perde INSERT em `reservations` e passa a ter UPDATE só nas colunas manuais e `hotel_id` (merge); trigger impede alterar identidade/resumo; `reservation_rooms` é só leitura para todos os papéis e só recebe INSERT dentro da RPC (flag de transação), sem UPDATE e com DELETE só em cascata.

**Problema 2 — dados de acomodação perdidos.** Nova tabela `reconfirmacao.reservation_rooms` (1 linha da RoomingList = 1 acomodação, `quantidade_habitacoes` = `Habs`, `NULL` só em acomodação legada — CHECK explícito contra NULL em não legadas). Backfill de 1 acomodação legada por reserva existente. Colunas antigas de `reservations` viram resumo denormalizado (valores distintos unidos por ` | `). Helper único de leitura `src/features/reservations/load.ts`.
- E-mail: corpo simples **byte-idêntico** ao anterior para 1 acomodação/1 quarto (snapshot em PT/ES/EN); um bloco por acomodação, com quantidade de quartos e HCN por quarto, nos demais casos; assunto inalterado. Cobrança cita o período.
- IA: blocos `ACOMODAÇÕES` e `CONFIRMAÇÕES JÁ REGISTRADAS` (só multiacomodação) e campo `acomodacoes` no schema estrito; ainda **uma chamada por mensagem**. `validarInterpretacao` passou a usar Zod (resolve o débito do M14). Validação determinística dos identificadores/quantidades e acúmulo em `src/features/hotel-replies/acomodacoes.ts`; estado gravado em `hotel_replies.confirmacoes_acomodacoes` e lido da resposta mais recente da reserva em **qualquer** envio. Negativa posterior zera o que estava confirmado; HCNs distintos nunca contam como quartos.
- Leitura automática também de `REVISAR` com `confirmacao_parcial` e sem status manual. Cobrança continua só para `AGUARDANDO_RESPOSTA`.
- View `audit_status` recriada a partir da definição viva (rollback em `supabase/rollback/20261209130200_audit_status_pre_m15.sql`), com `agencia`, `fornecedor`, `qtd_acomodacoes`, `qtd_quartos` (NULL se alguma quantidade é desconhecida) e `confirmacao_parcial`; lógica de status inalterada.

**Correlação de respostas.** Antes, uma resposta que casava por assunto com duas reservas ficava com a primeira processada. Agora cada mensagem é avaliada contra o índice de todos os envios (`send-index.ts`, `correlation.ts`, mesmas regras de `src/lib/graph/correspondencia.ts`): vínculo forte com uma reserva vence; só assunto com várias reservas = ambígua → `reconfirmacao.respostas_ambiguas` (único por `internet_message_id`) e uma única notificação `revisao_humana`; remetente nunca desempata entre reservas; vínculo com reserva fora do lote nunca é associado a outra.

**Interface.** Preview com Agência, Fornecedor, Acomodações, Quartos e status (Novo / Já processado / Já processado antes do M15 / Inválida); dashboard com Agência, Acomod./Quartos e filtro por agência; detalhe com período no título e acomodações com estado de confirmação; exportação com as colunas novas; PDF lista as acomodações (exportação completa no M16).

**Revisões** (`supabase-rls-reviewer`, `ai-prompt-guard`, `code-reviewer`), achados corrigidos:
- Banco: reserva não pode ficar sem `hotel_id` (escaparia do índice único); exceção de manutenção do trigger por `session_user` (não `current_user`, que vira o dono numa função definer); reserva com assinatura só nasce dentro da RPC, para qualquer papel; `classificar_reservas` exige usuário ativo; `validar_reserva_importacao` STABLE; `authenticated` perde INSERT em `hotel_replies` (só o job grava, via service_role — a coluna nova define `confirmacao_parcial`); rollback revoga a execução das RPCs, devolve só o INSERT (UPDATE continua por coluna, triggers de identidade ficam), ignora `hotel_id` nulo na checagem de duplicidade; rollback da view em transação.
- IA: resposta DIVERGENTE ou com veredito geral contrário não avança o estado; conclusão de acomodação parcial sem número de confirmação novo vira REVISAR (evita contar duas vezes a reconfirmação do mesmo quarto); problema nesta resposta nunca deixa a reserva SIM na view; números de confirmação acumulados só no formato de identificador (anti-injeção persistente pelo bloco CONFIRMAÇÕES JÁ REGISTRADAS); corpo do e-mail delimitado no prompt como dado não confiável; Zod com limites mínimos; `server-only` em `pending`/`persist`/`send-index`.
- Código: consultas "de tudo" paginadas (`src/lib/supabase/paginar.ts`; o PostgREST corta em `max_rows = 1000` sem erro) no índice de envios, nas mensagens já registradas/ambíguas e nas acomodações; estado acumulado escolhido pela resposta gravada por último (`created_at`, a ordem real da cadeia) na view, na leitura e no detalhe; localizador casado como token próprio no assunto (sem falsas ambiguidades por substring); seleção de parciais ordenada e sem desperdiçar vagas com status manual; localizador escapado no HTML da notificação de revisão.

**Testes:** 35 arquivos, 317 testes (Vitest, dados sintéticos, Graph/OpenAI/Tavily mockados), typecheck, lint e build de produção OK. SQL validado localmente em PGlite com o papel de conexão do PostgREST simulado: 102/102 (backfill, view com status idêntico antes/depois, NULL semantics, RPC, legado, contorno por `authenticated`/`anon`/inativo/service_role, cascata, rollback). **Homologação no banco compartilhado (2026-12-09, autorizada): 25/25** com `src/lib/jobs/__integration__/homologacao-m15.manual.ts` — Graph e OpenAI simulados (30 chamadas ao Graph e 2 à OpenAI, todas falsas), Tavily bloqueado, dados sintéticos `.invalid`, usuário de teste indicado pelo responsável para os testes de contorno. Cobertos: vetores de normalização TS = SQL; preview/confirm concorrentes (1 reserva e 1 e-mail por reserva); acomodações e view; reimportação; legado; 9 tentativas de contorno negadas; resposta ambígua registrada e notificada uma vez; parcial 1/2 → REVISAR e 2/2 → confirmada; cobrança com período. Limpeza conferida depois: contagens e hash de status da view idênticos aos de antes; linha sintética de `respostas_ambiguas` removida via Management API.

**Defeito encontrado na homologação e corrigido:** o circuit breaker de IA (herdado do M14, no topo do laço de mensagens) impedia registrar e notificar uma resposta ambígua quando o limite de chamadas já estava esgotado, embora isso não use IA. Movido para imediatamente antes da interpretação; mensagens não interpretadas ficam para a próxima execução, como antes. Teste de regressão em `process-batch.test.ts`. As duas primeiras execuções também revelaram um valor inválido de `status_pagamento` no fake do próprio script (corrigido).

**Implantação e rollback** (cada passo só com autorização):
1. Suspender importações (`IMPORTACAO_SUSPENSA=true` na Vercel e aviso à equipe). A migration já revoga o INSERT de `authenticated`, então o código antigo falha fechado antes de qualquer envio.
2. Aplicar as três migrations fora da janela dos crons (10:00–12:00 UTC), conferindo antes/depois (status da view idêntico, 1 acomodação legada por reserva, grants).
3. Deploy com a flag ativa; smoke test; homologação; remover a flag.
- **Rollback para o M14:** **antes de tudo, suspender o cron de leitura de respostas** (o código do M14 voltaria a associar por "primeira processada vence" e não enxerga acomodações) e manter as importações suspensas; Instant Rollback da Vercel; view pelo script de rollback; `supabase/rollback/20261209130000_m15_identidade_rollback.sql` restaura grants/policy e a constraint antiga **só se não houver** duplicidade de hotel + localizador (aborta caso contrário) e traz a consulta de acompanhamento das reservas do M15. Tabelas/colunas/funções novas são aditivas e permanecem. Estratégia preferida: fix-forward.

---

## 2026-12-09 — M14: correções operacionais (cobrança após broker, contato obsoleto, metadados de resposta)

PRD M14 (08/12/2026), a partir de um diagnóstico da equipe de Produtos (BV Group). Branch `feat/m14-operational-fixes`. Plano técnico aprovado com ajustes. **Concluído e em produção em 2026-12-09.** Migrations aplicadas, com distribuição de status da view idêntica antes e depois. Merge em `main` (`1a78dd6`) e deploy de produção na Vercel (`dpl_86NZZ5sPigPdrzMTF1A2Lv9Ji32H`, status Ready, commit status `success` no GitHub).

**RF01 — Cobrança automática continuava após o envio ao broker.** Causa raiz: `listarReservasParaCobranca` (`collection-pending.ts`) só filtrava por `audit_status.status = 'AGUARDANDO_RESPOSTA'` e nunca consultava `broker_sends`. A reserva só saía da cobrança quando o broker respondia. Correção:
- Nova regra em `src/features/brokers/cobranca-suspensa.ts`: envio ao broker com `status = 'enviado'` suspende a cobrança e o `sla_esgotado`. É retroativa por derivar de registros existentes. Envio com erro não suspende.
- Exclusão já na query, para não ocupar a janela lida do Supabase, e seleção paginada e ordenada por último contato (a query antiga não tinha `ORDER BY` e cortava em `limite * 4`).
- Em `cobrarUmaReserva`, verificação antes do ramo de SLA e, por último, imediatamente antes de `responderHotel`.
- Sem lock: a janela residual de uma cobrança já entregue ao Graph no mesmo instante do envio ao broker foi aceita pelo responsável.
- Não usa status manual, que tiraria a reserva da leitura de respostas.
- `pending.ts` passou a considerar só envios ao broker bem-sucedidos como conversa candidata: um envio com erro não tem conversa no Graph e casaria só por assunto.
- Linha informativa no detalhe da reserva.

**RF02 — Contato obsoleto podia ser usado.** Vazamentos confirmados:
- Import: `find(confirmado) ?? emailsDoHotel[0]`, regressão do commit `e112d4e` de 2026-10-26.
- Reenvio e resposta: destinatário herdado ou digitado, sem checagem.
- Cobrança: destinatário do último envio, mesmo marcado obsoleto depois.
- E-mail manual: um `23505` em endereço obsoleto seguia para o envio.
- `audit_status` e `/api/audit/[id]` contavam obsoleto como "tem e-mail".

Correção:
- Helper `src/features/hotels/contact-eligibility.ts`.
- Chokepoint em `executarEnvioEregistrar`: recusa antes do Graph, sem gravar `email_sends`, para que a reserva não vire `ERRO_NO_ENVIO`.
- 409 nas rotas manuais.
- Cobrança com destinatário obsoleto é pulada, sem trocar destinatário e sem incrementar, e notificada uma vez. As bloqueadas ficam fora do lote.
- Migration `20261209120100` recria a view a partir da definição viva, com rollback em `supabase/rollback/`.
- Regras confirmado/sugerido preservadas. **Divergência registrada para o M17 (critérios de contato):** o import aceita `sugerido` como fallback e o envio em massa só `confirmado`. A API `confirmar` de `/hoteis` aceita confirmar um obsoleto (decisão humana explícita, mantida). Não existe seletor de "contato cadastrado" na UI: a regra é aplicada pelo endereço, e um endereço digitado não cadastrado continua permitido.

**RF03 — Metadados de respostas.**
- Migration `20261209120000` (aditiva, nullable): `remetente_email`, `remetente_nome`, `assunto`, `origem` (`reply_origin`: hotel, broker, indeterminada) e `broker_send_id`.
- `read-mail.ts` passou a manter `from.emailAddress.name`, já presente no payload, e o critério de correspondência (conversa, cabeçalho ou assunto).
- `origin.ts` aplica uma regra determinística: vínculo forte primeiro; com só assunto, uma única candidata; nas duas candidatas, remetente exato desempata, e remetente nos dois dá `indeterminada`.
- Casos como o da Hotelbeds (conversationId novo a cada troca, assunto casando nas duas conversas, remetente de helpdesk) ficam `indeterminada` **por design**.
- Sem backfill: os dados nunca foram persistidos.
- Sem IA adicional. Dedup e `email_send_id` inalterados.

Testes: 196 (Vitest, mocks e dados sintéticos), typecheck, lint e build de produção OK. Helper compartilhado `src/lib/test/supabase-query-fake.ts` para os testes de seleção.

Homologação: não existe banco local de teste, e o responsável autorizou testar no banco real. O script `src/lib/jobs/__integration__/homologacao-m14.manual.ts` usa dados sintéticos (domínio `.invalid`), jobs restritos às reservas sintéticas (`somenteReservationIds`, novo parâmetro interno também em `processarLoteDeRespostas`) e Graph simulado por interceptação de `fetch`, sem nenhum envio real e sem chamada à OpenAI ou ao Tavily. Resultado: **18/18 verificações OK** e zero resíduo após a limpeza (registrada em `audit_log`). Os endpoints HTTP dos jobs não foram disparados.

---

## 2026-11-27 — Correção: resposta do Broker não era capturada pelo job de leitura automática

Usuário reportou (reservas YDKM7W — Vila Galé Salvador — e JM1XJW — HF Fenix Garden): usou "Enviar para Broker" pela primeira vez em produção (2026-11-26) e a Hotelbeds reconfirmou as duas reservas por e-mail, mas o dashboard nunca refletiu isso — só visível pelo Outlook.

**Causa raiz (duas, compostas):**

1. **Estrutural** (a mais grave): `listarReservasAguardandoResposta`/`processarLoteDeRespostas` (`src/features/hotel-replies/pending.ts`, `process-batch.ts`) só buscavam resposta na conversa do e-mail enviado ao **hotel** (`email_sends`). `broker_sends` é, por design original (ver migration `20261103130814_reconfirmacao_brokers.sql`), isolado do fluxo automático — decisão correta para cobrança/dedup, mas que também excluía o broker da **leitura** de resposta, sem essa distinção ter sido feita explicitamente até agora.
2. **Threading quebrado pelo helpdesk da Hotelbeds** (mesma classe dos casos de 2026-11-04/11-10, causa nova): confirmado via Graph API que a resposta definitiva da Hotelbeds (sistema de ticket Salesforce, domínio `sfdc.net`) chega com `conversationId` **novo a cada troca** (o próprio ack automático de abertura de ticket já tem um `conversationId` diferente do envio original, e a resposta final tem um terceiro `conversationId`), sem `In-Reply-To`/`References`. A única correlação possível é o assunto, prefixado com `#<número do ticket> ` a cada resposta (ex. `#62812466 RE: Confirmação de reserva - Vila Galé Salvador...`).

- `pending.ts`: `ReservaPendenteDeResposta.envio` (singular) virou `envios` (array) — sempre inclui o envio ao hotel e, quando existir, o **último** envio registrado em `broker_sends` da mesma reserva, como conversa candidata adicional para a busca de resposta.
- `process-batch.ts`: `processarLoteDeRespostas` busca mensagens em todas as conversas candidatas da reserva e deduplica por `internetMessageId` antes de interpretar — a resposta localizada por qualquer uma das buscas continua sendo persistida contra o `email_send_id` original (schema de `hotel_replies` não mudou).
- `read-mail.ts`: `mensagemCorresponde` agora remove um prefixo `#<dígitos> ` do assunto da mensagem recebida antes de comparar — sem isso, o fallback por assunto nunca batia contra o assunto original.
- Novo teste de regressão em `process-batch.test.ts` reproduzindo o caso (resposta só aparece na busca pela conversa do broker, não na do hotel). `read-mail.test.ts` já cobria fallback por assunto/in-reply-to — adaptado para incluir o prefixo de ticket.
- **Correção retroativa:** as duas respostas da Hotelbeds (confirmando as reservas, localizadas via Graph API com o fix já validado) foram reprocessadas pelo fluxo normal de produção, registradas em `audit_log`.
- Nenhuma mudança de schema/RLS: `broker_sends` já tinha `grant select` para `service_role` desde a migration original — só uma leitura nova a partir do job, que já roda com esse client.

---

## 2026-11-26 — Novo status manual "Reserva cancelada" no dashboard de auditoria

Pedido do usuário: marcar reservas canceladas pelo cliente com um status próprio, em vez de forçar o consultor a usar "Revisar" ou deixar o status automático desatualizado.

- Novo valor `RESERVA_CANCELADA` no enum `reconfirmacao.audit_status_manual` (migration `20261126130822`, revisada pelo `supabase-rls-reviewer` sem achados — só adiciona valor a enum já existente, nenhuma policy nova necessária).
- Mesmo padrão dos demais status de `STATUS_MANUAL_OPCOES` (`src/features/audit/status.ts`): só existe como override manual em `reservations.status_manual`, nunca calculado automaticamente — o sistema não tem como inferir cancelamento sozinho.
- Aparece automaticamente no filtro de status do dashboard (`audit-table.tsx`), no select de edição manual (`reservation-detail-dialog.tsx`) e no export (`/api/audit/export`), porque todos já iteram sobre `STATUS_AUDITORIA`/`STATUS_MANUAL_OPCOES` em vez de lista hardcoded. Também ganhou card de contagem em `METRICA_CARDS`.
- Decisão de produto (perguntado ao usuário): reserva cancelada deixa de ser elegível para cobrança automática (reenvio de 24h) e para a verificação periódica de resposta do hotel — sem precisar alterar `collection-pending.ts`/`pending.ts`, já que os dois jobs filtram por `audit_status.status = 'AGUARDANDO_RESPOSTA'` e o override manual sobrepõe o cálculo automático na view.

---

## 2026-11-24 — Correção: hotel no Brasil recebia e-mail em inglês por país errado vindo do Tavily

Usuário reportou reclamação de consultor: "o dashboard segue enviando email em inglês para hotéis no Brasil". Reproduzido com o caso indicado pelo usuário (hotel já confirmado "Intercity Sao Paulo Ibirapuera", cadastrado com `pais = "Porto Alegre"`).

**Causa raiz 1** em `extrairPais` (`src/lib/tavily/client.ts`): a resposta real da Tavily para esse hotel descreve cidade e país na mesma frase — *"the hotel is located in São Paulo, Brazil, with the address ... 04008-011 SAO PAULO, Brazil"*. `PADRAO_GENERICO` (`(?:located in|in)\s+([A-Z][a-z]+...)`) para na primeira palavra capitalizada após "in"/"located in", que é sempre a cidade, nunca alcançando o país que vem depois da vírgula na mesma frase — exatamente o padrão que causou "Porto Alegre" (um resultado de baixo score mencionava a sede da rede Intercity Hotels em Porto Alegre) e abriria espaço para qualquer outra cidade ser capturada em vez do país.

**Causa raiz 2** (composta, em `idiomaPorPais`, `src/lib/graph/email-template.ts`): mesmo nos casos em que a extração de país acertasse e devolvesse "Brazil" (grafia em inglês — a busca ao Tavily é sempre feita em inglês), o idioma ainda sairia errado, porque `PAISES_PORTUGUES`/`PAISES_ESPANHOL` só reconheciam grafia em português/espanhol ("brasil", "espanha", "mexico", ...), nunca a equivalente em inglês.

- `extrairPais`: após o match de `PADRAO_GENERICO` (cidade), busca agora uma vírgula imediatamente seguinte com outro nome capitalizado (`PADRAO_CIDADE_VIRGULA_PAIS`) — esse é o país e passa a prevalecer sobre a cidade capturada antes dele. Sem essa vírgula (frase não segue o padrão "City, Country"), mantém o comportamento anterior.
- `idiomaPorPais`: `PAISES_PORTUGUES`/`PAISES_ESPANHOL` passam a incluir também a grafia em inglês de cada país ("brazil", "spain", "dominican republic", ...), já que o país vindo do Tavily pode chegar nessa forma.
- Novos testes de regressão: `src/lib/tavily/client.test.ts` reproduz a resposta real da Tavily para o caso do Intercity (espera `pais === "Brazil"`); `src/lib/graph/email-template.test.ts` cobre `idiomaPorPais` com país em inglês ("Brazil" → pt, "Spain"/"Mexico" → es).
- Validado com chamada real à Tavily (PRD §7.2) para o nome exato do hotel reportado — resposta observada confirma a causa raiz e o fixture de teste reproduz essa resposta literalmente, não um caso sintético aproximado.
- Hotéis já cadastrados com país errado (ex. "Porto Alegre" no Intercity) não são corrigidos retroativamente por esta mudança — ela só afeta hotéis novos/reenriquecidos a partir de agora. Correção de cadastro existente é manual, via "Corrigir e-mail e país do hotel" no dialog da reserva (fluxo já existente desde 2026-10-29).

---

## 2026-11-10 — Anonimização de nomes de hóspede nos scripts de reprocessamento manual

Os scripts `.manual.ts` em `src/lib/jobs/__integration__/` (usados para reprocessar retroativamente respostas de hotel não capturadas, ex. correções de 04/11 e 10/11) incluíam nomes reais de hóspede no campo `hospedes` (contexto passado à IA), além de e-mail de contato de hotel e IDs opacos do Graph (`conversationId`/`internetMessageId`). Nome de hóspede é dado pessoal de cliente final e não precisa estar versionado em texto puro num script — o script já cumpriu seu propósito assim que a correção retroativa é aplicada, então preservar o nome real não tem valor histórico.

- Nomes reais substituídos por identificador genérico (`Hóspede 1, Hóspede 2, ...`), preservando a contagem de hóspedes (relevante para o contexto da IA) em todos os scripts afetados: `reprocessar-xybz9j.manual.ts`, `reprocessar-c5x24s-9d15x7.manual.ts`, `reinterpretar-7fx157.manual.ts`, `reprocessar-4ppzgw-b6czxs.manual.ts`.
- Motivo imediato: o classificador de permissões do Claude Code bloqueou `git add`/`git push` do script mais recente por conter esse tipo de dado ("Out-of-Place Publication") — o usuário preferiu corrigir a causa (dado pessoal desnecessário no repo) a só contornar o bloqueio.
- E-mail de contato de hotel (caixa corporativa genérica, não pessoa física) e IDs do Graph foram mantidos — são necessários para o script ser reexecutável/auditável e têm risco bem menor que nome de hóspede.

---

## 2026-11-10 — Correção: busca de resposta ao Graph não paginava, perdendo respostas fora da primeira página

Segunda rodada de "resposta vista na caixa pelo consultor mas ausente no sistema" (mesma classe de reclamação dos dois casos de 2026-11-04, mas causa raiz diferente e mais grave). Reportado pelo usuário (consultora Evelyn Travassos): duas reservas importadas e enviadas no dia anterior (4PPZGW — Grand Palladium Imbassaí Resort & Spa; B6CZXS — NH Collection Amsterdam Barbizon Palace) receberam resposta do hotel sem nenhum reflexo no dashboard, ~1h45 depois de recebidas.

**Causa raiz** em `buscarMensagensDaConversa` (`src/lib/graph/read-mail.ts`): a busca ao Graph usava só `$top=50` por janela de tempo (desde o envio), sem seguir `@odata.nextLink`. Diferente dos dois bugs de 04/11 (threading quebrado — conversationId/remetente divergente), aqui a correlação em si era válida nos dois casos: 4PPZGW tinha o mesmo `conversationId` do envio; B6CZXS tinha `conversationId` novo (resposta via sistema de ticket da Minor Hotels, repassada por Amazon SES), mas o assunto continha o assunto original como substring, batendo no fallback já existente. O problema é que nenhuma das duas mensagens chegava a ser avaliada por `mensagemCorresponde()` — elas estavam em páginas seguintes do resultado, nunca buscadas. Com o volume real de tráfego da caixa `produtos1@bvgroup.com.br` (múltiplas reservas enviadas/respondidas por dia), 50 mensagens já não cobrem mais uma janela de ~24h — confirmado nos dois casos reais via Graph API (a mensagem relevante ficava fora do primeiro lote de 50, em ambos).

- Corrigido: nova função `buscarTodasAsPaginas` segue `@odata.nextLink` até esgotar, com teto de segurança de 20 páginas (até 1000 mensagens) para não entrar em loop/custo descontrolado se a caixa acumular volume anormal. `graphFetch` (`src/lib/graph/client.ts`) passou a aceitar URL absoluta além de path relativo, necessário para repassar o `nextLink` (que já vem completo da API).
- Dois novos testes de regressão em `src/lib/graph/read-mail.test.ts`: mensagem correspondente encontrada numa página seguinte; teto de segurança não entra em loop infinito se `@odata.nextLink` nunca parar.
- **Correção retroativa:** as duas mensagens (Palladium recebida 2026-11-10T17:10:36Z, NH Collection recebida 2026-11-10T16:52:03Z) foram localizadas via Graph (com o fix já aplicado) e reprocessadas pelo fluxo normal de produção, script `src/lib/jobs/__integration__/reprocessar-4ppzgw-b6czxs.manual.ts`, registrado em `audit_log`. Resultado: ambas em `REVISAR` — 4PPZGW com número de confirmação do hotel mas sem confirmação explícita de reserva/regime; B6CZXS com o hotel confirmando reserva ativa mas pedindo contato com o broker (HotelDo), por ter sido feita via terceiro.
- Esse é o terceiro padrão de "resposta não capturada" identificado em menos de uma semana, e o mais estrutural dos três: os dois primeiros exigiam um tipo específico de quebra de threading (helpdesk de terceiro, atendente respondendo por e-mail individual); este afeta qualquer resposta, de qualquer hotel, bastando volume suficiente na caixa no dia. Como o usuário já sinalizou que a recorrência tende a aumentar, vale observar nas próximas semanas se o teto de 20 páginas chega a ser atingido em produção (sinal de volume diário muito acima do esperado) e se surgem novos padrões de perda de resposta além dos três já mapeados.

---

## 2026-11-04 — Correção: resposta de hotel vinda de remetente diferente do destinatário do envio não era capturada

Segundo caso do mesmo dia (reservas C5X24S — Hilton Orlando Buena Vista Palace - Disney Springs Area — e 9D15X7 — Sofitel Marrakech Palais Imperial & Spa), reportado pelo usuário logo após o fix do `conversationId` acima. Mesmo sintoma (consultor via a resposta na caixa `produtos1@bvgroup.com.br`, sistema não registrava nada), causa raiz diferente.

**Causa raiz** em `mensagemCorresponde` (`src/lib/graph/read-mail.ts`): a função exigia que o remetente da mensagem recebida fosse **exatamente igual** ao destinatário do envio original (`mensagem.remetente !== destinatarioHotel` → descarta). Em ambos os casos o e-mail foi enviado para um endereço genérico do hotel (`MCOBU_RES@hilton.com`, `H3569@sofitel.com`), mas a resposta chegou da caixa pessoal de um atendente (`Ryan.Wilkinson@Hilton.com`, `Zineb.RAJA@sofitel.com`) — com `conversationId`/`In-Reply-To` batendo perfeitamente com o envio original. A checagem de remetente reprovava a mensagem antes mesmo de avaliar conversationId ou in-reply-to, que é quem deveria decidir a correspondência.

- Corrigido: a checagem de remetente agora só exclui mensagens que vieram da **nossa própria caixa** (`caixaAutorizada()`, `produtos1@bvgroup.com.br`) — que era o propósito original do filtro (não processar nossa própria cópia enviada ou respostas manuais do consultor na mesma thread) — em vez de exigir igualdade com o destinatário do envio.
- Teste de regressão existente sobre "filtra nossa própria mensagem" foi ajustado para refletir a regra nova (remetente = caixa autorizada, não mais remetente ≠ destinatário). Novo teste cobrindo o caso real: hotel responde de um endereço diferente do destinatário original, com `conversationId` igual.
- **Correção retroativa:** as duas mensagens (Hilton recebida 2026-11-03T21:09:48Z, Sofitel recebida 2026-11-04T13:17:59Z) foram localizadas via Graph e reprocessadas pelo fluxo normal de produção, script `src/lib/jobs/__integration__/reprocessar-c5x24s-9d15x7.manual.ts`, registrado em `audit_log`. Resultado: C5X24S (Hilton) confirmada pelo hotel (nº 3104525797) mas regime alimentar/pagamento não informados na resposta → status `REVISAR`; 9D15X7 (Sofitel) confirmada com HCN QSRDMBBZ e regime alimentar confirmado → status `CONFIRMADA`.
- Com os dois bugs de captura de resposta corrigidos no mesmo dia (conversationId divergente + remetente divergente), vale continuar observando por mais alguns dias se surgem novos casos de "resposta vista na caixa mas ausente no sistema" — mas a cobertura dos padrões conhecidos de threading quebrado (helpdesk de terceiros e atendente individual respondendo por endereço genérico) está fechada.

---

## 2026-11-04 — Correção: resposta de hotel com `conversationId` diferente do original não era capturada

Caso reportado pelo usuário (reserva XYBZ9J, Universal's Endless Summer Resort - Dockside Inn and Suites): o consultor viu, pela própria caixa `produtos1@bvgroup.com.br`, que o hotel havia respondido à reconfirmação — mas o dialog da reserva no sistema só mostrava o envio original, sem nenhuma resposta na thread.

**Causa raiz** em `buscarMensagensDaConversa` (`src/lib/graph/read-mail.ts`): quando o envio tinha `conversationId` registrado (sempre tem), a *query feita ao Graph* já filtrava por `conversationId eq '...'` antes de baixar qualquer mensagem. A resposta real da reserva XYBZ9J chegou em `produtos1@bvgroup.com.br` com o header RFC `In-Reply-To` apontando corretamente para a mensagem original, mas com um `conversationId` **novo** — o remetente (`guestservices@universalorlando.com`, atendimento central da Universal Orlando, não o hotel) é respondido por um sistema de helpdesk (Salesforce, domínio `sfdc.net`) que não preserva o threading nativo do Exchange. O `$filter` por `conversationId` descartava essa mensagem antes dela sequer chegar a `mensagemCorresponde()`, que já tinha lógica de fallback por `in-reply-to`/`references`/assunto — só que esse fallback nunca rodava de fato quando `conversationId` estava preenchido, porque a mensagem já tinha sido excluída na chamada à API.

- Corrigido: a query ao Graph agora sempre filtra só por janela de tempo (`receivedDateTime ge <data do envio>`), igual ao que já era o comportamento quando não havia `conversationId`. Toda a correlação real (conversationId, in-reply-to/references, ou assunto) passa a ser sempre avaliada em memória por `mensagemCorresponde()`, como já era a intenção original do código.
- Novo teste de regressão em `src/lib/graph/read-mail.test.ts` reproduzindo o caso (conversationId do envio diferente do da resposta, correspondência só por `In-Reply-To`).
- **Correção retroativa do dado já perdido:** a mensagem (recebida em `produtos1@bvgroup.com.br` às 2026-11-04T00:42:11Z) foi localizada diretamente via Graph API e reprocessada com o fluxo normal de produção (`interpretarResposta` + `persistirInterpretacao`), script `src/lib/jobs/__integration__/reprocessar-xybz9j.manual.ts`, registrado em `audit_log` (`action: 'correcao_captura_resposta_nao_registrada'`). A interpretação da IA (chamada real, PRD §7.2) resultou em `REVISAR`: a mensagem é do atendimento central da Universal Orlando (não do hotel), que orienta contatar o hotel direto em `CustomerService@esdockside.com` — não confirma nem recusa a reserva. Ação pendente do consultor: usar "Corrigir e-mail e país do hotel" para trocar o contato cadastrado e reenviar.
- Esse `conversationId` divergente provavelmente afeta qualquer hotel cujo contato cadastrado seja uma central de atendimento genérica que reencaminha por um sistema de terceiros em vez de responder direto pelo Exchange/Outlook do hotel — não é exclusivo da Universal Orlando. Vale observar se outras reservas têm o mesmo padrão de "resposta vista pelo consultor na caixa mas ausente no sistema" após este fix entrar em produção.

---

## 2026-11-03 — Envio de cópia da reconfirmação ao Broker (fornecedor da reserva)

Pedido novo do usuário: além do hotel, o consultor às vezes precisa mandar cópia da reconfirmação ao Broker (o fornecedor da reserva — `reservations.fornecedor`, ex. Ratehawk, Expedia, HotelDo), para manter o intermediário informado da conferência em andamento.

- Novo botão "Enviar para Broker" em `ReservationDetailDialog`, ao lado de "Corrigir e-mail e país do hotel". Abre um formulário de e-mail/país pré-preenchido com o cadastro existente do broker (se já houver um para aquele fornecedor); salvar dispara `POST /api/reservations/[id]/enviar-para-broker`.
- Novas tabelas `reconfirmacao.brokers` (1 cadastro por nome de fornecedor, reaproveitado entre reservas — mesmo padrão de `hotels`, mas sem `hotel_emails`/Tavily: e-mail único, sempre manual) e `reconfirmacao.broker_sends` (histórico de envios). Migration `20261103130814`, revisada pelo `supabase-rls-reviewer` sem achados bloqueantes.
- Decisão de modelagem: `broker_sends` é deliberadamente separada de `email_sends` — não participa de dedup, da constraint `unique(internet_message_id)`, nem do cálculo de `audit_status`/fluxo de leitura de resposta/cobrança automática (tudo isso pressupõe destinatário = hotel). Envio ao broker é ação manual e repetível do consultor, sem bloqueio de reenvio.
- Conteúdo enviado: cópia como novo e-mail (reaproveita assunto/`corpo_html` já montados e gravados no último `email_sends` da reserva), não um forward real via Graph — mais simples e não depende do `graph_message_id` do envio ao hotel ainda existir/ser aceito pela API.
- Se o cadastro do broker já existe e o consultor edita e-mail/país no formulário, o cadastro é atualizado (não cria um registro novo nem mantém o valor antigo) — decisão do usuário, mesmo espírito de "Corrigir e-mail e país do hotel".
- Nova tela `/brokers` (menu "Brokers" no header): lista e permite editar e-mail/país dos brokers cadastrados. Sem criação manual nem merge — um broker só nasce a partir do primeiro envio feito pelo dialog de reserva.

---

## 2026-10-29 — Correção de contato do hotel passa a corrigir também o país, não só o e-mail

Caso relatado pelo usuário: quando o hotel cadastrado estava errado por completo (resposta vindo de outro fornecedor/domínio, ex. reserva X263VJ), o botão "Corrigir e-mail do hotel" só permitia trocar o e-mail — mas se o hotel cadastrado é de fato outro, o país também pode estar errado, e o idioma do e-mail (`idiomaPorPais`, derivado de `reconfirmacao.hotels.pais` desde o Milestone 7) seguiria usando o país antigo mesmo após a correção.

- Botão renomeado para "Corrigir e-mail e país do hotel"; formulário (`ReservationDetailDialog`) ganhou um segundo campo de texto para o país, pré-preenchido com o país atual do hotel. Ambos os campos são obrigatórios — a correção sempre pede os dois juntos, mesmo quando só um estava errado (decisão do usuário: menos risco de esquecer de checar o país do que deixá-lo opcional).
- `POST /api/reservations/[id]/corrigir-email-e-reenviar`: antes de obsoletar/trocar o e-mail, agora também faz `UPDATE` em `reconfirmacao.hotels.pais` (com `pais_fonte: 'manual'`, `pais_a_confirmar: false` — mesmo padrão de confirmação manual já usado em `criarHotel`, Milestone 5). O reenvio da reconfirmação usa o país recém-corrigido (não mais o `hotel.pais` lido antes do update), então o idioma do e-mail já sai correto na mesma chamada, sem lógica de idioma nova — `idiomaPorPais` já fazia esse trabalho.
- `audit_log` da ação (`hotel_email_corrected_and_resent`) passou a registrar também `novo_pais`/`pais_anterior` em `metadata`.

---

## 2026-10-29 — Correção: IA confundia HCN informado em texto corrido com "não informado", e status de auditoria escondia pendência atrás de "Não confirmada"

Caso real reportado pelo usuário (localizador 7FX157, MR Hotel): o hotel respondeu "Reserva confirmada bajo el codigo 40399990202", com regime alimentar e pagamento também confirmados em texto corrido (sem usar a sigla "HCN"). Dois problemas:

**1. IA extraiu o número mas disse que o HCN não foi informado.** A IA (`gpt-5-nano`) preencheu corretamente `numero_confirmacao_hotel` com "40399990202", mas ao mesmo tempo registrou a pendência "HCN não informado" e rebaixou `reserva_confirmada` para `NAO` — contradição interna entre os próprios campos da mesma resposta. Causa: o prompt (`src/lib/openai/client.ts`) já instruía a IA a extrair números em formatos variados, mas não deixava explícito que um número já extraído (mesmo sem o rótulo literal "HCN") conta como o HCN pedido, nem que `reserva_confirmada = NAO` é exclusivo para recusa/cancelamento — nunca para "falta um dado". Corrigido reforçando as duas regras no prompt, com exemplos ("bajo el código X", "sob o código X") e uma instrução CRÍTICA nova proibindo registrar "HCN não informado" quando um número já foi extraído em `numero_confirmacao_hotel`/`confirmacoes_multiplas`.

**2. Dashboard mostrava "Não confirmada" quando deveria mostrar "Revisar".** Mesmo com a IA errando o campo acima, o problema de fundo estava na view `reconfirmacao.audit_status`: `reserva_confirmada = false` sempre virava o status definitivo `NAO_CONFIRMADA`, sem chance de cair em `REVISAR` mesmo havendo pendência/divergência registrada em `hotel_replies.pendencias`/`divergencias` — diferente do que já acontecia para `reserva_confirmada = true` com pendência (que corretamente vai para `REVISAR`). Migration `20261029130000`: `NAO_CONFIRMADA` agora exige ausência de pendência e divergência (recusa limpa do hotel); havendo qualquer uma das duas, cai em `REVISAR`. Rede de segurança deliberada contra erro futuro da IA nesse campo específico, não só a correção pontual do prompt. Efeito retroativo imediato na view (sem precisar corrigir o dado já gravado): a reserva 7FX157 passou de `NAO_CONFIRMADA` para `REVISAR` assim que a migration foi aplicada.

Novo fixture de regressão em `src/features/hotel-replies/fixtures/regression-cases.ts` reproduzindo o caso (confirmação em texto corrido com código, sem rótulo "HCN") com a saída esperada após a correção de prompt: `reserva_confirmada = SIM`, status `REVISAR` (pendência real remanescente é só o regime alimentar não confirmado explicitamente).

**Correção retroativa do dado já gravado (reserva 7FX157):** validado contra a OpenAI real (chamada deliberada de integração, PRD §7.2) que o prompt corrigido interpreta a resposta do MR Hotel corretamente: HCN extraído (40399990202), regime alimentar confirmado ("Desayuno incluido" = café da manhã), sem pendência — resultando em `CONFIRMADA`. Como a interpretação original já tinha sido persistida em `hotel_replies` antes da correção de prompt, e o motor não reprocessa respostas automaticamente, a linha precisou ser reinterpretada e atualizada manualmente: migration `20261029140000` concede `GRANT UPDATE` em `reconfirmacao.hotel_replies` para `service_role` (tabela é fato histórico imutável por design desde o Milestone 2 — nunca teve UPDATE, nem para `service_role`; o grant é exceção deliberada para correção operacional pontual de erro de interpretação da IA, nunca para `authenticated`/UI). Script `src/lib/jobs/__integration__/reinterpretar-7fx157.manual.ts` reinterpreta a mensagem já recebida e grava o resultado, registrando a correção em `audit_log` (`action: 'correcao_interpretacao_ia'`). Resultado final confirmado em `audit_status`: `status = CONFIRMADA`. **Nota sobre não-determinismo:** a mesma chamada à IA produziu resultados ligeiramente diferentes entre tentativas (uma rodada destacou divergência de tipo de quarto como pendência e caiu em `REVISAR`; outra não) — comportamento esperado de LLM, aceito nesta correção pontual sem alterar critério de negócio. Débito técnico novo: não existe hoje um mecanismo de reprocessamento de resposta pela UI — qualquer correção futura de interpretação exige script manual como este, registrado no backlog abaixo.

---

## 2026-10-28 — Correção: cobrança automática (reenvio após 24h) falhava silenciosamente desde 26/10

Usuário notou que uma reserva em AGUARDANDO_RESPOSTA desde 26/10 (>44h) nunca recebeu a cobrança automática esperada (PRD/Milestone 11: lembrete ao hotel após 24h sem resposta, até 3 tentativas — não é "3 dias" como lembrado inicialmente, é 24h por tentativa). Investigação via `vercel logs` (painel de logs do projeto, não a CLI — retenção de runtime logs no plano Hobby é de só 30 min) encontrou o erro real do cron `/api/jobs/cobrar-hoteis`, repetido todo dia desde 26/10:

```
{ code: '42703', message: 'column audit_status.cobranca_tentativas does not exist' }
```

Causa: a migration `20261022120000` (Milestone 11) tinha adicionado `cobranca_tentativas`/`cobranca_ultima_em` à view `reconfirmacao.audit_status`. Duas migrations seguintes do mesmo dia 26/10 (`20261026130000` e `20261026140000`, ambas sobre o status `EMAIL_NAO_ENCONTRADO`) recriaram a view (`drop view` + `create view`) a partir de uma cópia anterior ao Milestone 11, regredindo-a sem essas duas colunas — ninguém percebeu porque o erro só aparece em runtime do cron (1x/dia), não em teste/build, e falha silenciosamente sem notificar (erro ocorre antes de qualquer chamada a `notificar()`).

Corrigido com a migration `20261028190000`: recria `audit_status` reincorporando as duas colunas, mantendo a lógica mais recente de `EMAIL_NAO_ENCONTRADO` (qualquer e-mail cadastrado, confirmado ou sugerido). Aplicada diretamente em produção via Supabase Management API (mesmo padrão já usado nas migrations anteriores) — confirmado que a view voltou a ter as colunas e que a query do job roda sem erro. Nenhuma mudança de código em `collection-pending.ts`/`collection.ts` foi necessária; eles já esperavam essas colunas corretamente, só a view estava desatualizada.

**Lição para próximas migrations que recriam `audit_status`:** sempre partir do `SELECT` mais recente da view (não copiar de uma migration anterior) — `drop view` + `create view` não é incremental, qualquer coluna adicionada numa migration intermediária precisa ser replicada manualmente na próxima recriação.

---

## 2026-10-28 — Correção de e-mail errado do hotel e reenvio no dialog de reserva

Caso real: reserva 7FX157 caiu em REVISAR porque o e-mail cadastrado do hotel (MR Hotel) estava errado — a resposta recebida veio de um domínio/fornecedor diferente (M&R Hotel Management vs. HotelDo nos dados da reserva), sem referência à reserva. Sem como corrigir o e-mail e reenviar pela própria tela, o consultor dependia de replicar manualmente o fluxo de `/hoteis` e depois reenviar por fora.

Novo botão "Corrigir e-mail do hotel" em `ReservationDetailDialog`, ao lado de "Histórico com o hotel" (só aparece quando já há envio registrado). Abre um campo de e-mail que, ao salvar, chama a nova rota `POST /api/reservations/[id]/corrigir-email-e-reenviar`:

- Marca como `obsoleto` todo e-mail ativo (`confirmado` ou `sugerido`) do hotel em `hotel_emails` — evita que o e-mail errado continue sendo usado em outras reservas do mesmo hotel.
- Insere o e-mail corrigido já como `confirmado` (mesmo nível de confiança de uma correção manual em `/hoteis`); se já existir (unique `hotel_id, email`), reconfirma em vez de duplicar.
- Reenvia a reconfirmação como um **novo envio original** (`enviarReconfirmacaoInicial`, `tipo: 'reconfirmacao_inicial'`), não como `reenvio` de uma thread — o e-mail errado nem é o mesmo hotel/pessoa, então não faz sentido responder a ele.
- Zera `reservations.status_manual` para o status automático recalcular a partir do novo `email_send` (view `audit_status` usa sempre o último envio) — a reserva volta para `AGUARDANDO_RESPOSTA` em vez de continuar presa em `REVISAR` por causa da resposta antiga.

O histórico anterior (envio e resposta divergente) continua visível no dialog, sem ser apagado — só deixa de determinar o status atual.

---

## 2026-10-27 — Scroll no modal de detalhe da reserva

Com o e-mail completo do hotel (melhoria anterior) e sua tradução expandidos, o conteúdo do `ReservationDetailDialog` passou a ultrapassar a altura da tela em respostas longas, cortando o topo (título) e o rodapé (botões Cancelar/Salvar) para fora da área visível — sem como rolar.

`DialogContent` (componente genérico em `components/ui/dialog.tsx`) não tem `max-height`/`overflow` por padrão; não alterado ali para não afetar outros dialogs do app. Em vez disso, `max-h-[85vh] overflow-y-auto` foi adicionado só na instância deste dialog (`reservation-detail-dialog.tsx`). Efeito colateral aceito: `DialogFooter` (que antes ficava fixo colado na borda inferior) agora rola junto com o resto do conteúdo — troca razoável por garantir que título e botões fiquem sempre alcançáveis via scroll.

---

## 2026-10-27 — Botão de tradução do e-mail completo do hotel

Segue direto da melhoria anterior (abaixo): como o e-mail completo do hotel passou a ficar visível, boa parte chega em inglês/alemão/espanhol (hotéis internacionais) e o consultor pediu uma forma de traduzir sem sair da tela.

- Nova função `traduzirTextoIA` em `lib/openai/client.ts`: chamada simples ao `gpt-5-nano` (sem JSON Schema), prompt fixo de tradução PT-BR preservando números/nomes/formatação.
- Nova rota `POST /api/hotel-replies/[id]/traduzir`: busca `corpo_texto` da resposta pelo `hotel_replies.id` e traduz. Sem `audit_log` — é leitura, não altera estado da reserva.
- `ReservationDetailDialog`: botão "Traduzir para português" dentro do `<details>` do e-mail completo, com cache em memória por `hotel_replies.id` (não retraduz ao alternar "Ver original"/"Ver tradução") e chamada só sob demanda — nunca automática, para não gerar custo de API em todo envio/carregamento de tela (PRD §7 nunca se aplica aqui pois é ação explícita do usuário, não teste, mas o princípio de não gastar API à toa segue valendo).

---

## 2026-10-27 — Dialog de reserva mostra o e-mail completo do hotel, não só o resumo da IA

Usuário reportou que, para validar uma resposta divergente com confiança, precisava ver a mensagem real do hotel — só tinha acesso ao `resumo` gerado pelo `gpt-5-nano`, que pode errar ou simplificar demais (caso real: resumo apontando "divergência de fornecedor" sem o consultor conseguir conferir o texto original).

`reconfirmacao.hotel_replies.corpo_texto` (corpo integral da resposta do hotel) já era gravado desde o Milestone 6 e já vinha na resposta de `/api/audit/[id]` (`select("*, hotel_replies(*)")`), só não era exibido. Adicionado um `<details>` "Ver e-mail completo do hotel" em `ReservationDetailDialog` sob cada resposta, mostrando `corpo_texto` com `whitespace-pre-wrap`. Nenhuma mudança de API ou migration necessária — só UI.

---

## 2026-10-26 — Correção: e-mail "sugerido" (Tavily) também dispara envio automático

Bug reportado pelo usuário logo após o deploy da mudança anterior: a tela `/hoteis` continuava mostrando e-mails recém-encontrados pelo Tavily como "A confirmar" e o import não disparava envio para eles — a trava de "só e-mail confirmado por humano dispara envio automático" (PRD §4.2 item 2) nunca tinha sido removida, só o status `NAO_ENVIADO`/`EMAIL_NAO_ENCONTRADO` foi ajustado por cima dela. Resultado: toda reserva cujo hotel só tinha e-mail sugerido continuava sem envio, sem diferença prática do comportamento antigo.

Corrigido removendo essa trava a pedido explícito do usuário (volume real de reservas torna inviável revisar e-mail por e-mail antes de cada import):
- `/api/reservations/import/confirm`: usa qualquer e-mail do hotel (prioriza `confirmado` quando há mais de um, mas não exige mais).
- Migration `20261026140000`: `EMAIL_NAO_ENCONTRADO` na view `audit_status` agora significa "nenhum e-mail cadastrado" (confirmado ou sugerido), não mais "nenhum confirmado".
- `/api/audit/[id]` e `ReservationDetailDialog`: campo renomeado de `temEmailConfirmado` para `temEmailDisponivel`, mesma mudança de semântica.

A confirmação manual em `/hoteis` continua existindo como ação do consultor (ele ainda pode promover um e-mail sugerido a confirmado, ou corrigi-lo), só deixou de ser pré-requisito do primeiro envio.

---

## 2026-10-26 — Envio automático pós-import e status "E-mail não encontrado"

Dois problemas reportados pelo usuário em teste de produção no localhost, com volume real de reservas:

1. **Import exigia aprovação implícita demais.** O botão da tela de upload se chamava "Confirmar importação" e dava a entender que o envio dos e-mails ficava pendente de uma segunda etapa — na prática o backend (`/api/reservations/import/confirm`) já envia automaticamente para todo hotel com e-mail confirmado desde o Milestone 7, sem exigir aprovação por reserva. Renomeado o botão/mensagens para deixar isso explícito (`import-form.tsx`): "Importar e enviar reconfirmações".
2. **Hotel sem e-mail confirmado caía em `NAO_ENVIADO`**, indistinguível de "ainda não processamos essa reserva" — o consultor não tinha como saber, olhando o dashboard, que aquele caso específico precisava de ação manual (inserir e-mail). Resolvido com:
   - Novo valor de status `EMAIL_NAO_ENCONTRADO` no enum `reconfirmacao.audit_status_manual` e recálculo da view `reconfirmacao.audit_status` (migration `20261026130000`): quando não há `hotel_emails` com `confiabilidade = 'confirmado'` para o hotel da reserva **e** nunca houve tentativa de envio, o status passa a ser `EMAIL_NAO_ENCONTRADO` em vez de `NAO_ENVIADO`.
   - Nova rota `POST /api/reservations/[id]/enviar-com-email-manual`: grava o e-mail informado pelo consultor em `hotel_emails` (já como `confirmado`, mesmo nível de confiança de uma confirmação em `/hoteis`) e dispara `enviarReconfirmacaoInicial` na mesma chamada.
   - `ReservationDetailDialog` passa a mostrar um campo de e-mail + botão "Enviar reconfirmação" quando a reserva não tem envio nem e-mail confirmado (`/api/audit/[id]` agora retorna `temEmailConfirmado`).

Essa migration reaproveita exatamente o padrão de aplicação via Supabase Management API (`SUPABASE_ACCESS_TOKEN` + `/v1/projects/{ref}/database/query`) já usado nas sessões anteriores, porque o histórico de migrations do CLI diverge do estado real do projeto (compartilhado com o TripQuote, que aplica as suas por fora deste repositório) — `supabase db push` não é seguro aqui.

---

## 2026-10-26 — Lançamento em produção (Milestone 13 concluído)

Projeto publicado em `reconfirmacao-hotel-online.vercel.app`. Hardening final: revisão consolidada de RLS (aprovada, sem bloqueantes), revisão de segurança (sem credencial exposta, rotas de job/admin protegidas), remoção de `GOOGLE_PLACES_API_KEY` morta, validação Zod em `/api/reservations/import/confirm`, troca de `MS_GRAPH_AUTHORIZED_EMAIL`/`NOTIFICACAO_EQUIPE_EMAIL` para `produtos1@bvgroup.com.br`.

Dois bugs de Next 16 Cache Components encontrados no teste de fumaça pós-deploy e corrigidos no mesmo dia:
- `/`, `/dashboard`, `/admin/custos` quebravam com "This page couldn't load" — `getCurrentUserWithProfile()` e `MetricCards` liam sessão/cookies sem `await connection()`, expondo `Date.now()` interno do SDK Supabase durante prerendering estático.
- Menu de notificações quebrava ao abrir (`MenuGroupContext is missing`) — `DropdownMenuLabel` usado sem o `DropdownMenuGroup` ancestral que o Base UI exige.

Pendências fora do alcance deste repositório, registradas no Milestone 13 do PLAN, aguardando ação manual do usuário:
- Redirect URLs de produção no Supabase (Authentication → URL Configuration) — mudança de infraestrutura compartilhada com o TripQuote.
- Budget alert na OpenAI e no Tavily (PRD §12.5) — configuração nos painéis desses provedores.

---

## Débito técnico conhecido (candidatos a próximas melhorias)

Lista viva — mover para uma entrada datada acima quando resolvido, não apagar daqui até lá.

- **Seleção de cobrança filtra suspensas/bloqueadas no cliente** (achado do `code-reviewer` no M14). As suspensas por broker são excluídas na query via lista de IDs (até 300; acima disso, só em memória) e as bloqueadas por contato obsoleto só em memória. Como continuam `AGUARDANDO_RESPOSTA` e são as de contato mais antigo, ficam no topo da ordenação. Com o teto de 10 páginas de 100, o starvation volta se o acumulado passar de ~1000 linhas (hoje: 2 suspensas e 0 bloqueadas). Correção definitiva: filtro no servidor (view ou RPC com `not exists` em `broker_sends`/`hotel_emails`). A métrica `suspensasPorBroker` também subconta acima de 300. A seleção paginada recalcula a view até 11 vezes por disparo: observar o tempo do cron na Vercel.

- **`authenticated` tem INSERT em `hotel_replies`** (anterior ao M14). O job grava via service_role, mas grant e policy permitem que um consultor ativo insira pelo PostgREST. Com o M14, isso inclui `origem`/`remetente_email` forjados, que iriam para o histórico e para o PDF do M16. Se confirmado que o client nunca insere: `revoke insert ... from authenticated` + `drop policy hotel_replies_insert`.
- **`hotel_replies.broker_send_id` sem garantia de mesma reserva que `email_send_id`.** O código só grava broker_send da própria reserva; o banco não impõe (trigger possível). O M14 impõe apenas `broker_send_id is null or origem = 'broker'`.
- **CHECK `hotel_replies_broker_send_id_origem_check` aceita `origem = NULL` com `broker_send_id` preenchido** (M14). A expressão `broker_send_id is null or origem = 'broker'` avalia `false OR NULL = NULL` quando `origem` é NULL, e uma constraint CHECK só rejeita `false`. Uma linha com `broker_send_id` e sem origem passa. O código atual nunca grava essa combinação. Correção sugerida: `broker_send_id is null or origem is not distinct from 'broker'` (ou `... or (origem is not null and origem = 'broker')`), validando antes que nenhuma linha viola a nova expressão.

- **Reimportar uma RoomingList com a mesma reserva alterada (ex. nome de hóspede corrigido) cria outra reserva e outro e-mail** (M15, consequência da assinatura incluir a composição — regra aprovada: "diferença real = reserva distinta"). O preview só avisa "mesmo localizador com outros dados". Se a operação mostrar que isso é frequente, decidir entre classificar como duplicata quando as 6 chaves batem ou tratar a alteração como complemento.
- **Habs ausente/inválido vira 1 quarto com aviso** (M15, regra aprovada). Quantidade presumida entra na assinatura e no e-mail simples; avaliar tornar a linha inválida.
- **View `audit_status` decide CONFIRMADA só pelos booleanos da última resposta, sem olhar `pendencias`/`divergencias`** (anterior ao M15; no M15 a reserva multiacomodação com problema na resposta já é gravada como não confirmada). Correção sugerida em milestone próprio, recriando a view a partir da definição viva.
- **`hotel_replies` sem modelo/versão do prompt** (ver item já existente abaixo): o M15 mudou prompt e schema; sugerido `VERSAO_PROMPT` gravado por resposta.
- **Erros internos (corpo de erro da OpenAI, erros do Supabase) chegam ao navegador** pelo resumo do botão "Verificar respostas agora" (anterior ao M15). Devolver mensagem genérica.
- **Corrida entre o confirm do import e o cron `enviar-pendentes`** (anterior ao M15): a reserva recém-criada fica `NAO_ENVIADO` até o envio e o cron pode enviar junto. Barreira sugerida no chokepoint para `reconfirmacao_inicial`.
- **Mensagem com vínculo forte a reserva fora da leitura (confirmada ou com status manual) é ignorada em silêncio e buscada de novo a cada ciclo** (M15). Avaliar notificar uma vez.
- **Grafias diferentes de um hotel novo no mesmo arquivo** podem formar dois grupos no preview e, no confirm, casar com o mesmo hotel recém-criado — reserva dividida em duas (anterior ao M15, agravado pela chave nova).
- **`respostas_ambiguas` sem `resolvido_por`/`resolvido_em`**, `candidatas` sem FK; e **`auditoria_atualizada_por`/`_em` preenchidos pelo client** (forjáveis; preencher por trigger).
- **`normalizar_texto` é IMMUTABLE mas depende da versão Unicode do servidor** (`normalize()`): num upgrade major do Postgres, rodar os vetores de normalização e `REINDEX` do índice `(hotel_id, normalizar_texto(localizador))`.
- **Assunto do e-mail sem identificador único da reserva** (M15, decisão do responsável de manter o assunto). Reservas distintas do mesmo hotel com o mesmo localizador e check-in têm assunto idêntico; uma resposta que só casa pelo assunto (ex. sistemas de ticket que trocam o `conversationId`) vira **ambígua** e exige ação humana. Acompanhar o volume de `reconfirmacao.respostas_ambiguas`.
- **Sem interface para associar respostas ambíguas** (M15). A associação posterior é por script manual (o corpo não é guardado; recupera-se pelo `graph_message_id`). Construir tela se o volume justificar.
- **Índice de envios carregado em memória a cada execução da leitura** (M15, `send-index.ts`): todos os `email_sends`/`broker_sends` enviados (~190 linhas hoje), paginado. Linear e pequeno; observar o tempo do cron e migrar para busca no servidor se crescer.

- **DELETE de hotel cascateia `hotel_emails` silenciosamente.** Fora do fluxo de merge, qualquer consultor autenticado pode apagar um hotel e perder e-mails de contato vinculados sem aviso (`on delete cascade`, sem soft-delete). Sugestão do `supabase-rls-reviewer` (Milestone 13): revogar DELETE de `authenticated` em `hotels`/`hotel_emails` (mesmo padrão já usado em `reservations_delete_service_role`) ou adicionar trigger de bloqueio fora do merge.
- **DELETEs de correção via `service_role` não deixam rastro em `audit_log`.** Sem soft-delete/histórico, uma remoção manual de dado (hotel/reserva duplicada, por exemplo) não é auditável depois do fato. Mitigação simples: inserir manualmente uma linha em `public.audit_log` antes/depois de qualquer DELETE desse tipo.
- **`hotel_replies` sem coluna de "versão do prompt".** Se o prompt de interpretação de IA mudar ao longo do tempo, não há como correlacionar custo/qualidade por versão retroativamente — só rastreável pelo histórico de commits do prompt em si.
- **Usuário de sistema (`sistema-jobs@reconfirmacao.internal`) sem marcação visual em `/admin/usuarios`.** Aparece na lista como se fosse um consultor real; mitigação cosmética pendente (badge ou filtro).
- ~~**Limite de Cron Jobs do plano Vercel Hobby (1x/dia).**~~ **Corrigido/esclarecido em 2026-12-10:** não é mais o estado real — um agendador externo (n8n) chama `ler-respostas` a cada 15 min em produção, independente do limite do plano Hobby da Vercel. `vercel.json` não declara mais nenhum cron (removido em 2026-12-10, ver entrada "Adequação de infraestrutura: remoção do Cron redundante da Vercel") — o n8n é a única fonte de disparo.
- **Convite de usuário e reset de senha redirecionam para o domínio do TripQuote.** Templates de e-mail (Authentication → Emails, compartilhados por projeto Supabase) montam o link manualmente com `{{.SiteURL}}` fixo, ignorando `redirectTo`. Requer decisão de produto que afeta os dois sistemas (ajustar template/Site URL, ou hub de login próprio) — não resolvido no escopo deste repositório.
- **Sem mecanismo de reprocessamento de resposta de hotel pela UI.** Se a IA interpretar uma resposta incorretamente (ex. caso real da reserva 7FX157, 2026-10-29), a única forma de corrigir o dado já gravado é um script manual pontual (`reinterpretar-*.manual.ts`) usando o `GRANT UPDATE` de exceção concedido em `hotel_replies` (migration `20261029140000`, restrito a `service_role`). Não há botão "Reinterpretar" no dialog de detalhe da reserva. Considerar construir essa funcionalidade se esse tipo de correção se tornar recorrente.
