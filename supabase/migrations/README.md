# Migrações do Vortan Pulse — pré-requisitos e ordem

**As migrações base do Pulse NÃO estão neste ZIP.** Elas já foram aplicadas ao projeto Supabase conectado
(nomes registrados: `pulse_workspaces_auth_and_data`, `pulse_workspace_query_indexes`, `pulse_auth_trigger_hardening`)
e criam `workspaces`, `workspace_members`, `workspace_data`, as políticas de RLS delas e o gatilho de cadastro de empresa.
Nada aqui as recria. Se você precisa delas em outro projeto, **exporte as originais** em vez de escrevê-las de novo:

```bash
supabase link --project-ref SEU_PROJECT_REF
supabase migration list     # mostra as versões aplicadas no remoto (inclui as 3 acima)
supabase db pull            # gera os arquivos das migrações já aplicadas; copie para esta pasta, em ordem
```

Sem as originais em `supabase/migrations/`, `supabase db push` reclama de versões remotas ausentes localmente
(use `supabase migration repair` somente depois de conferir; não apague nem renomeie versões do remoto).

## O que cada migração deste ZIP exige que já exista

| Ordem | Arquivo | Pré-requisitos |
|---|---|---|
| 1 | `20261212000000_pulse_company_assets_storage.sql` | `public.workspace_members(workspace_id, user_id)`; schema `storage` (`buckets`, `objects`, `foldername()`) |
| 2 | `20261212100000_vortan_intelligence.sql` | `public.workspaces(id uuid)`, `public.workspace_members(workspace_id, user_id)`, `public.workspace_data(workspace_id, data jsonb)`, `auth.uid()`, roles `anon`/`authenticated`/`service_role` |
| 3 | `20261213000000_vortan_billing.sql` | `public.workspaces(id)`, `auth.users(id)` e tudo da migração 2 |
| 4 | `20261214000000_vortan_automation_limits_and_revenue.sql` | tudo das migrações 2 e 3 |
| 5 | `20261215000000_vortan_ai_credits.sql` | tudo das migrações 2, 3 e 4 |

Todas usam `create table`/`create function` sem `if not exists`: aplique cada uma **uma única vez**, em homologação primeiro.
Elas não alteram nem apagam tabelas base. Ao aplicar a 4ª, os planos recebem limite inicial de automações 1 / 3 / 4
(exemplo, ajustável no Admin Vortan) e preço **não configurado**; confira a consulta de pré-verificação no topo do arquivo.

## O que não pôde ser verificado aqui
As políticas de RLS e o gatilho das tabelas base (`workspaces`, `workspace_members`, `workspace_data`) não estão no ZIP.
Rode `supabase/verify_security.sql` (itens 1 a 6 e 13 a 17) no seu projeto e faça o teste de isolamento com duas contas reais.


## Migração adicional de hardening já aplicada

`20261213210625_harden_private_membership_helper.sql` remove a execução do helper `private.is_workspace_member(uuid)` para `PUBLIC`/`anon`, mantendo `authenticated` e `service_role`. Foi aplicada ao projeto conectado e verificada: `anon=false`, `authenticated=true`, `service_role=true`.
