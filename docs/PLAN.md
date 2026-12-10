# PLAN — Reconfirmação de Hotéis (Web)

> **Status: CONCLUÍDO (2026-10-26).** Milestones 0–11 e 13 entregues e em produção (`reconfirmacao-hotel-online.vercel.app`); Milestone 12 (migração de histórico) permanece opcional, fora do escopo de lançamento, e não foi iniciado. Restam só duas ações fora do alcance deste repositório, pendentes de execução manual pelo usuário: Redirect URLs de produção no Supabase (mudança de infraestrutura compartilhada com o TripQuote) e budget alert na OpenAI/Tavily — ambas documentadas no Milestone 13. Este arquivo passa a ser histórico de referência; melhorias e débitos técnicos pós-lançamento entram em `docs/CHANGELOG.md`. Exceção: milestones pós-produção com PRD próprio (a partir do M14, 2026-12) também são registrados aqui.

Plano de construção em milestones, derivado de `docs/PRD.md` e `CLAUDE.md`. Cada milestone é incremental, testável e termina com um commit. Ordem: **setup → interface (com dados mockados) → backend real → integrações externas → jobs assíncronos → deploy**, conforme pedido — a UI nasce primeiro, navegável e visualmente completa, e o backend vai substituindo os mocks por trás dela sem redesenhar telas.

Convenção de branch: `milestone/NN-slug`, a partir de `main`. Cada milestone é mergeado em `main` antes de iniciar o próximo (não trabalhar dois milestones em paralelo na mesma branch).

---

## Milestone 0 — Setup do projeto

**Branch:** `milestone/00-setup`

**Objetivo:** Scaffold do projeto rodando localmente, conectado ao Supabase compartilhado, com schema `reconfirmacao` criado (vazio) e identidade visual SNOW aplicada — base para todos os milestones seguintes.

**Entregas:**
- [x] `npx create-next-app` (App Router, TypeScript, Tailwind) na raiz do projeto
- [x] Estrutura de pastas conforme `CLAUDE.md` (`src/app`, `src/features`, `src/lib`, `src/components/ui`, `supabase/migrations`)
- [x] shadcn/ui instalado e configurado
- [x] Tema SNOW aplicado via skill `snow-theme` (tokens de cor em `globals.css`/`tailwind.config`, raio, sombra, fonte)
- [x] Clients Supabase (`src/lib/supabase/`): client de browser (anon key) e client de servidor (service role), lendo credenciais do `.env` da raiz — nunca hardcoded
- [x] `.env.example` criado (mesmas chaves do `.env`, valores vazios/fake) e `.env` confirmado no `.gitignore`
- [x] Migration inicial: `CREATE SCHEMA reconfirmacao` (schema vazio, sem tabelas ainda — ver Milestone 2 para o schema de dados)
- [x] Verificação via Supabase API/CLI de que nenhum nome de tabela planejado (`hotels`, `reservations`, `email_sends`, `hotel_replies`, `audit_status`) colide com o schema `public` atual do TripQuote
- [x] Git inicializado neste diretório (`reconfirmacao/`), primeiro commit com `.gitignore` correto (nunca commitar `.env`, `node_modules`, `.next`)
- [x] README mínimo: como rodar localmente (`npm install`, `npm run dev`), onde estão as credenciais (`.env` na raiz)
- [x] Layout raiz da aplicação renderiza (`/`) com header/nav básico já na identidade SNOW, confirmando que o tema está de fato aplicado

**Commit final:** `chore: scaffold do projeto Next.js + Supabase + tema SNOW`

---

## Milestone 1 — Autenticação e papéis (reuso do TripQuote)

**Branch:** `milestone/01-auth`

**Objetivo:** Login funcional via Supabase Auth, reusando `public.profiles` do TripQuote — qualquer usuário já cadastrado no TripQuote consegue entrar aqui com a mesma conta, e o papel (`consultant`/`admin`) já vem pronto.

**Entregas:**
- [x] Tela de login (`/login`) com e-mail/senha via Supabase Auth, estilo SNOW
- [x] Fluxo de "esqueci minha senha": tela `/esqueci-senha` (solicita e-mail de reset via Supabase Auth) + tela `/redefinir-senha` (define nova senha a partir do link recebido por e-mail)
  - **Atenção (schema compartilhado com o TripQuote):** `Site URL`/`Redirect URLs` em Authentication → URL Configuration são config **por projeto Supabase**, não por schema — não existe "URL por schema". Hoje o `Site URL` aponta para o domínio do TripQuote/SnowQuote (`https://snowquote.vercel.app/`). Para não redirecionar o reset de senha deste sistema para lá, sem mexer no `Site URL` do TripQuote: (1) adicionar `http://localhost:3000/redefinir-senha` (porta do `npm run dev`) na lista de **Redirect URLs** — é o único domínio deste sistema até a Milestone 13 (deploy), não há domínio de produção ainda; (2) toda chamada de `resetPasswordForEmail()` no código deste sistema deve passar `redirectTo` explicitamente apontando para essa URL — nunca depender do `Site URL` padrão. Quando o deploy acontecer (Milestone 13), trocar/adicionar o domínio de produção na mesma lista e no `redirectTo`.
    - **Pendente de ação manual:** a alteração de `Redirect URLs`/`Site URL` do projeto Supabase é uma mudança de infraestrutura compartilhada (afeta também o TripQuote) e foi bloqueada pelo classificador de permissões do Claude Code — precisa ser feita manualmente em Authentication → URL Configuration, adicionando `http://localhost:3000/redefinir-senha` a Redirect URLs, sem alterar o Site URL existente. O código já está pronto (`redirectTo` explícito em `resetPasswordForEmail()`), só falta essa config no painel do Supabase.
  - Revisar o template de e-mail de reset (Authentication → Emails) para confirmar que não menciona "SnowQuote"/TripQuote especificamente, já que agora serve os dois produtos
    - **Pendente:** verificado que o template atual menciona "SnowQuote" explicitamente (assunto "Redefinir sua senha — SnowQuote" e logo/texto no corpo). Como é um template compartilhado entre os dois produtos, ajustar o texto é uma decisão de produto/conteúdo que depende de alinhamento com o time — não alterado nesta sessão, só diagnosticado.
- [x] Middleware/guard de rota: páginas internas exigem sessão válida, redirecionam para `/login` se não autenticado
- [x] Leitura do papel do usuário autenticado a partir de `public.profiles` (sem criar tabela nova — reuso puro)
- [x] Tela/estado de "usuário inativo" (campo `active = false` em `profiles`) — bloqueia acesso com mensagem clara, sem apagar sessão de outros usuários
- [x] Header exibe nome do usuário logado e opção de logout
- [x] Navegação condicional: itens exclusivos de admin (ver Milestone 6) só aparecem para `role = admin`
- [x] Teste manual: logar com um usuário `consultant` existente do TripQuote e confirmar que entra sem precisar criar conta nova

**Commit final:** `feat: autenticação via Supabase Auth reusando profiles do TripQuote`

---

## Milestone 2 — Schema de dados do domínio (schema `reconfirmacao`)

**Branch:** `milestone/02-schema`

**Objetivo:** Todas as tabelas novas do domínio criadas no schema `reconfirmacao`, com RLS desde o primeiro commit — é a base de dados que as telas dos próximos milestones vão consumir (inicialmente com dados de teste inseridos manualmente, antes de qualquer integração externa real).

**Entregas:**
- [x] Migration `reconfirmacao.hotels` (nome, variações de nome, país, idioma, confiabilidade do contato, última confirmação) + `reconfirmacao.hotel_emails` (e-mail(s), histórico de bounce — tabela separada para suportar múltiplos e-mails/fonte por hotel)
- [x] Migration `reconfirmacao.reservations` (localizador, localizador externo, hóspedes/pax em jsonb, datas, tipo de habitação, regime alimentar, fornecedor, `hotel_id` FK)
- [x] Migration `reconfirmacao.email_sends` (reserva/localizador, destinatário, assunto, graph ids, status, tipo de envio inicial/resposta manual, `created_by` FK `profiles`)
- [x] Migration `reconfirmacao.hotel_replies` (resposta recebida, campos extraídos pela IA, custo/tokens, método de interpretação)
- [x] Migration `reconfirmacao.audit_status` — **view** derivada (não tabela), consolidando status básico por reserva a partir de `reservations`/`email_sends`/`hotel_replies`; lógica completa de regras de negócio (CONFIRMADA exige regime alimentar confirmado, REVISAR DIVERGÊNCIA, etc.) fica para o Milestone 9
- [x] Constraint de idempotência: `unique(internet_message_id)` em `email_sends` e `hotel_replies`
- [x] RLS em todas as tabelas (`hotels`, `hotel_emails`, `reservations`, `email_sends`, `hotel_replies`): visão de SELECT compartilhada para todo usuário autenticado ativo (PRD §3), sem filtro por autor; escrita (INSERT/UPDATE) também liberada a qualquer usuário ativo — não há ainda operação restrita a admin neste milestone (entra no Milestone 6)
- [x] Agente `supabase-rls-reviewer` executado — **aprovado com ressalvas**; ressalva bloqueante (ausência de policy de UPDATE em `email_sends` para o fluxo de bounce) corrigida na migration `20261020151500_reconfirmacao_rls_hardening.sql`, que também restringe `EXECUTE` da função auxiliar a `authenticated`. Ressalvas não bloqueantes documentadas abaixo para milestones futuros.
- [x] Seed de dados sintéticos (hotel fictício "Hotel Fictício Praia Azul", reserva fictícia localizador `9QGJZN`) para popular as telas dos próximos milestones sem depender de dado real
- [x] Tipos TypeScript gerados via `supabase gen types` em `src/lib/supabase/types.ts` (schemas `public` + `reconfirmacao`)

**Notas para milestones futuros (não bloqueiam este milestone):**
- `hotel_replies` não tem policy de UPDATE (intencional: resposta do hotel é fato histórico imutável; tréplica gera nova linha).
- Milestone 5 (mesclar hotéis duplicados) vai precisar de policy de DELETE em `hotels`/`hotel_emails`, inexistente hoje.
- Exclusão de usuário em `profiles` é sempre lógica (`active = false`), nunca física — os FKs `created_by`/`ultima_confirmacao_por` sem `on delete` explícito dependem dessa convenção se mantendo.

**Commit final:** `feat: schema reconfirmacao com RLS (hotels, reservations, email_sends, hotel_replies, audit_status)`

---

## Milestone 3 — Interface: upload de RoomingList e preview

**Branch:** `milestone/03-ui-upload`

**Objetivo:** Primeira tela funcional de ponta a ponta na UI — consultor sobe um `.xlsx`, vê o preview parseado e a validação de colunas, ainda **sem enviar e-mail de verdade** (grava reserva no banco, mas o envio real fica para o Milestone 7).

**Entregas:**
- [x] Tela `/reservas/importar` com upload de `.xlsx` (drag & drop + seletor de arquivo), estilo SNOW
- [x] Parsing do xlsx no backend (Route Handler): cabeçalho sempre na linha 5, conforme formato real do RoomingList (ver `reconfirmacao_Hoteis/roomingList.xlsx` de referência)
- [x] Validação de colunas obrigatórias com mensagem de erro clara se faltar alguma
- [x] Consolidação por `Localizador` **+ hotel**: linhas do mesmo localizador E mesmo hotel viram 1 registro de reserva com todos os hóspedes agrupados (PRD §4.1, item 2). **Descoberta ao testar com o xlsx real**: o mesmo `Localizador` pode cobrir um roteiro multi-hotel/multi-cidade (ex. `D4D138`: mesmo casal em 4 hotéis diferentes) — caso não coberto literalmente pelo PRD, que só documenta "mesmo hotel, múltiplos hóspedes/quartos" (ex. `9QGJZN`). Decisão tomada nesta sessão: chave de consolidação é `(localizador, hotel)`, não só `localizador` — cada hotel do roteiro vira reserva e e-mail de reconfirmação separados (bate com a constraint `unique(hotel_id, localizador)` já existente desde o Milestone 2, sem precisar de migration nova).
- [x] Tela de preview: tabela mostrando as reservas que serão importadas, com indicação visual de quais localizadores já existem no banco (dedupe visual simples por `localizador`, já que `hotel_id` fica nulo neste milestone — match real de hotel é Milestone 5)
- [x] Botão "Confirmar importação" grava em `reconfirmacao.reservations` (ainda sem acionar envio de e-mail)
- [x] Teste manual com o `roomingList.xlsx` de referência (dado sintético/anonimizado, nunca o arquivo real de produção — PRD §7), ponta a ponta via Playwright com usuário de teste `consultor@tripquote.dev`: login → upload → preview (58 reservas consolidadas) → confirmar importação (57 gravadas, 1 pulada por dedupe) → limpeza dos dados de teste e da senha temporária ao final

**Gap descoberto e corrigido nesta sessão (fora do escopo original do Milestone 3, mas bloqueava qualquer leitura/escrita em `reconfirmacao` desde o Milestone 2):** o schema `reconfirmacao` nunca tinha sido exposto em Settings → API → Exposed schemas do Supabase (só `public, graphql_public`), e nenhuma migration anterior tinha dado `GRANT USAGE`/`GRANT SELECT,INSERT,UPDATE` para `authenticated`/`service_role`/`anon` nas tabelas novas — RLS por si só não libera acesso sem esses grants de base. Corrigido via Management API (exposed schemas, mudança aditiva) + nova migration `20261020174225_reconfirmacao_schema_grants.sql` (grants). Sem isso, toda query ao schema `reconfirmacao` falhava com `PGRST106`/`42501` mesmo com as policies RLS corretas — só apareceu ao testar de ponta a ponta com sessão real.

**Commit final:** `feat: upload e preview de RoomingList com consolidação por localizador+hotel`

---

## Milestone 4 — Interface: dashboard de auditoria (dados mockados/seed)

**Branch:** `milestone/04-ui-dashboard`

**Objetivo:** Dashboard de auditoria completo visualmente e funcionalmente contra os dados de seed/importados — a tela mais usada do sistema de referência, recriada primeiro na UI antes de qualquer integração de e-mail/IA estar pronta.

**Entregas:**
- [x] Tela `/dashboard` com cards de métricas (total, confirmadas, aguardando, revisar, respondido ao hotel, erro no envio) — mesmos status do sistema de referência (PRD §4.1, item 5)
- [x] Tabela de reservas com paginação/filtro no banco (não client-side — PRD §6), filtros por status/hotel/localizador/data/pagamento/tipo de pendência
- [x] Modal de detalhe da reserva: resumo, dados da hospedagem, histórico cronológico da conversa (hotel x nós)
- [x] Edição manual de campos de auditoria (status, confirmação, regime alimentar, pagamento, tipo de pendência) com a regra de negócio preservada: não permite marcar `CONFIRMADA` sem regime alimentar confirmado
- [x] Toda edição manual grava em `audit_log` com o usuário autenticado (PRD §3 — auditoria por usuário)
- [x] Exportação para Excel das reservas filtradas/selecionadas
- [x] Cliques nos cards de métrica aplicam o filtro de status correspondente (paridade com o app de referência)

**Descoberta de modelagem nesta sessão:** a view `reconfirmacao.audit_status` (Milestone 2) só calcula status a partir de `email_sends`/`hotel_replies` reais, que ainda não existem (Milestones 7/9). Para a edição manual funcionar antes disso — e continuar útil depois, quando o consultor precisar corrigir o cálculo automático —, foram adicionadas colunas de override em `reconfirmacao.reservations` (`status_manual`, `regime_alimentar_confirmado_manual`, `pagamento_manual`, `tipo_pendencia_manual`, `auditoria_atualizada_em/_por`) via migrations `20261020190000` e `20261020191000` (a segunda expõe `data_checkin`/`data_checkout` na view para permitir filtro de data no banco). A view foi ajustada para dar prioridade ao override manual (`coalesce(status_manual, <cálculo automático>)`) sobre o cálculo automático.

**Bugs corrigidos durante o teste manual (Playwright, usuário `consultor@tripquote.dev`):**
- O PATCH de edição manual gravava em `public.audit_log` usando o client de sessão (`anon`/`authenticated`), mas essa tabela não tem policy de INSERT para esses roles (CLAUDE.md: "Todo insert é feito com `SUPABASE_SERVICE_ROLE_KEY` no backend"). O insert falhava silenciosamente (erro do Supabase não checado) e nenhuma auditoria era registrada. Corrigido trocando para `createServiceRoleClient()` nesse insert específico — a atualização da própria reserva continua usando o client de sessão normal (RLS já libera isso para qualquer usuário autenticado ativo).
- `npm run build` falhava em `/dashboard` com "Next.js encountered uncached or runtime data during prerendering" (Cache Components do Next 16): a consulta de métricas (`buscarMetricas`) rodava direto no corpo da página, fora de `<Suspense>`. Corrigido extraindo para um Server Component próprio (`metric-cards.tsx`) envolvido em `<Suspense>`, com fallback de cards "—" enquanto carrega — mesmo padrão já usado para `AuditTable`.
- Label do checkbox "Regime alimentar confirmado" não era clicável (o componente `Label` do shadcn não associa `htmlFor`/`id` automaticamente); trocado por um `<label>` nativo envolvendo o `Checkbox`.

**Commit final:** `feat: dashboard de auditoria com filtros, edição manual e exportação`

---

## Milestone 5 — Interface: banco de contatos de hotéis

**Branch:** `milestone/05-ui-hotels`

**Objetivo:** Tela de gestão do banco de contatos de hotéis (feature nova em relação ao sistema de referência) e a lógica de deduplicação de envio por localizador, ainda com busca de e-mail/país manual (a automação via Tavily entra no Milestone 8).

**Entregas:**
- [x] Tela `/hoteis` listando hotéis cadastrados: nome, e-mail(s), país, idioma, confiabilidade do contato, última confirmação
- [x] CRUD manual de hotel (criar, editar e-mail/país, marcar como confirmado/obsoleto)
- [x] Ação de mesclar hotéis duplicados (mesmo hotel, nomes/grafias diferentes)
- [x] Na tela de preview de importação (Milestone 3), ligar cada reserva ao hotel correspondente na base — exato ou fuzzy match simples (matching mais sofisticado fica para o Milestone 8)
- [x] Reservas cujo localizador já tem envio registrado aparecem marcadas como "já processado em [data]" no preview de importação (deduplicação, PRD §4.2, item 4) — ainda sem bloquear, só sinalizar, até o Milestone 7 implementar o bloqueio real de reenvio

**Mudança de modelagem nesta sessão:** a chave de dedupe do preview/confirmação de importação (`src/app/api/reservations/import/{preview,confirm}/route.ts`) deixou de ser `(localizador, check-in, check-out)` (aproximação provisória do Milestone 3, antes de existir matching de hotel) e passou a ser `(localizador, hotel_id)` — a chave real de consolidação do domínio, que bate com a constraint `unique(hotel_id, localizador)` já existente desde o Milestone 2. Reserva cujo hotel ainda não tem match no banco cai num fallback por `(localizador, nome do hotel)`, já que não há `hotel_id` para comparar.

**Lacuna de RLS corrigida nesta sessão:** a migration `20261020200000_reconfirmacao_hotels_delete_policy.sql` adiciona a policy de DELETE em `hotels`/`hotel_emails` que faltava desde o Milestone 2 (necessária para `mesclarHoteis`). O agente `supabase-rls-reviewer` apontou que a policy sozinha não bastava — faltava também o `GRANT DELETE` correspondente (mesmo padrão de lacuna já visto nas migrations `174225`/`151500` dos Milestones 2/3: RLS só é avaliada depois do GRANT de tabela existir). Corrigido na mesma migration antes do merge. O reviewer também registrou uma assimetria de integridade para avaliar no Milestone 6: DELETE direto em `hotels` fora do fluxo de merge falha com violação de FK se houver reservas vinculadas (seguro, mas erro cru), mas cascateia e apaga e-mails vinculados silenciosamente (sem reatribuição) — nenhum dos dois é "mesclar".

**Bug de UI corrigido durante o teste manual (Playwright, usuário `consultor@tripquote.dev`):** no dialog de mesclagem (`src/app/hoteis/merge-hotel-dialog.tsx`), o `Select` de "hotel principal" usa o `id` (UUID) do hotel como `value` — mas o componente `Select` do projeto (`@base-ui/react/select`) só mostra automaticamente o `value` bruto quando `SelectValue` não recebe `children`, então o UUID aparecia cru na tela em vez do nome do hotel escolhido. Corrigido passando uma função em `SelectValue` (`{(valor) => hoteis.find(...)?.nome}`), conforme a API documentada do Base UI. Os demais `Select` do projeto não tinham esse problema porque usam enums já legíveis como `value` (ex. `confiabilidade_contato`), não UUIDs.

**Teste manual (Playwright, usuário `consultor@tripquote.dev`):** criação de hotel → criação de hotel duplicado → mesclagem (reservas/e-mails reatribuídos, duplicado excluído, confirmado por contagem antes/depois) → upload do `roomingList.xlsx` de referência (58 reservas consolidadas, matching fuzzy confirmado com um hotel cadastrado propositalmente com nome variante — "W Prague Hotel LTDA" casou com "W Prague" do xlsx) → confirmação da importação → reupload do mesmo arquivo confirmando a sinalização "Já processado em [data]" na reserva com hotel resolvido. Dados sintéticos de teste (hotéis e reservas criados durante o teste) removidos ao final; banco voltou ao estado do seed original do Milestone 2.

**Commit final:** `feat: banco de contatos de hotéis e sinalização de reserva já processada`

---

## Milestone 6 — Interface: painel administrativo

**Branch:** `milestone/06-ui-admin`

**Objetivo:** Telas exclusivas de admin — gestão de usuários e visão de custo de IA — fechando a cobertura de UI antes de qualquer integração externa real entrar em cena.

**Entregas:**
- [x] Tela `/admin/usuarios` (somente `role = admin`): listar usuários de `profiles`, convidar novo usuário, desativar/reativar, alterar papel
- [x] Tela `/admin/custos`: visão agregada de custo de IA (tokens/USD) por período — inicialmente vazia/zerada, populada de verdade a partir do Milestone 9
- [x] Guard de rota: página retorna 403/redirect para não-admin
- [x] Toda ação administrativa (desativar usuário, mudar papel) grava em `audit_log`

**Decisões tomadas nesta sessão:**
- Convite de usuário usa `supabase.auth.admin.inviteUserByEmail()` (magic link do próprio Supabase Auth) em vez de criar usuário com senha temporária. Formulário de convite pede nome completo e papel (consultor/admin) além do e-mail — o trigger `handle_new_user` (schema `public`, do TripQuote) só grava `id`/`email` em `profiles` ao criar o usuário em `auth.users`; `convidarUsuario()` completa `full_name`/`role` com um `update` logo em seguida, mesmo padrão já usado no `inviteUserAction` do TripQuote (confirmado lendo o repositório `github.com/m2stech/TripQuote`, branch `main`, `src/features/users/actions/user-actions.ts`).
- Guard de admin em duas camadas: middleware (`src/lib/supabase/middleware.ts`) redireciona `/admin/*` para `/dashboard` quando `profile.role !== "admin"` (cobre as páginas); `requireAdmin()` (`src/features/admin/require-admin.ts`) retorna 403 nos Route Handlers `/api/admin/*` (cobre chamadas diretas de API, inclusive de quem contorna a UI).
- Leitura/escrita de `profiles` nas rotas de admin (`src/features/admin/queries.ts`) usa `createServiceRoleClient()`, não o client de sessão — RLS de `profiles` (schema do TripQuote) não foi desenhada para permitir um usuário alterar o papel/status de outro; mesma necessidade do `audit_log` insert, já resolvida nos Milestones 3/4.
- Admin não pode alterar o próprio registro por `/api/admin/usuarios/[id]` (bloqueado com 400) — evita autodesativação ou auto-rebaixamento de papel acidental sem outro admin para reverter.
- `agregarCustoIAporMes()` (`src/features/admin/cost-queries.ts`) já lê `reconfirmacao.hotel_replies` agrupando por mês (`openai_tokens_input/output`, `openai_custo_usd`), mas a tabela só recebe linhas reais a partir do Milestone 9 — a tela funciona e builda normalmente, só aparece vazia até lá (comportamento esperado, testado).

**Gap de prerendering corrigido nesta sessão (mesma classe de bug do Milestone 4):** `getCurrentUserWithProfile()` usa `cookies()`, que bloqueia o prerendering de uma rota se chamado direto no corpo da `page.tsx` (Cache Components do Next 16). Corrigido extraindo o guard (fetch de user/profile + `redirect()`) para um Server Component assíncrono próprio em cada página (`UsersTableGuarded`/`CostsTableGuarded`), envolto em `<Suspense>` — mesmo padrão já usado para `MetricCards`/`AuditTable`.

**Limitação conhecida — convite sempre redireciona para o domínio do TripQuote (não resolvida nesta sessão, nem resolvível só neste repositório):** testado manualmente pelo usuário, o e-mail de convite enviado por `/admin/usuarios` leva o convidado para `https://snowquote.vercel.app/convite` (tela do TripQuote), nunca para este sistema — mesmo com `inviteUserByEmail()` chamado corretamente e a URL de localhost cadastrada em Redirect URLs. Causa raiz, confirmada lendo o template de e-mail via Management API e o código-fonte do TripQuote (`github.com/m2stech/TripQuote`, branch `main`): o template de convite (Authentication → Emails → Invite user, configuração única por projeto Supabase, compartilhada com o TripQuote) monta o link manualmente como `{{.SiteURL}}/auth/confirm?token_hash={{.TokenHash}}&type=invite&next=/convite` — nunca usa `{{.ConfirmationURL}}` — então qualquer `redirectTo` passado em `inviteUserByEmail()` é ignorado para este template específico. `{{.SiteURL}}` também é config única do projeto (hoje `https://snowquote.vercel.app/`), não por chamada. Ou seja: **nem o deploy deste sistema na Vercel (Milestone 13) resolve isso sozinho** — enquanto o `Site URL`/template não forem ajustados deliberadamente (decisão de produto que afeta os dois sistemas), convites e resets de senha daqui continuarão caindo no TripQuote. Mesma raiz do ponto já registrado no Milestone 1 sobre o template de reset de senha mencionar "SnowQuote". Decisão do usuário: aceitar a limitação por ora; retomar antes do Milestone 13. Ideia de solução estrutural de longo prazo (hub central de login com domínio próprio, controle de acesso por aplicação) registrada em memória de projeto, fora deste repositório — não implementar sem pedido explícito.

**Teste manual (sessão real via API, sem Playwright — navegador não disponível neste ambiente):** login via Supabase Auth API como `admin@tripquote.dev` e `consultor@tripquote.dev` (senha já existente, nenhuma credencial trocada), cookies de sessão montados no formato que `@supabase/ssr` espera (`sb-<project-ref>-auth-token`, JSON do objeto `Session` completo, base64url com prefixo `base64-`). Confirmado: (1) consultor acessando `/admin/usuarios` é redirecionado para `/dashboard`; (2) consultor chamando `GET /api/admin/usuarios` recebe 403; (3) admin lista os 7 usuários cadastrados; (4) `GET /api/admin/custos` retorna `{ok: true, custos: []}` sem erro; (5) admin desativa e reativa `produtos2@bvgroup.com.br`, ambas as chamadas gravam em `audit_log` com `actor_id` correto; (6) admin tentando alterar o próprio usuário recebe 400. Nenhum dado de produção alterado além do toggle ativo/inativo revertido ao estado original ao final do teste.

**Commit final:** `feat: painel administrativo (usuários e custos de IA)`

---

## Milestone 7 — Backend: integração Microsoft Graph (envio real de e-mail)

**Branch:** `milestone/07-backend-graph`

**Objetivo:** Primeira integração externa real — troca o botão "Confirmar importação" (que hoje só grava no banco) por envio de e-mail de verdade via Graph, com todas as salvaguardas de ambiente de teste do PRD §7.

**Entregas:**
- [x] Client Microsoft Graph (`src/lib/graph/`) com client credentials flow (app registration, client ID/secret/tenant ID do `.env`)
- [x] Montagem de e-mail HTML multilíngue (PT/ES/EN por país do hóspede), portado do `enviar_email.py` de referência — 1 e-mail por `Localizador`, consolidando todos os hóspedes
- [x] Envio real via Graph, registrando `graph_message_id`/`conversation_id`/`internet_message_id` em `email_sends`
- [x] Deduplicação real (bloqueante, não só visual): localizador já enviado é ignorado no envio e reportado ao consultor — nunca reenvia silenciosamente (PRD §4.2, item 4)
- [x] Resposta ao hotel pela interface (reply preservando thread via `createReply` → `patch` → `send`, portado de `enviar_email.py`)
- [x] Reenvio de e-mail com erro, com edição de destinatário/assunto antes de reenviar
- [x] Toda chamada de teste usa a conta de teste do `.env` (`MS_GRAPH_AUTHORIZED_EMAIL`), nunca a caixa de produção nem e-mail real de hotel (PRD §7.1)
- [x] Mock da camada Graph em testes automatizados (nenhum teste de unidade/CI chama a API real)

**Decisão de modelagem desta sessão:** como 1 e-mail consolida todos os hóspedes de um localizador+hotel (não mais 1 por linha/hóspede), não há mais "o" hóspede individual para decidir o idioma do e-mail. O idioma passa a ser derivado do país do **hotel** (`reconfirmacao.hotels.pais`), que já é o campo correto para isso no schema (PRD §4.2.1) — não do país do hóspede como no `enviar_email.py` original.

**Descoberta de comportamento real do Graph (confirmada em teste de integração manual):** o `id` de mensagem retornado por `GET /messages/{id}` logo após o envio às vezes não é aceito por `createReply` (404 `ErrorItemNotFound`) — é uma cópia em trânsito, não a mensagem final em Sent Items. `reply.ts` já trazia (portado de `enviar_email.py`) um fallback que busca o id atual via `$filter=internetMessageId eq '...'` quando o id original falha; esse fallback foi validado como a correção real do problema, não um workaround.

**Permissões de aplicação necessárias no app registration:** além de `Mail.Read`/`Mail.Send` (citados no CLAUDE.md), o fluxo de envio/reenvio/resposta depende de `Mail.ReadWrite` (criação/edição de rascunho via `POST /messages`, `PATCH`, `createReply`) — descoberto ao testar contra um app registration que só tinha Read/Send e recebia 403 `ErrorAccessDenied` em qualquer criação de rascunho. As três permissões de aplicação, com admin consent, são pré-requisito antes de repetir os testes de integração contra o app registration de produção (BV Group) no Milestone 13.

**Gap de UI corrigido nesta sessão:** as rotas de reenvio e resposta (`/api/email-sends/[id]/reenviar`, `/api/email-sends/[id]/responder`) foram implementadas primeiro só como API; o PLAN pede explicitamente que isso aconteça "pela interface" e "com edição de destinatário/assunto antes de reenviar". Corrigido no modal de detalhe da reserva (dashboard, Milestone 4): botão "Reenviar" (em envio com status erro) abre formulário editável de destinatário/assunto antes de confirmar; botão "Responder" (em envio com status enviado) abre textarea para resposta manual preservando thread.

**Teste de integração manual (contra tenant de teste próprio, `mauricio@m2stech.tur.br`, nunca produção/hotel real — PRD §7.1):** confirmado `Mail.Read`, `Mail.Send` e `Mail.ReadWrite` (aplicação, admin consent) funcionais; envio inicial com captura de `graph_message_id`/`conversation_id`/`internet_message_id`; resposta preservando thread com o fallback por `internetMessageId` acionado e validado; fluxo completo hotel+reserva sintéticos → `enviarReconfirmacaoInicial` → e-mail real enviado → `email_sends` gravado corretamente → limpeza automática dos dados de teste ao final. Credenciais de produção (BV Group) ainda pendentes — troca de ambiente fica para o checklist do Milestone 13.

**Commit final:** `feat: envio e resposta de e-mail via Microsoft Graph (client credentials)`

---

## Milestone 8 — Backend: automação de busca de e-mail/país de hotel (Tavily)

**Branch:** `milestone/08-backend-tavily`

**Objetivo:** Substituir a entrada manual de e-mail/país de hotel (Milestone 5) pela automação via Tavily — elimina de vez o passo manual de colar o xlsx numa LLM de chat externa.

**Entregas:**
- [x] Client Tavily (`src/lib/tavily/`), lendo `TAVILY_API_KEY` do `.env`
- [x] Busca combinada e-mail + país numa única chamada por hotel novo/desconhecido (PRD §4.2, item 2 — não duas chamadas separadas)
- [x] Resultado entra como "sugestão não confirmada" no banco de contatos — e-mail exige confirmação humana antes do primeiro uso; país pode ser aceito automaticamente com flag "a confirmar"
- [x] Matching fuzzy de nome de hotel (grafia/acentuação/sufixos) com confirmação humana quando a confiança for baixa — evita duplicar hotel ou atribuir reserva ao hotel errado (reusa `encontrarMelhorMatch` do Milestone 5, sem mudança)
- [x] Registro de provedor de busca e nível de confiança por campo (e-mail, país) — reusa os enums `contact_source`/`contact_reliability` já criados no Milestone 2 (`hotels.pais_fonte`, `hotel_emails.fonte`/`confiabilidade`), sem migration nova
- [x] Testes de unidade da lógica de matching com resposta do Tavily mockada (nunca chamando a API real em teste de unidade — PRD §7.3)

**Descoberta ao inspecionar o schema (nenhuma migration nova precisou):** o Milestone 2 já tinha modelado tudo que o Milestone 8 precisava — `contact_source` já incluía o valor `'tavily'`, e `hotels`/`hotel_emails` já tinham `pais_fonte`/`pais_a_confirmar`/`fonte`/`confiabilidade`. O enum categórico (`confirmado`/`sugerido`/`obsoleto`) já cobre o "nível de confiança por campo" pedido pelo PRD — decisão desta sessão: não adicionar um score numérico 0-1 à parte (como existe em `hotel_replies.confianca` para a IA), por não ter consumidor na UI e o enum já ser a granularidade usada em toda a tela `/hoteis`.

**Lacuna de segurança corrigida nesta sessão (fora do escopo original do milestone, mas bloqueante para a regra "confirmação humana antes do primeiro uso"):** `src/app/api/reservations/import/confirm/route.ts` aceitava qualquer e-mail com `confiabilidade !== 'obsoleto'` para envio automático — isso incluía e-mail `'sugerido'` (manual ou Tavily), violando a regra do PRD §4.2 item 2 desde antes deste milestone existir. Corrigido para exigir `confiabilidade === 'confirmado'`.

**Onde a busca Tavily é acionada:** no momento de *confirmar* a importação (não no preview), para cada hotel sem match no banco (`hotelId === null` após matching fuzzy) — 1 chamada por nome de hotel novo distinto no upload, mesmo que várias reservas do mesmo upload referenciem o mesmo hotel novo (`criarHotelComEnriquecimentoTavily`, acionada de `confirm/route.ts`). Decisão: não acionar no preview para não gastar crédito/criar hotel se o consultor cancelar a importação depois de ver o preview.

**Problemas reais descobertos em teste de integração manual (chamadas reais à API Tavily, PRD §7.3 — nunca em teste de unidade) e corrigidos nesta sessão:**
- Query inicial (`"...country/city of X hotel"`) fazia a heurística de país confundir cidade com país (ex.: capturou "Lisbon" em vez de "Portugal" para o Hilton Lisbon real). Corrigido ajustando a query para `"...country (not city) of X hotel"` e reforçando `extrairPais` para priorizar o padrão explícito `"country of/is X"` sobre o genérico `"located in/in X"`.
- Hotel **inexistente/sintético** (usado para não gastar crédito com hotel real em teste) expôs um falso-positivo grave: a Tavily, sem achar nada relevante, retornou sua própria página institucional como resultado de baixo score, e o parser extraiu `support@tavily.com` como "e-mail do hotel" e o próprio nome do hotel buscado como "país". Corrigido com três camadas: (1) `tavily.com` adicionado a `DOMINIOS_IGNORADOS`; (2) resultados brutos (`results`) com `score` do Tavily abaixo de `0.3` passam a ser descartados antes da extração (ruído de baixa relevância); (3) frases da resposta sintetizada (`answer`) que contêm negação ("sources do/does not provide/mention...") são removidas antes de extrair e-mail/país — por frase, não a resposta inteira, para não perder um dado real citado na mesma resposta de um hotel que de fato existe (caso real validado: Hilton Lisbon tem uma frase de negação seguida de e-mail/país reais, que precisam ser preservados).
- Validação adicional na fronteira com a persistência (`src/features/hotels/enrich.ts`): mesmo com as salvaguardas acima no client, o e-mail/país retornados por `buscarContatoHotel` passam por validação de formato (`EMAIL_FORMATO_VALIDO`/`PAIS_FORMATO_VALIDO`) antes do insert — nunca grava na base um valor que não pareça um e-mail/nome de país válido, mesmo que a extração tenha "achado" algo.
- Erro HTTP da Tavily deixou de propagar o corpo bruto da resposta (`client.ts`) — mensagem genérica com o status, para não vazar detalhe de infraestrutura numa resposta de API caso o chamador devolva `error.message` cru.
- `src/lib/tavily/client.ts` e `src/features/hotels/enrich.ts` ganharam `import "server-only"` (pacote `server-only`, instalado nesta sessão) — trava de build contra um import futuro acidental desses módulos (que leem `TAVILY_API_KEY`) a partir de um Client Component. `vitest.config.ts` ganhou um alias (`src/lib/test/server-only-noop.ts`) porque esse pacote só funciona dentro do bundler do Next.js, não em Vitest puro.

**Commit final:** `feat: busca automática de e-mail e país de hotel via Tavily`

**Correções pós-merge (teste manual do usuário com o `roomingList.xlsx` real, branch `fix/08-tavily-dedupe-confirmacao`):**

- **Bug crítico de duplicação (causa raiz identificada e corrigida):** confirmar a mesma importação duas vezes (reproduzido deliberadamente pelo usuário: clicar "Confirmar importação", e assim que o toast de sucesso aparece, clicar de novo na mesma tela sem recarregar) duplicou 47 hotéis e ~117 reservas, e gastou o dobro de créditos Tavily. Causa: a tela de preview não se invalida após confirmar, então um segundo clique reenvia o mesmo payload com `hotelId: null` para hotéis que a primeira chamada já tinha acabado de criar; o servidor confiava cegamente nesse `hotelId` do client tanto para decidir "é hotel novo" quanto para a chave de dedupe de reserva (`localizador::hotelId`), então a segunda chamada criava hotéis duplicados com nome idêntico e reservas duplicadas no mesmo localizador. Corrigido em `src/app/api/reservations/import/confirm/route.ts`: o `hotel_id` de cada reserva agora é sempre resolvido no servidor (match fuzzy contra o estado atual do banco, reusando `encontrarMelhorMatch`) antes de checar dedupe e antes de decidir se precisa criar hotel novo via Tavily — nunca mais confia no `hotelId` do payload quando ele vem vazio. Teste de regressão novo em `src/features/hotels/match.test.ts` cobrindo o caso exato que falhou (nome de hotel idêntico deve sempre dar match de confiança 1.0).
- **Confirmação de e-mail "sugerido" não era possível pela UI:** o dialog de edição de hotel (`/hoteis`) só tinha um Select de "Confiabilidade do contato" no nível do *hotel*, sem nenhuma ação para confirmar um *e-mail* individual — mas é a confiabilidade do e-mail (`hotel_emails.confiabilidade`), não a do hotel, que o fluxo de envio checa. Corrigido: nova ação `confirmar` na rota `PATCH /api/hoteis/[id]/emails/[emailId]` (`confirmarEmailHotel` em `src/features/hotels/queries.ts`, grava em `audit_log` como as demais ações administrativas) e botão "Confirmar" por e-mail no dialog, visível quando a confiabilidade é `sugerido`.
- **Tabela de hotéis exigia scroll horizontal, escondendo a coluna de Ações:** `src/app/hoteis/hotels-table.tsx` removeu a coluna "Idioma" da listagem (ainda editável no dialog) e mesclou o badge de confiabilidade do hotel como subtítulo do nome; coluna "Ações" ficou `sticky` à direita, sempre visível independente do scroll.
- **Lacuna de permissão descoberta ao limpar os dados duplicados:** não havia `GRANT DELETE` nem policy de DELETE em `reconfirmacao.reservations` (mesma classe de lacuna já corrigida para `hotels`/`hotel_emails` no Milestone 5) — nem `service_role` conseguia apagar uma reserva. Corrigido na migration `20261021202430_reconfirmacao_reservations_delete_grant.sql`, restrita a `service_role` (correção operacional de dados) — deliberadamente sem DELETE para `authenticated`, já que não existe funcionalidade de produto para o consultor apagar reserva pela UI.
- Dados de teste duplicados (47 hotéis, 117 reservas) removidos do banco via script com service role, banco restaurado ao estado do seed original do Milestone 2. **Ressalva do `supabase-rls-reviewer`** (não aplicada retroativamente, registrada para a próxima vez que essa permissão for usada): o DELETE rodou sem registrar entrada em `audit_log` — como `reconfirmacao` não tem soft-delete/histórico, a remoção não deixou rastro algum do que foi removido além deste parágrafo do PLAN. Da próxima vez que `service_role` precisar apagar reserva/hotel para correção de dados, registrar manualmente em `public.audit_log` (`entity_type: 'reservation'`, `action` descrevendo o motivo, `metadata` com os ids removidos) antes de rodar o DELETE.

**Commit final (fix):** `fix: corrige dedupe de importação dupla, confirmação de e-mail e layout da tabela de hotéis`

---

## Milestone 9 — Backend: interpretação de respostas via IA (OpenAI)

**Branch:** `milestone/09-backend-openai`

**Objetivo:** Portar o motor de interpretação de respostas de hotel — a peça mais sofisticada do sistema de referência — preservando ao máximo o comportamento já calibrado em produção (`respostas.py`).

**Entregas:**
- [x] Client OpenAI (`src/lib/openai/`) com o mesmo JSON Schema estrito do `respostas.py` (campos: reserva confirmada, regime alimentar confirmado, número de confirmação do hotel, múltiplas confirmações por hóspede, status de pagamento, divergências, pendências, resumo, confiança)
- [x] Prompt portado quase 1:1 da versão de referência, sem reescrita — mudanças de prompt ficam para depois, com suíte de regressão (ver abaixo)
- [x] Fallback regex para respostas em formato estruturado e para extração de número quando a IA não captura (portado de `respostas.py`)
- [x] Filtro de mensagens automáticas (out-of-office, bounce) antes de gastar chamada de IA
- [x] Acúmulo de estado ao longo de tréplicas (confirmação de mensagem anterior não "some" se a tréplica só falar de outro assunto)
- [x] Lógica de status de auditoria (`determinar_status_auditoria` e equivalentes) portada com os mesmos critérios de negócio (CONFIRMADA exige regime alimentar confirmado, etc.)
- [x] Registro de custo de tokens (input/output/USD) por chamada, alimentando a tela de custos do Milestone 6
- [x] Suíte de regressão com corpos de e-mail anonimizados/sintéticos como fixtures (PRD §7.2) — base de comparação antes de qualquer ajuste futuro de prompt
- [x] Testes de unidade da lógica de regras de negócio com saída da IA mockada (sem chamar a API em teste de unidade)
- [x] Agente `ai-prompt-guard` executado para confirmar que nenhuma chave/prompt vaza para o client

**Decisões de modelagem desta sessão:**
- `reserva_confirmada`/`regime_alimentar_confirmado` são enum `SIM`/`NAO`/`INDEFINIDO` no domínio da IA (igual ao `respostas.py`), mas `boolean | null` em `reconfirmacao.hotel_replies` (schema do Milestone 2). Conversão isolada em `src/features/hotel-replies/mapping.ts` (`INDEFINIDO` ↔ `null`) — "não sabemos" nunca é tratado como "não confirmado".
- Chamada à OpenAI via `fetch` direto (Chat Completions API, `response_format: json_schema`), sem instalar o SDK `openai` — mesmo padrão minimalista já usado para Tavily/Graph no projeto, sem dependência nova.
- Lógica portada em módulos pequenos e testáveis isoladamente (`automatic-message`, `regex-fallback`, `postprocess`, `status`, `conversation-state`), em vez de um único arquivo monolítico como o `respostas.py` original — cada regra de negócio (filtro automático, fallback regex, correção de divergência de identificador, mapeamento de confirmação múltipla, status) tem sua própria suíte de teste.
- `interpret.ts` orquestra a ordem automática → regex → IA e todo o pós-processamento, mas **não lê nem escreve no Graph/Supabase diretamente** — recebe a mensagem já lida e devolve a interpretação pronta para persistir (`persist.ts`). A leitura periódica via Graph (`buscar_mensagens` do sistema de referência) e o loop de processamento em lote ficam para o Milestone 10 (jobs assíncronos) — este milestone entrega o motor de interpretação em si, não o polling.
- `correspondencia_reserva` (CONFIRMADA/PROVAVEL/DIVERGENTE/NAO_VERIFICAVEL) não é persistido como coluna própria em `hotel_replies` (schema do Milestone 2 não previu esse campo) — por ora fica só na interpretação em memória de cada resposta individual; o acúmulo ao longo da conversa (`mesclarEstadoAcumulado`) mantém esse campo com valor neutro (`NAO_VERIFICAVEL`) até que uma migration do Milestone 10 adicione a coluna, se necessário para a view de auditoria completa.

**Bug real encontrado nos próprios testes (preservado, não "corrigido" — fidelidade ao sistema de referência):** a regex de `_corrigir_divergencia_de_identificadores` (`respostas.py`) produz pontuação duplicada (`"frase.."`) quando o resumo já termina em ponto antes do trecho substituído — reproduzido também no Python original rodando a mesma regex. Portado 1:1 de propósito (CLAUDE.md: não reescrever lógica já calibrada em produção nesta etapa); documentado no teste correspondente (`postprocess.test.ts`) em vez de silenciosamente alterado.

**Auditoria `ai-prompt-guard`:** confirmou que a única leitura de `OPENAI_API_KEY` e a única chamada à API estão em `src/lib/openai/client.ts` (já com `server-only`), que nenhum componente `"use client"` importa esse código (feature ainda não está exposta em nenhuma rota/UI neste milestone) e que `validarInterpretacao` é sempre o único caminho de retorno antes de qualquer persistência. Encontrou e corrigiu uma lacuna real: faltava `import "server-only"` em `src/features/hotel-replies/interpret.ts` (o orquestrador que dispara a chamada de IA, análogo a `features/hotels/enrich.ts` no Milestone 8) — corrigido.

**Commit final:** `feat: interpretação de respostas de hotel via OpenAI com fallback regex`

---

## Milestone 10 — Backend: jobs assíncronos (leitura periódica + envio em massa)

**Branch:** `milestone/10-backend-jobs`

**Objetivo:** Tirar leitura de respostas e envio em massa da request HTTP síncrona, substituindo o `while` + `sleep` do app de referência por Vercel Cron Jobs — peça que fecha a arquitetura de produção.

**Entregas:**
- [x] Route Handler de leitura de respostas, desenhado como execução curta e idempotente (processa um lote por disparo, não um loop infinito)
- [x] Vercel Cron Job configurado para disparar a leitura periódica no intervalo desejado (configurável)
- [x] Route Handler de envio em massa, também em lotes idempotentes (não bloqueia a request do upload)
- [x] Circuit breaker: job de leitura para após N chamadas de IA por execução, evitando pico de custo por bug/reprocessamento (PRD §12.5)
- [ ] ~~Notificação ao consultor quando: resposta precisa de revisão humana, envio falhou, ou hotel não respondeu depois do SLA configurado~~ — decisão desta sessão: adiado por completo para o Milestone 11, incluindo o registro em `audit_log`. SLA depende de um valor ainda não definido com o time (PRD §10 item 3) e a tela/canal de notificação é escopo explícito do Milestone 11; não construir infraestrutura de notificação pela metade aqui.
- [x] Teste do fluxo completo ponta a ponta em ambiente de teste (conta de e-mail de teste, dados sintéticos) antes de mergear

**Correção pós-merge — limite de Cron Jobs do plano Vercel Hobby (deploy de produção falhou):** o primeiro deploy em produção (`reconfirmacao-hotel-online.vercel.app`) falhou com `Configuration error`: o plano **Hobby** (gratuito, usado até aqui) só permite cron job **no máximo 1x/dia** — `*/15 * * * *` (leitura) e `0 * * * *` (envio em massa), definidos originalmente, violam esse limite e nem chegam a ser agendados (build falha antes do deploy). `vercel.json` ajustado para `0 10 * * *` (envio, 10h UTC = 7h Brasília) e `0 11 * * *` (leitura, 11h UTC = 8h Brasília) — 1x/dia cada, dentro do plano atual. **Trade-off aceito por decisão do usuário:** resposta de hotel só é lida 1x/dia, não a cada 15min; reavaliar se vale upgrade para o plano Pro (permite cron por minuto) quando o volume de uso justificar.

**Correção registrada em 2026-12-10:** esse trade-off foi superado por uma camada de agendamento externa (**n8n**, fora da Vercel) que chama as mesmas rotas por HTTP autenticado, incluindo `ler-respostas` a cada 15 min — o limite do plano Hobby deixou de ser o fator limitante assim que esse agendador externo entrou em operação. O ajuste em `vercel.json` (1x/dia) ficou redundante com o n8n por um tempo e foi removido em 2026-12-10 (`crons` eliminado do arquivo) — o n8n é agora o único agendador oficial — ver `docs/CHANGELOG.md`.

**Complemento pós-merge — disparo manual de leitura de respostas:** como o limite de 1x/dia do plano Hobby deixa o consultor sem opção de checar uma resposta assim que ela chega, foi adicionado `POST /api/audit/verificar-respostas` (`src/app/api/audit/verificar-respostas/route.ts`) — mesmo `processarLoteDeRespostas` do job de Cron, mas autenticado por sessão (qualquer usuário autenticado ativo) em vez de `CRON_SECRET`, com cooldown de 30s em memória da instância para desencorajar cliques repetidos (o circuit breaker da função em si já limita o custo máximo por disparo, automático ou manual). Botão "Verificar respostas agora" no cabeçalho da tabela de reservas do `/dashboard` (`verificar-respostas-button.tsx`), com toast de resultado e `router.refresh()` da tabela ao final.

**Peças novas desta sessão:**
- `src/lib/graph/read-mail.ts` — leitura de mensagens via Graph, portado de `buscar_mensagens`/`mensagem_corresponde`/`mensagem_e_posterior` (respostas.py). Antes inexistente no projeto (Milestone 7 só tinha envio/reply).
- `src/features/hotel-replies/pending.ts` — lista reservas com `audit_status.status = 'AGUARDANDO_RESPOSTA'`, montando os dados de envio/reserva necessários para a busca no Graph e para a IA.
- `src/features/hotel-replies/process-batch.ts` — orquestra leitura → interpretação (Milestone 9) → persistência em lote, com circuit breaker de chamadas de IA e isolamento de erro por reserva (uma reserva com erro não trava as demais do lote).
- `src/features/email-sends/batch-send.ts` — envio em massa para reservas `NAO_ENVIADO` (rede de segurança: hotel sem e-mail confirmado no momento do upload, confirmado depois em `/hoteis`); reaproveita `enviarReconfirmacaoInicial` do Milestone 7 sem duplicar lógica de template/Graph.
- `src/app/api/jobs/ler-respostas/route.ts` e `src/app/api/jobs/enviar-pendentes/route.ts` — Route Handlers disparados pelo `vercel.json` (leitura a cada 15min, envio em massa a cada 1h), autenticados por `CRON_SECRET` via `src/lib/jobs/cron-auth.ts` (header `Authorization: Bearer`, padrão oficial da Vercel).

**Descoberta e decisão de modelagem desta sessão — `public.audit_log.actor_id` é `NOT NULL`:** ao contrário do suposto inicialmente, a coluna (schema do TripQuote, compartilhada, não alterável por este sistema) não aceita `null`. Como os jobs de Cron rodam sem usuário logado, foi criado um usuário "sistema" fixo em `auth.users`/`public.profiles` (`sistema-jobs@reconfirmacao.internal`, sem senha comunicada a ninguém, criado via `supabase.auth.admin.createUser()`) só para servir de `actor_id`/`created_by` em ações automáticas — nunca faz login interativo. Seu id vive em `CRON_SYSTEM_USER_ID` (`.env`/`.env.example`). Isso manteve `enviarReconfirmacaoInicial`/`executarEnvioEregistrar` (Milestone 7) com a assinatura original (`userId: string`, sem abrir para `null`), evitando introduzir dois caminhos de `action` em `audit_log` (automático vs. manual) só para contornar a constraint.

**Revisão de segurança do usuário de sistema (agente dedicado):** confirmado nas policies RLS de `reconfirmacao` (`is_active_authenticated_user()`) que nenhuma depende de `profiles.role`, só de `active = true` — `role: 'admin'` (valor inicial usado na criação) não tinha nenhuma utilidade para os jobs e só expunha acesso real a `/admin/usuarios` num cenário teórico de vazamento de senha. Corrigido: script `criar-usuario-sistema.manual.ts` passou a usar `role: 'consultant'`, e o profile já criado no banco (schema compartilhado `public`) foi atualizado via `corrigir-role-usuario-sistema.manual.ts`, com confirmação explícita do usuário antes de tocar dado do schema compartilhado com o TripQuote. Achado não bloqueante registrado como backlog: o usuário de sistema aparece em `/admin/usuarios` sem nenhuma marcação visual que o distinga de um consultor real.

**Gap de middleware corrigido nesta sessão:** `/api/jobs/*` foi adicionado a `PUBLIC_PATHS` em `src/lib/supabase/middleware.ts` — sem isso, o guard de sessão redirecionava o disparo do Cron (sem cookie nenhum) para `/login` antes do Route Handler rodar; a autenticação própria dessas rotas é só o `CRON_SECRET`, nunca sessão.

**Dado real encontrado e removido durante o teste manual:** ao inspecionar o banco antes de testar o job de envio em massa, foi encontrada uma segunda reserva com o mesmo localizador `9QGJZN` da reserva seed, mas com dados reais de um teste de upload anterior do usuário (hóspedes nomeados, fornecedor Expedia, arquivo `roomingList.xlsx`) — sem nenhum `email_send` registrado (nenhum efeito colateral real chegou a acontecer). Confirmado com o usuário que era um teste seu; removida (reserva + hotel/e-mail criados só para ela, sem outro vínculo) e a remoção registrada em `audit_log` (ressalva pendente desde o Milestone 8, agora aplicada).

**Teste de integração manual ponta a ponta (contas de teste próprias, `mauricio@m2stech.tur.br`, nunca produção/hotel real — PRD §7.1):** envio real do e-mail de reconfirmação inicial vinculado à reserva seed (`enviarReconfirmacaoInicial`, com `CRON_SYSTEM_USER_ID`) → resposta real manual do usuário simulando o hotel em formato estruturado ("Reserva confirmada: SIM / Numero de confirmacao: HCN-TESTE-001 / Pagamento: Pago") → disparo de `GET /api/jobs/ler-respostas` com `CRON_SECRET` → mensagem encontrada via `buscarMensagensDaConversa`, interpretada via fallback regex (sem gastar IA), persistida em `hotel_replies` com os campos corretos, status de auditoria recalculado para `REVISAR` (correto: regex nunca confirma regime alimentar, exigindo revisão humana mesmo com reserva/pagamento OK — mesma regra do Milestone 9) → segundo disparo do job confirmou idempotência (`reservasVerificadas: 0`, reserva já saiu da fila de pendentes). Um erro isolado numa segunda mensagem da mesma conversa, no primeiro disparo, foi contido pelo isolamento de erro por reserva (não travou o lote) — causa raiz não reproduzida (estado já tinha avançado no segundo disparo); log de erro corrigido para nunca mais serializar como `"[object Object]"` (`descreverErro()` em `process-batch.ts`).

**Commit final:** `feat: jobs assíncronos via Vercel Cron (leitura periódica e envio em massa)`

---

## Milestone 11 — Notificações e SLA

**Branch:** `milestone/11-notificacoes`

**Objetivo:** Fechar a funcionalidade de notificação começada no Milestone 10 com a configuração de SLA e os canais in-app/e-mail.

**Decisões fechadas com o usuário nesta sessão (substituem o item em aberto do PRD §10 item 3):**
- SLA = cobrança automática ao hotel a cada 24h, até 3 tentativas. Esgotadas as 3 sem resposta, o sistema para de cobrar e só notifica — **sem escalonamento a um broker/fornecedor** (o app de referência não tem esse mecanismo; "broker" ali é só o nome do fornecedor citado no corpo do e-mail ao hotel, nunca um destinatário — confirmado lendo `enviar_email.py`/`respostas.py`/`app.py`). Escalonamento a broker fica para uma etapa futura, pendente de decidir a origem do e-mail do broker (campo manual novo vs. tabela de contatos dedicada).
- Sem SLA configurável por admin — valor fixo no código (24h / 3 tentativas), menor esforço que uma tela de configuração; pode evoluir depois se o time pedir.
- Destinatário de notificação por e-mail: o usuário responsável pelo envio original (`email_sends.created_by` → `profiles.email`) + um e-mail de equipe fixo (`NOTIFICACAO_EQUIPE_EMAIL` no `.env`, hoje apontando para conta de teste — troca para `produtos1@bvgroup.com.br` entra no checklist do Milestone 13, mesmo padrão de `MS_GRAPH_AUTHORIZED_EMAIL`, para nunca mandar e-mail de teste a uma caixa de produção — PRD §7.1).

**Entregas:**
- [x] Migration `20261022120000_reconfirmacao_notificacoes_cobranca.sql`: colunas `cobranca_tentativas`/`cobranca_ultima_em` em `reservations`; tabela nova `reconfirmacao.notificacoes` (tipo `revisao_humana`/`erro_envio`/`sla_esgotado`) com RLS (SELECT compartilhado, UPDATE restrito à coluna `lida_em` para marcar como lida, INSERT/DELETE só `service_role`); view `audit_status` atualizada para expor os contadores de cobrança
- [x] `src/features/hotel-replies/collection-pending.ts` + `collection.ts`: lógica de cobrança automática (reenvio via `responderHotel`, preservando thread — mesmo mecanismo do Milestone 7), isolamento de erro por reserva, notificação `sla_esgotado` ao esgotar as 3 tentativas
- [x] `src/app/api/jobs/cobrar-hoteis/route.ts` + `vercel.json`: novo Cron Job 1x/dia (`0 12 * * *`, mesmo limite do plano Hobby já documentado no Milestone 10) — intervalo real entre cobranças fica em ~24-48h dependendo de quando a reserva cruza o limiar, não exatamente 24h, por conta desse limite
- [x] `src/features/notifications/`: `queries.ts` (CRUD mínimo de notificação) + `notify.ts` (orquestra registro in-app + e-mail via Graph, melhor esforço — falha de e-mail nunca trava o job/fluxo que notificou)
- [x] Gatilhos plugados nos pontos existentes: `process-batch.ts` notifica `revisao_humana` quando `statusInterpretacao === "REVISAR"`; `send.ts` (`executarEnvioEregistrar`, usado por envio inicial/reenvio/batch) notifica `erro_envio` em qualquer falha de envio
- [x] Notificação in-app: `src/components/notifications-menu.tsx` (sino com contador no header, polling 60s) + `/api/notificacoes` (GET lista/conta) + `/api/notificacoes/[id]` (PATCH marca como lida)
- [x] Testes de unidade de `collection.ts` (cobrança enviada/incrementada, SLA esgotado sem reenviar, erro de envio notificado sem lançar, isolamento de erro por reserva) e ajuste dos testes existentes de `process-batch.ts` para mockar `notificar`

**Lacuna de GRANT corrigida nesta sessão (mesma classe de bug já vista nos Milestones 2/3/5/8):** a policy `email_sends_update` existe desde o hardening do Milestone 2/3 (pensada para marcação de bounce), mas o `GRANT UPDATE` correspondente nunca tinha sido concedido — nem a `authenticated` nem a `service_role` (a migration de grants do Milestone 3 só deu `select, insert` a `email_sends`). Só apareceu ao testar de ponta a ponta: o job de cobrança não conseguia gravar o reenvio em `email_sends`. Corrigido em `20261022123000_reconfirmacao_email_sends_update_grant.sql`.

**Bug de design corrigido nesta sessão (esgotamento de SLA nunca era alcançado):** a primeira versão de `listarReservasParaCobranca` filtrava `cobranca_tentativas < MAX_TENTATIVAS_COBRANCA` na query — o que excluía da lista exatamente a reserva que `collection.ts` precisava notificar como `sla_esgotado` (a lógica de esgotamento era código morto, só descoberto rodando o teste de integração manual). Corrigido: a query passou a incluir `cobranca_tentativas <= MAX` (não `<`), e `cobrarUmaReserva` grava um sentinela (`MAX + 1`) depois de notificar o esgotamento, para não notificar de novo a cada disparo diário do cron.

**Incidente durante o teste de integração manual (sem efeito colateral real confirmado, mas registrado por precaução — PRD §7):** ao rodar o script de teste trocando temporariamente as credenciais Microsoft Graph do `.env` para a conta de teste própria, um dos disparos capturou o `.env` com `destinatario: produtos1@bvgroup.com.br` (caixa de PRODUÇÃO) em vez da conta de teste — causa: o usuário estava editando o `.env` no IDE no mesmo intervalo, e o processo leu o arquivo nesse instante intermediário (`npx tsx --env-file=.env` lê o arquivo uma única vez, no início do processo). O app registration apontado nesse momento (`efe0aa91-...`, credenciais "BV Group") não tem admin consent liberado (403 `ErrorAccessDenied`, documentado desde o Milestone 7/10) — não há confirmação de que o e-mail chegou a ser enviado de fato, e o usuário não tinha acesso imediato à caixa `produtos1@bvgroup.com.br` para confirmar. Teste refeito com sucesso logo depois usando a credencial de teste já ativa no `.env` (`mauricio.ti@bvgroup.com.br`, remetente e destinatário), sem tocar no arquivo durante a execução. **Risco residual não fechado:** verificar manualmente a pasta "Itens Enviados" de `produtos1@bvgroup.com.br` por um e-mail com assunto contendo "Hotel Sintético Teste Milestone 11" datado de 2026-10-21 ~18h49 UTC; se existir, apagar.

**Commit final:** `feat: cobrança automática ao hotel e notificações de revisão/erro/SLA`

---

## Milestone 12 — Migração de dados históricos (opcional/paralelo)

**Branch:** `milestone/12-migracao-dados`

**Objetivo:** Trazer o histórico relevante das planilhas do sistema de referência (`enviados.xlsx`, `respostas.xlsx`, `auditoria_reservas.xlsx`) para o Postgres, se o time decidir que vale a pena preservar esse histórico.

**Entregas:**
- [ ] Script de migração único (xlsx → `reconfirmacao.*`), rodado localmente, nunca em produção sem revisão
- [ ] Validação contra uma amostra pequena antes de rodar o histórico completo
- [ ] Dados sensíveis (e-mails reais de hotel, hóspedes) tratados conforme regras de segurança já estabelecidas — nunca usados depois em ambiente de teste

**Commit final:** `chore: migração de histórico xlsx para Postgres`

---

## Milestone 13 — Hardening, testes finais e deploy

**Branch:** `milestone/13-deploy`

**Objetivo:** Fechar lacunas de produção antes do go-live: segurança, observabilidade, checklist de troca de ambiente de teste para produção.

**Entregas:**
- [x] Checklist de troca de ambiente executado: `MS_GRAPH_AUTHORIZED_EMAIL` e `NOTIFICACAO_EQUIPE_EMAIL` trocados da conta de teste para `produtos1@bvgroup.com.br` (`.env` local + env vars de produção na Vercel) — confirmado com o usuário que o app registration de produção (BV Group) já tem admin consent liberado para `Mail.Read`/`Mail.Send`/`Mail.ReadWrite` (PRD §10, item 1)
- [ ] **Pendente de ação manual do usuário** — domínio de produção (Vercel) adicionado em Supabase → Authentication → URL Configuration → Redirect URLs, sem remover o `localhost` ainda em uso por quem desenvolve; `redirectTo` do fluxo de reset de senha (Milestone 1) atualizado para a URL de produção. Decisão desta sessão: mudança de infraestrutura compartilhada com o TripQuote, não executada sem pedido explícito — mesma natureza do item já registrado como pendente no Milestone 1.
- [x] Revisão final de RLS em todas as tabelas de `reconfirmacao` (agente `supabase-rls-reviewer`) — **aprovado, sem achados bloqueantes**, cobrindo as 11 migrations acumuladas desde o Milestone 2
- [x] Revisão de segurança: nenhum segredo hardcoded, nenhum vazamento de chave para o client, rotas `/api/jobs/*` e `/api/admin/*` protegidas, `.env` nunca commitado — ver achados abaixo
- [ ] **Pendente de ação manual do usuário** — budget alert configurado na OpenAI e no Tavily (PRD §12.5): configuração nos painéis desses provedores, fora do alcance deste repositório/agente.
- [x] Variáveis de ambiente de produção configuradas na Vercel (`vercel link` ao projeto já existente `reconfirmacao-hotel-online`), a partir do `.env`
- [x] Deploy de produção na Vercel — `git push origin main` (Git integration já configurada no projeto) disparou deploy automático a cada commit deste milestone; confirmado `Ready` em produção após cada push
- [x] Teste de fumaça em produção/local: dois bugs reais de Next 16 Cache Components encontrados e corrigidos durante o teste do usuário (ver abaixo) — `/dashboard`, `/admin/custos` e o menu de notificações confirmados funcionais pelo usuário após as correções, sem nenhum envio real disparado
- [x] Observabilidade mínima: logs de erro de job assíncrono visíveis no dashboard da Vercel (padrão da plataforma, nenhuma configuração adicional necessária para Route Handlers)

**Achados da revisão de RLS consolidada (não bloqueantes, registrados como débito técnico pós-go-live):**
- DELETE em `hotels`/`hotel_emails` fora do fluxo de merge cascateia `hotel_emails` silenciosamente (`on delete cascade`), sem soft-delete nem restrição a `service_role` — risco real de perda de e-mail de contato se um consultor apagar hotel fora da função de merge. Sugestão do reviewer: revogar DELETE de `authenticated` em `hotels`/`hotel_emails` (mesmo padrão já usado em `reservations_delete_service_role`) ou adicionar trigger que bloqueie exclusão com `hotel_emails` vinculados fora de merge.
- DELETE de correção de dado via `service_role` (scripts manuais) não registra `audit_log` — sem soft-delete/histórico, a remoção não deixa rastro. Sugestão: inserir manualmente uma linha em `public.audit_log` (`entity_type: 'reservation'`/`'hotel'`) antes/depois de qualquer DELETE de correção futuro.
- `hotel_replies` não tem coluna de "versão do prompt" — se os prompts de IA mudarem ao longo do tempo, não há como correlacionar custo/qualidade por versão retroativamente. Achado informativo, sem ação nesta sessão.

**Achados da revisão de segurança (aplicados nesta sessão):**
- `GOOGLE_PLACES_API_KEY` existia em `.env`, `.env.example` e nas env vars da Vercel sem nenhuma referência no código (`src/`) — resíduo morto de uma abordagem de matching anterior ao Tavily (Milestone 8). Removido dos três lugares.
- Rotas de API faziam só `as Tipo` (cast TypeScript em tempo de compilação) no body da request, sem validação de shape em runtime — risco de payload malformado do client chegar a `criarHotelComEnriquecimentoTavily`/`enviarReconfirmacaoInicial` sem forma esperada. Corrigido em `POST /api/reservations/import/confirm` (a rota mais sensível — dispara criação de hotel e envio de e-mail a partir do payload) com `zod` (`safeParse`, 400 com `issues` detalhadas em caso de payload inválido); `zod` promovido de dependência transitiva (via `zod-validation-error`) para dependência direta do projeto. `POST /api/reservations/import/preview` não precisou de schema — recebe `FormData`/`File`, não JSON estruturado.
- Confirmado: nenhuma credencial hardcoded em `src/`, nenhum segredo sensível alcançável a partir de código `"use client"`, as 3 rotas `/api/jobs/*` exigem `CRON_SECRET` via `Authorization: Bearer`, `.gitignore` cobre `.env` e não há histórico de commit vazando o arquivo, as 3 rotas `/api/admin/*` usam `requireAdmin()`, nenhum `dangerouslySetInnerHTML` no projeto (resposta de hotel renderizada como texto React normal, sem risco de XSS).
- A skill `senior-secops` deste projeto não tem conteúdo real aplicável (é um template genérico de scaffold, sem scripts/checklists específicos) — a revisão foi feita diretamente via grep/leitura de código em vez de invocar a skill.

**Bugs reais encontrados pelo usuário no teste de fumaça (fora do escopo original da revisão de hardening, corrigidos nesta sessão):**
- `/`, `/dashboard` e `/admin/custos` exibiam "This page couldn't load" tanto em produção quanto local: `getCurrentUserWithProfile()` (`src/lib/supabase/profile.ts`) e `MetricCards` (`src/app/dashboard/metric-cards.tsx`) liam `cookies()`/sessão sem `await connection()` antes — o Next 16 Cache Components tentava prerenderizar essas leituras estaticamente e expunha o `Date.now()` interno do SDK Supabase (checagem de expiração de token) como "unstable value". Mesma classe de bug já corrigida nos Milestones 4/6 (extração para Server Component em `<Suspense>`), mas dessa vez o `<Suspense>` sozinho não bastou — faltava o boundary dinâmico explícito. Corrigido com `await connection()` no início das duas funções.
- Menu de notificações (sino no header) quebrava com `Uncaught Error: Base UI: MenuGroupContext is missing` ao clicar: `DropdownMenuLabel` (`Menu.GroupLabel` do Base UI) estava sendo usado direto dentro de `DropdownMenuContent` em `notifications-menu.tsx`, sem o `DropdownMenuGroup` (`Menu.Group`) que o Base UI exige como ancestral. Corrigido envolvendo o label e os itens de notificação em `DropdownMenuGroup`.
- Ambos os fixes passaram por typecheck, os 123 testes automatizados e build de produção local (`next build` + `next start` numa porta isolada) antes do commit/push; confirmação final em ambiente real (local e produção) feita pelo usuário.

**Nota sobre o deploy já existente:** o projeto já estava publicado desde o Milestone 10 em `reconfirmacao-hotel-online.vercel.app` (deploy feito só para validar o limite de Cron Jobs do plano Hobby). Nesta sessão o diretório local foi linkado a esse mesmo projeto Vercel (`vercel link`) — nenhum projeto novo foi criado.

**Commit final:** `chore: checklist de produção e deploy inicial`

---

## Milestone 14 — Correções operacionais e integridade do fluxo de reconfirmação (pós-produção)

**Branch:** `feat/m14-operational-fixes` · **Origem:** PRD M14 (08/12/2026), diagnóstico da equipe de Produtos da BV Group · **Status: CONCLUÍDO (2026-12-09).** Migrations aplicadas em produção; homologação contra o banco real concluída (18/18); merge em `main` (`1a78dd6`) e deploy de produção confirmados.

**Objetivo:** corrigir problemas operacionais imediatos (cobranças indevidas após envio ao broker, uso de contato obsoleto) e preparar `hotel_replies` para a exportação completa do histórico (M16).

**Escopo e entregáveis:**
- [x] **RF01 — Suspensão de cobranças após envio ao broker.** `src/features/brokers/cobranca-suspensa.ts` (regra derivada de `broker_sends.status = 'enviado'`, retroativa, sem migration); `collection-pending.ts` exclui suspensas já na query, com seleção paginada/ordenada (sem starvation); `collection.ts` verifica antes do ramo de SLA e, por último, imediatamente antes do Graph. `pending.ts` passa a usar só envios bem-sucedidos ao broker como conversa candidata. Linha informativa no detalhe da reserva.
- [x] **RF02 — Contatos obsoletos.** `src/features/hotels/contact-eligibility.ts`; chokepoint em `send.ts` (recusa antes do Graph, sem gravar `email_sends`); 409 em `reenviar`, `responder`, `enviar-com-email-manual`, `corrigir-email-e-reenviar`; import e envio em massa via `escolherEmailElegivel` (regras confirmado/sugerido preservadas); `/api/audit/[id]` ignora obsoletos; cobrança com destinatário obsoleto é pulada (sem trocar destinatário, sem incrementar) e notificada uma vez (`erro_envio`). Migration `20261209120100` recria `audit_status` (definição viva) para que hotel só com obsoletos fique `EMAIL_NAO_ENCONTRADO`.
- [x] **RF03 — Metadados de respostas.** Migration `20261209120000` (aditiva, nullable): `remetente_email`, `remetente_nome`, `assunto`, `origem` (enum `reply_origin`), `broker_send_id`. Captura em `read-mail.ts` (nome de exibição + critério de correspondência), `pending.ts` (origem de cada conversa + contatos para desempate), `origin.ts` (regra determinística), `process-batch.ts`/`persist.ts`. Sem backfill (dado inexistente no banco), sem IA adicional.
- [x] Testes de regressão (Vitest, mocks/dados sintéticos): 196 testes, incluindo `collection.test.ts`, `collection-pending.test.ts`, `contact-eligibility.test.ts`, `send.test.ts`, `origin.test.ts`, `pending.test.ts`, `persist.test.ts` e casos novos em `batch-send`, `read-mail` e `process-batch`. Typecheck, lint e build de produção OK.
- [x] Migrations `20261209120000` e `20261209120100` aplicadas em produção via Management API, cada uma em transação explícita (autorizado pelo responsável em 2026-12-09; não existe banco local de teste). Antes/depois: `reloptions` da view = NULL (sem `security_invoker` a perder), grants preservados, distribuição de status da view **idêntica**, 96 respostas históricas intactas com metadados NULL. Tipos regenerados do banco: bloco `hotel_replies` e enum `reply_origin` idênticos à versão editada (as demais diferenças são de estilo do CLI ou do schema `public` do TripQuote, mantidas fora do diff).
- [x] Homologação contra o banco real com `src/lib/jobs/__integration__/homologacao-m14.manual.ts`:
  - dados 100% sintéticos (domínio `.invalid`) e jobs restritos às reservas sintéticas (`somenteReservationIds`, nunca exposto por rota HTTP);
  - Microsoft Graph **simulado** por interceptação de `fetch` (35 chamadas, nenhuma real), com credenciais Graph/OpenAI/Tavily sobrescritas no processo e qualquer host fora do Supabase bloqueado;
  - **18/18 verificações OK**: view `EMAIL_NAO_ENCONTRADO`; recusa no chokepoint; cobrança com e sem broker, com broker com erro e com broker + 3 cobranças (sem `sla_esgotado`); destinatário obsoleto notificado uma vez em duas execuções; leitura continuando após a suspensão; origem hotel/broker/indeterminada com remetente/nome/assunto; dedup; CHECK de coerência; cascata dupla (CASCADE + SET NULL) na limpeza;
  - limpeza conferida (zero resíduo), registrada em `audit_log` (`homologacao_m14_inicio`/`_limpeza`); o broker sintético foi removido via Management API, porque o service_role não tem DELETE em `brokers`.
- [x] Merge em `main` (`1a78dd6`, autorizado pelo responsável) e deploy de produção na Vercel (`dpl_86NZZ5sPigPdrzMTF1A2Lv9Ji32H`, criado às 14:51 UTC de 2026-12-09, fora da janela dos crons). Status **Ready** confirmado pela CLI da Vercel e pelo commit status `success` no GitHub.

**Critérios de aceite** (PRD M14 §3.7, §4.5, §5.6) cobertos por testes automatizados:
- sem envio ao broker → cobrança normal; envio bem-sucedido → sem cobrança nem `sla_esgotado`; falha no envio ao broker → cobrança normal; reservas históricas encaminhadas ao broker contempladas; respostas de hotel e broker continuam processadas; histórico intacto;
- obsoleto nunca selecionado automaticamente nem por e-mail digitado; classificação verificada no envio; sem contato elegível, nada é enviado; nenhum contato excluído; confirmado/sugerido inalterados;
- metadados gravados em novas respostas; hotel/broker diferenciados com evidência; ambíguas como `indeterminada`; históricos acessíveis (NULL); dedup inalterada; nenhuma chamada nova à OpenAI.

**Impacto medido em produção (consultas somente leitura, 2026-12-09):** 9 reservas com envio bem-sucedido ao broker; 2 ainda `AGUARDANDO_RESPOSTA` (1 ainda seria cobrada pelo job atual). A recriação da view muda o status de 0 reservas hoje. Nenhuma reserva aguardando com destinatário obsoleto (21 e-mails obsoletos cadastrados). 96 respostas históricas ficarão com metadados NULL.

**Implantação:** as duas migrations já estão em produção e são compatíveis com o código hoje em produção (colunas nullable sem uso pelo código antigo; view com o mesmo contrato de colunas). Merge e deploy concluídos em 2026-12-09, fora da janela dos crons (10:00–12:00 UTC). Os primeiros crons sob o código novo são os de 2026-12-10. **Rollback:** Instant Rollback da Vercel/revert; view via `supabase/rollback/20261209120100_audit_status_pre_m14.sql`; colunas/enum novos são aditivos e podem permanecer (remoção só com aprovação explícita).

## Milestone 15 — Identificação de reservas, deduplicação e múltiplas acomodações

**Branch:** `feat/m15-reservation-identity` · **Origem:** PRD M15 (09/12/2026) · **Status: CONCLUÍDO e em produção (2026-12-09).**

**Objetivo:** identificar a reserva por Agência + Hotel + Localizador + Check-in + Check-out + Fornecedor, deduplicar por assinatura determinística garantida no banco e preservar todas as acomodações (1:N, com quantidade de quartos) no e-mail, na interpretação por IA e na correlação de respostas, sem alterar o comportamento do M14. Regras de produto: PRD §4.5. Detalhe técnico, testes e procedimento de implantação/rollback: entrada de 2026-12-09 no `docs/CHANGELOG.md`.

**Entregáveis:**
- [x] Migrations `20261209130000` (identidade, `reservation_rooms`, `respostas_ambiguas`, funções, RPC, grants, triggers, backfill), `20261209130100` (`hotel_replies.confirmacoes_acomodacoes`) e `20261209130200` (view `audit_status`), com rollbacks em `supabase/rollback/`.
- [x] Import por linha → agrupamento → classificação no banco; confirm reprocessando o arquivo; e-mail só para reserva criada; flag `IMPORTACAO_SUSPENSA`.
- [x] E-mail por acomodação (corpo simples inalterado), cobrança com período, IA com acomodações e acúmulo de confirmações parciais, leitura de `REVISAR` parcial.
- [x] Correlação global de respostas com registro e notificação única de ambíguas.
- [x] Interface (preview, dashboard, detalhe, exportação, PDF mínimo).
- [x] Testes: 317 (35 arquivos), typecheck, lint, build; SQL validado em PGlite (102/102); revisões `supabase-rls-reviewer`, `ai-prompt-guard` e `code-reviewer`, com os achados corrigidos ou registrados como débito.
- [x] Migrations `20261209130000`, `130100` e `130200` aplicadas em produção via Management API numa única transação explícita (autorizado pelo responsável em 2026-12-09, 19:51 UTC, fora da janela dos crons). Definição viva da view conferida idêntica ao rollback salvo antes de aplicar. Antes/depois: 84 reservas, 177 envios, 96 respostas, 13 envios ao broker inalterados; hash e distribuição de status da view **idênticos**; 84 acomodações legadas (1 por reserva, quantidade NULL); constraint antiga removida e índice de identidade criado; `reloptions` NULL e grants da view preservados; INSERT de `authenticated` revogado em `reservations`, `reservation_rooms` e `hotel_replies`; `importar_reserva` executável só por `authenticated`; RLS ativo nas tabelas novas.
- [x] `IMPORTACAO_SUSPENSA=true` definida na Vercel (Production) antes das migrations. O código do M14 ignora a flag, mas a importação antiga falha fechada no INSERT revogado.
- [x] Homologação com `homologacao-m15.manual.ts`: 25/25 (2026-12-09, autorizada; usuário de teste indicado pelo responsável). Corrigido o circuit breaker que bloqueava o registro de ambíguas com o limite de IA esgotado. Limpeza conferida (contagens e hash de status idênticos).
- [x] Merge em `main` (`ef01d99`, autorizado) e deploy de produção `dpl_BBEN1RQV2hkhhnNhzazve72r2bhT` (20:03 UTC, fora da janela dos crons), Ready e commit status `success`. Smoke test com a flag ativa, com o usuário de teste: preview e confirm → 503 com a mensagem de suspensão; `/dashboard`, `/reservas/importar`, `/hoteis`, detalhe (acomodação legada) e exportação → 200; view com as colunas novas.
- [x] `IMPORTACAO_SUSPENSA` removida e redeploy (`dpl_724ZfBRU5wcfvA9UKSeTCBYHJg4F` e redeploy seguinte, 20:11 UTC). Preview de RoomingList sintética em produção, sem confirmar: 1 reserva nova com 2 acomodações e 3 quartos, assinatura do banco; nada gravado (84 reservas, hash de status inalterado).

## Milestone 15.1 — Correção estrutural da captura de respostas

**Branch:** `feat/m15-1-captura-respostas` · **Origem:** PRD M15.1 v1.0 com complemento §21 (09/12/2026) · **Status: CONCLUÍDO E IMPLANTADO EM PRODUÇÃO (2026-12-10)**. Escopo final reduzido por decisão do usuário: recuperação histórica deixou de ser requisito de fechamento do M15.1 e passou a ser atividade de manutenção independente, posterior, sob autorização separada. Auditoria independente (Codex) em múltiplas rodadas sobre a branch; todos os achados críticos e altos (C1, C2, A1–A6) corrigidos com teste de regressão permanente; resíduos de A3/A4 ficam registrados como pendências específicas da recuperação histórica (orçamento de 30 chamadas de IA preservado, scripts de escrita da recuperação continuam bloqueados até autorização). As 3 revisões (`code-reviewer`, `supabase-rls-reviewer`, `ai-prompt-guard`) rodaram sobre a branch; os achados bloqueantes e importantes foram corrigidos (orçamento de IA compartilhado entre etapas e contado por tentativa; erro da OpenAI nunca repassa corpo bruto/trecho de chave; `email_sends` com tipo `cobranca` fica imutável para `authenticated`; `reservation_id` de `email_sends` imutável; ator da auditoria de backfill resolvido antes do UPDATE, com abort se faltar admin ativo). Relatório final de implantação: ver CHANGELOG, entrada "M15.1: implantação em produção". **O M16 está liberado para planejamento e implementação.**

**Implantação (2026-12-10):** 9 migrations aplicadas em produção via Management API (`20261210120000`–`20261210120800`); comparação `audit_status` antes/depois sobre os dados reais (90 reservas, zero mudança de status, 5 diferenças esperadas do §10.3); merge em `main` (`ddbac3c`) e deploy de produção, com a flag `LEITURA_BLOQUEADA` cobrindo a janela entre o deploy e a inicialização do cursor; `leitura_caixa` inicializado (cursor = deploy − 48h, corte = instante do deploy); homologação real pós-deploy via `/api/jobs/ler-respostas` (90 mensagens encontradas, cursor avançou, zero ambíguas, zero erros, lease liberado corretamente); agendadores reativados. **Correção registrada em 2026-12-10 (pós-implantação):** o agendamento real de produção é o agendador externo **n8n** (três workflows: `enviar-pendentes` `0 10 * * *`, `ler-respostas` `*/15 * * * *`, `cobrar-hoteis` `0 12 * * *`, chamadas HTTP autenticadas com timeout de 55s) — a leitura de respostas RODA a cada 15 min em produção, não 1x/dia. O trade-off descrito no Milestone 10 abaixo (limite do plano Hobby da Vercel) ficou resolvido por essa camada externa. **Adequação de infraestrutura (2026-12-10, autorizada em separado):** `vercel.json` teve `crons` removido integralmente — o n8n é o único agendador oficial do projeto; ver `docs/CHANGELOG.md`.

**Objetivo:** corrigir as cinco causas da perda de respostas (C1 conversa nova do broker citando só o localizador externo; C2 aviso automático virando REVISAR; C3 status manual tirando a reserva da leitura; C4 leitura só do último envio de cada canal; C5 teto de paginação descartando as mensagens mais novas) com leitura centralizada da caixa, separando monitoramento de status, e só depois recuperar o histórico. Regras de produto: PRD §4.6.

**Decisões registradas (aprovação de 2026-12-09):**
- D1–D12 do PRD M15.1 (aviso automático sem efeito; janela check-out + 7 dias / último envio + 45 dias; localizador externo forte no assunto e fraco no corpo, mínimo 8 configurável; status manual com interpretação e notificação `nova_comunicacao`; envio vigente + envio correlacionado; 3 tentativas → fila de falhas; cursor inicial deploy − 48 h; recuperação desde 21/10 com lista aprovada e até 30 chamadas de IA; domínios com seed validado e manutenção pelo admin; sem notificação para aviso).
- Complemento §21: tipo de envio `cobranca` (cobrança não invalida resposta anterior); domínio desconhecido → `respostas_ambiguas` com `dominio_nao_reconhecido`; sugestão de domínio sem inclusão automática; sobreposição de 60 min + reconciliação; legado como ponto fixo; devolução separada de aviso; notificação transacional com fila; comparação por reserva antes/depois; correção da segurança da view `audit_status`; corte de implantação para não recuperar histórico sem aprovação.
- **D-a:** opção **"Aguardar nova resposta"** na resposta manual (hotel e broker, quando aplicável), marcada por padrão.
- **D-b:** domínios autorizados em `brokers.dominios_resposta`; sugestões em tabela auxiliar.
- **D-c:** rollback com bloqueio do mecanismo antigo de leitura (flag), nunca retomando a leitura por reserva.
- **D-d:** reconciliação de 72 h a cada 6 h e de 7 dias diariamente.

**Pontos de atenção da autorização:** comprovar que usuário inativo não lê a `audit_status`; preservar hífens ao separar localizadores externos; validar a classificação das 13 respostas automáticas legadas antes de reclassificar; conflitos com pontos fixos do legado aparecem no relatório de recuperação; reconciliação com os mesmos controles da leitura incremental; documentar a limitação de atraso > 7 dias do Graph e o procedimento de reconciliação manual; preservar M14 e M15.

**Entregáveis:**
- [x] Documentação de planejamento (PRD §4.6, este milestone, CHANGELOG).
- [x] Banco de teste local (PGlite) reproduzindo o schema `reconfirmacao` a partir das migrations.
- [x] Migrations: enums; metadados de correspondência e cronologia em `hotel_replies`; integridade referencial; `email_sends.solicita_resposta`; outbox em `notificacoes`; `respostas_ambiguas.motivo`; domínios e sugestões de broker; `leitura_caixa`, `leitura_falhas`, `leitura_execucoes`; RPCs; backfill de `cobranca` e dos avisos legados validados; policy de `cobranca`; view `audit_status` com `security_invoker`.
- [x] Lógica pura: classificação de mensagens, localizador externo, janela de monitoramento, envio vigente, âncora de status, reencadeamento cronológico.
- [x] Leitura centralizada (cursor, lease com token, reconciliação, corte de implantação, métricas), fila de falhas, outbox de notificações.
- [x] Interface: rótulos de mensagem automática/falha de entrega, indicador de nova comunicação, notificação `nova_comunicacao`, "Aguardar nova resposta", domínios e sugestões no cadastro de brokers, fila de falhas (admin).
- [x] Scripts: replay somente leitura e recuperação (dry-run/execução por lista aprovada).
- [x] Testes, typecheck, lint, build; revisões `code-reviewer`, `supabase-rls-reviewer`, `ai-prompt-guard` (achados bloqueantes/importantes corrigidos — ver CHANGELOG).
- [x] Replay somente leitura sobre o histórico real do Graph desde 21/10.
- [x] Relatório consolidado e procedimento de implantação/rollback — **aguardando autorização de deploy** (merge, migrations em produção e recuperação histórica efetiva continuam fora do escopo autorizado).

## Milestone 16 — Exportação completa do histórico em PDF

**Branch:** `feat/m16-historico-pdf` · **Origem:** PRD M16 v1.0 (10/12/2026), pedido de Evelyn Travassos (04/12/2026) · **Status: CONCLUÍDO (2026-12-10).** Homologação visual dos 3 PDFs sintéticos aprovada pelo usuário; suíte completa (485 testes), typecheck, lint e build limpos; merge em `main` e push autorizados.

**Objetivo:** substituir a exportação de PDF por resposta individual (um botão por envio, só na mais recente, sem identidade visual) por um único botão no nível da reserva, com todo o histórico de comunicações (hotel, Snow, broker) em uma única linha do tempo cronológica. Regras de produto: PRD §4.7.

**Decisões registradas (aprovação de 2026-12-10):**
- Cabeçalho do PDF só com texto "SNOW OPERADORA" — sem logo (não havia asset de logo dedicado no projeto, só uma assinatura de e-mail).
- Remoção de citação (RF08.3) só por **dedupe exato**: corta um trecho final só quando é cópia idêntica de uma mensagem já exibida antes no mesmo PDF; qualquer caso incerto preserva o texto completo.
- Observações adicionais do usuário na aprovação do plano: conversão de HTML preserva todo o conteúdo relevante; nenhuma duplicação de resposta de broker pelos diferentes vínculos (`email_send_id`/`broker_send_id`); suporte Unicode amplo; falha de carregamento das comunicações nunca gera PDF com histórico aparentemente vazio — todas endereçadas (ver Entregáveis).

**Entregáveis:**
- [x] `src/features/audit/comunicacoes-historico.ts` — normaliza `email_sends`+`hotel_replies`+`broker_sends` (já consolidados por `/api/audit/[id]`, sem recálculo) numa única linha do tempo cronológica; nunca lê `respostas_ambiguas`; dedupe defensivo por `hotel_replies.id` (o encaminhamento ao broker e a resposta correspondente nunca se duplicam porque `hotel_replies` só se aninha sob `email_send_id`, o envio ao hotel vigente no recebimento — M15.1 — mesmo quando a origem é broker).
- [x] `src/features/audit/html-para-texto-completo.ts` — HTML → texto que preserva tudo (parágrafos, listas, tabelas, conteúdo dentro de `<blockquote>`, entidades HTML nomeadas e numéricas) — nunca corta, ao contrário do conversor usado na interpretação (`hotel-replies/text.ts`).
- [x] `src/features/audit/citacao.ts` — dedupe de citação exata (RF08.3/8.4), aplicado só aos corpos de saída (`email_sends`/`broker_sends.corpo_html`); `hotel_replies.corpo_texto` é exibido como already-persisted, sem nova remoção.
- [x] `src/features/audit/acomodacoes.ts` — tipos e formatação de acomodações/confirmações extraídos de `ReservationDetailDialog` para reuso sem duplicar regra.
- [x] `src/features/audit/export-historico-pdf.ts` + `pdf-utils.ts` — renderizador jsPDF: identidade SNOW (navy/azul/laranja), fonte DejaVu Sans Unicode embutida (`public/fonts/DejaVuSans*.ttf`, licença Bitstream Vera incluída), fallback silencioso para a fonte padrão se o fetch da fonte falhar, cabeçalho/rodapé e "Página X de Y" em todas as páginas, tags textuais por tipo de evento (`[ENVIADO AO HOTEL]`, `[RECEBIDO DO HOTEL]`, `[COBRANÇA]`, `[ENCAMINHADO AO BROKER]`, `[RECEBIDO DO BROKER]`, `[AVISO AUTOMÁTICO]`, `[FALHA DE ENTREGA]`) legíveis em preto e branco, nota de transparência fixa (RF08).
- [x] `src/app/api/audit/[id]/route.ts` — passa a retornar `statusAtual` (da view `audit_status`, sem recálculo), `usuarioResponsavel` (de `public.profiles`) e `comunicacoesIncompletas` (`true` quando a consulta de `email_sends`/`broker_sends` falha) — sem isso, uma falha de leitura virava `[]` e o PDF ficava indistinguível de "nenhuma comunicação"; o diálogo recusa a exportação (com aviso) quando a flag está ligada.
- [x] `src/app/dashboard/reservation-detail-dialog.tsx` — botão único "Baixar PDF" no cabeçalho do diálogo; removidos os botões por resposta individual e a importação do módulo antigo.
- [x] `src/features/hotel-replies/export-pdf.ts` removido (substituído integralmente).
- [x] `scripts/gerar-pdfs-homologacao-m16.ts` — gera os 3 PDFs sintéticos do PRD §14.1 (reserva simples confirmada; múltiplas acomodações com confirmação parcial; histórico extenso hotel+Snow+broker, incluindo falha de entrega, aviso automático, reenvio, cobrança com dedupe de citação e encaminhamento ao broker) via `vite-node`, sem depender do navegador.
- [x] Testes automatizados: `comunicacoes-historico.test.ts`, `html-para-texto-completo.test.ts`, `citacao.test.ts`, `pdf-utils.test.ts` — lógica pura testada isoladamente, no mesmo padrão dos milestones anteriores (o renderizador jsPDF em si, client-side/DOM-bound, segue sem teste automatizado, no mesmo padrão do módulo que substituiu — validado só por homologação visual).
- [x] Suíte completa (485 testes, incluindo toda a regressão de M14/M15/M15.1), typecheck, lint, build.
- [x] Homologação visual dos 3 PDFs sintéticos — aprovada pelo usuário.

## Milestone 17 — Busca de contatos (Tavily) e critérios de contato confirmado/sugerido (planejado)

## Milestone 18 — Homologação final (planejado)

---

## Notas gerais de execução

- Cada milestone deve ser testado antes do commit final — critério de aceite "este teste não envia e-mail real nem chama API paga sem necessidade" (PRD §7.4) vale para todos os milestones com integração externa.
- Milestones 3–6 (interface) usam dados de seed/sintéticos ou entrada manual — é esperado que funcionalidades como busca de hotel ou interpretação de resposta estejam "mockadas"/manuais até os Milestones 7–9 substituírem por integração real. Isso é intencional (pedido explícito: interface primeiro, backend depois).
- Não pular a ordem dos milestones 7 → 8 → 9 sem necessidade: envio de e-mail (7) é pré-requisito prático para testar a leitura de resposta (9), e a automação de contato (8) reduz o volume de hotéis sem e-mail antes de testar envio em massa.
