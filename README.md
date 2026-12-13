# Vortan Pulse — aplicação

Aplicação frontend em Vite/JavaScript com autenticação e persistência multiempresa no Supabase.

## Executar

```bash
cp .env.example .env.local
# Preencha as variáveis do Supabase em .env.local
npm install
npm run dev
```

## O que está implementado

- **Autenticação** (inalterada): cadastro e login por e-mail e senha via Supabase Auth; um workspace por conta; RLS.
- **Clientes e contatos**: cadastro com e-mail, CPF/CNPJ (validado) e endereço; contatos adicionais por cliente; bloqueio de duplicados (telefone, e-mail ou documento); seleção da agenda do celular (Contact Picker, quando suportada); exclusão protegida quando há vínculos.
- **Financeiro**: receitas e despesas, contas a pagar e a receber com vencimento, status "Vencido" automático, baixa (receber/pagar/desfazer), cobrança por WhatsApp, recibo em PDF, lançamento de receita a partir de um orçamento.
- **Tarefas e projetos**: prioridade, prazo, atraso, vínculo com cliente/projeto, progresso por projeto.
- **Agenda**: calendário mensal com compromissos (aviso de choque de horário) e, no mesmo lugar, prazos de tarefas, contas e retornos.
- **Orçamentos**: itens com preço sugerido a partir de orçamentos anteriores, contato do cliente preenchido (editável), PDF real com logotipo e dados da empresa, condições padrão, envio por WhatsApp com modelo.
- **Relatórios**: por período (mês, mês anterior, 3 meses, ano, personalizado) — financeiro, categorias, orçamentos, clientes, tarefas; exportação em CSV e PDF.
- **Configurações**: dados da empresa, logotipo/imagem de perfil (Supabase Storage), modelos de mensagem editáveis e personalizados, troca de e-mail e de senha da conta, tema claro/escuro.
- Recuperação e Acompanhamentos continuam como antes (agora com seleção de modelo e exclusão de acompanhamentos).

## Testes

```bash
npm test      # lógica, PDFs e o app completo contra um Supabase simulado
npm run build
```

Os testes não falam com o seu projeto Supabase real. Antes de ir para produção, faça também o roteiro manual de `supabase/verify_security.sql` (item 6: isolamento entre duas contas).

## Configuração do Supabase

Crie `.env.local` com:

```env
VITE_SUPABASE_URL=https://SEU_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

Use somente a chave **publishable** no frontend. Nunca coloque `service_role`, secret key ou senha do banco em variáveis `VITE_` ou no navegador. A chave publishable é pública por definição; a proteção dos dados depende das políticas RLS aplicadas no banco.

**Logotipo (Storage):** aplique também `supabase/migrations/20261212000000_pulse_company_assets_storage.sql` (cria o bucket privado `company-assets` e políticas por pasta `<workspace_id>/`). Sem isso o envio do logotipo mostra uma mensagem de configuração pendente.

**Verificação de RLS:** rode `supabase/verify_security.sql` no SQL Editor e revise os resultados (o script só lê).

> **Migrações base fora deste ZIP:** veja `supabase/migrations/README.md` (ordem, pré-requisitos e como exportar as originais com `supabase db pull`).

As migrações `pulse_workspaces_auth_and_data`, `pulse_workspace_query_indexes` e `pulse_auth_trigger_hardening` foram aplicadas ao projeto Supabase conectado. Elas criam workspaces, membros e dados JSONB, ativam RLS e criam automaticamente um workspace ao cadastrar uma conta. O primeiro usuário de cada empresa é o proprietário. Convites e gerenciamento de equipe ainda não estão implementados.

## Limites importantes

- O envio de mensagens pelo WhatsApp continua manual; não há integração oficial nem envio automático.
- A seleção de contatos depende do suporte do navegador.
- Antes de produção, configure SMTP e URLs de redirecionamento do Supabase Auth, política de privacidade, backups e testes completos de fluxo.
- Os dados de demonstração antigos não são importados automaticamente para evitar misturar informações entre empresas.
- Os dados da empresa continuam em um único documento JSON por workspace (`workspace_data`). Há detecção de alteração concorrente (outro dispositivo/aba), mas não há mesclagem automática; empresas com grande volume de dados devem migrar para tabelas relacionais no futuro.
- Troca de e-mail/senha dependem das configurações de e-mail e URLs de redirecionamento do Supabase Auth.
- Não há convite de equipe nem perfis de permissão por usuário.

## Vortan Intelligence

Menu **Intelligence** (e cartão na Visão geral). Identifica orçamentos sem resposta, acompanhamentos vencidos e clientes inativos; prepara mensagens para aprovação; guarda consentimento, bloqueios, respostas, resultados e auditoria. Sem APIs externas o envio é manual: aprovar → abrir WhatsApp → confirmar envio.

### Ativar o banco (obrigatório)
1. Faça backup e teste primeiro em um projeto de homologação.
2. Aplique `supabase/migrations/20261212100000_vortan_intelligence.sql`. Ela pressupõe `workspaces(id uuid)` e `workspace_members(workspace_id, user_id)`.
3. Rode `supabase/verify_security.sql` (itens 7 a 9) e repita o teste de isolamento com duas contas nas tabelas `intelligence_*`.

### Ativar a IA (OpenAI)
1. Aplique também `supabase/migrations/20261215000000_vortan_ai_credits.sql` (leia o cabeçalho antes).
2. `supabase secrets set OPENAI_API_KEY=... AI_USD_BRL=6.00 AI_USD_BRL_UPDATED_AT=2026-12-13T12:00:00Z PAYMENT_WEBHOOK_SECRET=...` (atualize o timestamp sempre que revisar a cotação; com mais de 7 dias, IA é desativada)
3. `supabase functions deploy intelligence-assistant` e `supabase functions deploy payments-webhook --no-verify-jwt`.
4. Remova os segredos antigos `AI_PROVIDER`, `AI_API_KEY` e `AI_MODEL`.

Modelo, tarifas e conversão ficam em `supabase/functions/_shared/pricing.js`. O botão "Sugerir texto com IA" aparece ao editar uma mensagem.

### Ativar o WhatsApp Business
1. Na Meta: conta Business, número na Cloud API, token permanente, App Secret e modelos aprovados.
2. `supabase secrets set` com `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` e `WORKER_SECRET` (ver `supabase/functions/.env.example`).
3. `supabase functions deploy whatsapp-webhook --no-verify-jwt` e `supabase functions deploy intelligence-worker --no-verify-jwt`.
4. Cadastre a URL do webhook na Meta (campo `messages`) com o mesmo verify token.
5. Como administrador, no SQL Editor, vincule o número à empresa:
   `insert into public.intelligence_channels (workspace_id, phone_number_id, enabled) values ('<uuid>', '<phone_number_id>', true);`
6. Agende o processador (extensões `pg_cron` e `pg_net`). Antes, guarde o mesmo valor de `WORKER_SECRET` no Vault: `select vault.create_secret('<WORKER_SECRET>', 'vi_worker_secret');`
```sql
select cron.schedule('vortan-intelligence', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://SEU_PROJECT_REF.supabase.co/functions/v1/intelligence-worker',
    headers := jsonb_build_object('x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'vi_worker_secret')),
    body := '{}'::jsonb)
$$);
```
7. No app, em Intelligence → Automação, informe os modelos aprovados e escolha as regras. A automação vem desligada.

### Regras fixas
Reclamações sempre exigem aprovação. Reativação e promoção exigem consentimento, e todo envio automático também. O automático usa apenas modelos aprovados, nunca texto livre de IA. Falhas de resultado incerto não são reenviadas sozinhas.

### Limites
- O token do WhatsApp é único para a instalação; cada empresa tem seu `phone_number_id`, vinculado pelo administrador.
- A lista de bloqueio vale para a Intelligence e para os atalhos da Recuperação/Visão geral. Os botões de WhatsApp em cliente, orçamento e financeiro continuam manuais e não a consultam.
- Não há papéis de usuário: qualquer membro da empresa pode aprovar.

## Créditos e painel Vortan
1. Aplique `supabase/migrations/20261213000000_vortan_billing.sql` (em homologação primeiro) e publique novamente `intelligence-assistant` e `intelligence-worker`.
2. Cadastre o administrador, somente pelo SQL Editor:
   `insert into public.platform_admins (user_id) select id from auth.users where email = 'SEU_EMAIL';`
3. Entre de novo no app: aparece **Admin Vortan**. Novas empresas e empresas existentes sem plano recebem automaticamente o Básico; altere para Profissional ou Empresarial quando houver contratação. Revise as franquias e os custos no painel.
4. Aplique também `supabase/migrations/20261214000000_vortan_automation_limits_and_revenue.sql` (limite de automações, preço por plano, recebimentos).
5. A migração de créditos atribui o plano Básico a novas empresas e a empresas existentes sem plano; preserva planos válidos e limites personalizados.
6. Rode `supabase/tests/ai_credits_test.sql` (aviso `AI CREDITS OK`), `supabase/tests/billing_test.sql` (desfaz tudo ao final; sucesso = aviso `BILLING OK`) e `supabase/verify_security.sql` itens 10 a 18. A concorrência real (sessões em paralelo) está em `supabase/tests/billing_concurrency.sh`, só para homologação.

IA: 1.000 créditos = R$ 1,00 comercial, com custo máximo interno de R$ 0,30 por 1.000 créditos (Profissional 10.000, Empresarial 25.000, recarga 20.000 por R$ 20; Básico não usa IA). O cálculo usa tarifas conservadoras e a cotação USD/BRL com validade máxima de 7 dias. WhatsApp: 1 crédito = 1 envio pela API. Dia e mês seguem o horário de Brasília. Extras não expiram, são usados depois da franquia mensal e respeitam o limite diário. Os custos são estimativas pelo valor cadastrado, não a fatura do provedor.

### Limite de automações por plano
Uma automação é **ativa** quando a automação da empresa está ligada e a situação está em "Automático" (no máximo 4: reclamação é sempre com aprovação). O limite fica em cada plano (Admin Vortan → Planos → "Automações ativas"; valores iniciais 1/3/4 são exemplos; empresa sem plano = 0). O banco valida ao salvar, ao enfileirar e no momento real do envio, então reduzir o limite depois também bloqueia o que já estava configurado. Omitir uma situação ao salvar mantém a regra atual.

### Receita e margem (Admin Vortan)
- **Estimado**: preço mensal do plano *atual* (Planos → "Preço mensal"; vazio = não configurado e nada é calculado) menos o custo cadastrado do consumo confirmado no mês. Meses passados usam o preço e o custo de hoje, não o de então.
- **Recebido**: somente pagamentos lançados manualmente em "Registrar recebimento" (por competência; ajustes negativos exigem observação; cada formulário lança uma vez). Nenhum gateway ou API de cobrança é consultado. "Recebido − custo" nunca usa o preço do plano.


### Recarga de créditos
Não há gateway de pagamento no projeto. O botão registra um pedido pendente; nada é creditado sem o webhook `payments-webhook`: POST com cabeçalho `x-signature: sha256=<HMAC-SHA256 do corpo>` e corpo `{"type":"payment.confirmed","order_id":"…","payment_id":"…","provider":"…","amount":"20.00","currency":"BRL"}`. O gateway escolhido precisa de um adaptador que valide a assinatura dele e gere essa chamada, além do link de pagamento. Estornos e chargebacks são tratados manualmente. Recarga automática não foi implementada.
