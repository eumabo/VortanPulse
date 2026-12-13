-- Vortan Pulse — verificação de segurança (SOMENTE LEITURA). Rode no SQL Editor e confira cada resultado.
-- Nada aqui altera dados. Os resultados esperados estão nos comentários.

-- 1) RLS ativo nas tabelas do Pulse. Esperado: rls_enabled = true em TODAS.
select c.relname as tabela, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('workspaces', 'workspace_members', 'workspace_data')
order by 1;

-- 2) Políticas existentes. Revise manualmente:
--    * nenhuma política deve usar "using (true)" / "with check (true)" para anon ou authenticated;
--    * workspace_members NÃO deve permitir INSERT/UPDATE/DELETE por usuários autenticados com
--      workspace_id arbitrário (senão alguém poderia se adicionar à empresa de outro);
--    * workspace_data deve filtrar por membership: workspace_id in (select workspace_id from workspace_members where user_id = auth.uid()).
select schemaname, tablename, policyname, cmd, roles, qual as using_expr, with_check
from pg_policies
where (schemaname = 'public' and tablename in ('workspaces', 'workspace_members', 'workspace_data'))
   or (schemaname = 'storage' and tablename = 'objects')
order by tablename, cmd, policyname;

-- 3) Privilégios da role anon (visitante sem login). Esperado: nenhuma linha para as tabelas do Pulse.
select table_name, privilege_type
from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public' and table_name in ('workspaces', 'workspace_members', 'workspace_data');

-- 4) Bucket de logotipos. Esperado: public = false, limite 2097152, mime png/jpeg.
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'company-assets';

-- 5) Funções SECURITY DEFINER no schema public (revise: devem fixar search_path e não aceitar workspace_id arbitrário).
select p.proname, p.prosecdef as security_definer, p.proconfig as config
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef;

-- 6) TESTE DE ISOLAMENTO (manual, com 2 contas de empresas diferentes, A e B):
--    logado como A, no app: abra o console do navegador e rode
--      await supabase.from('workspace_data').select('workspace_id')      -> deve voltar SÓ a linha de A
--    (se o objeto não estiver exposto, use a REST API com o token de A e consulte o workspace_id de B: deve retornar []).

-- 7) Vortan Intelligence. Esperado: 7 linhas, todas com rls_enabled = true.
select relname, relrowsecurity as rls_enabled from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'intelligence\_%' order by 1;
-- 8) Esperado: nenhuma linha (usuários não escrevem direto; anon não acessa nada).
select grantee, table_name, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and table_name like 'intelligence\_%' and (grantee = 'anon' or (grantee = 'authenticated' and privilege_type <> 'SELECT'));
-- 9) Esperado: anon = false em todas; authenticated = true só nas 9 funções do usuário.
select proname, has_function_privilege('anon', oid, 'execute') as anon, has_function_privilege('authenticated', oid, 'execute') as authenticated
from pg_proc where pronamespace = 'public'::regnamespace and proname like 'vi\_%' order by 1;

-- 10) Controle financeiro. Esperado: 10 linhas (billing_* x9 e platform_admins) com rls_enabled = true.
select relname, relrowsecurity as rls_enabled from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and (relname like 'billing\_%' or relname = 'platform_admins') order by 1;
-- 11) Esperado: nenhuma linha.
select grantee, table_name, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and (table_name like 'billing\_%' or table_name = 'platform_admins') and grantee in ('anon','authenticated');
-- 12) O item 9 passa a ter também vi_usage_summary, vi_is_platform_admin e as vi_admin_* (que recusam quem não é da Vortan).

-- 13) Qualquer função SECURITY DEFINER do schema public SEM search_path fixo. Esperado: nenhuma linha.
--     (Revise também as funções do Pulse base, como a do cadastro automático de empresa.)
select p.oid::regprocedure as funcao from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
-- 14) Funções vi_* que usuários logados podem executar além da lista permitida. Esperado: nenhuma linha.
select p.oid::regprocedure as funcao from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname like 'vi\_%' and has_function_privilege('authenticated', p.oid, 'execute')
  and p.proname <> all (array['vi_save_settings','vi_set_contact','vi_create_message','vi_edit_message','vi_approve_message','vi_reject_message','vi_confirm_manual_send','vi_record_reply','vi_set_outcome','vi_usage_summary','vi_is_platform_admin','vi_admin_overview','vi_admin_history','vi_admin_save_plan','vi_admin_save_rate','vi_admin_set_account','vi_admin_grant','vi_admin_refund','vi_admin_finance','vi_admin_record_payment','vi_ai_history','vi_create_topup_order','vi_admin_set_cycle']);
-- 15) Funções SECURITY DEFINER do Pulse (qualquer nome) executáveis por visitantes (anon). Esperado: nenhuma linha.
select p.oid::regprocedure as funcao from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute');
-- 16) Tabelas do schema public com RLS DESLIGADA. Esperado: nenhuma linha (ou apenas tabelas que você sabe que são públicas).
select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity order by 1;
-- 17) Políticas das tabelas intelligence_*: todas devem filtrar por membership (workspace_members). Esperado: 6 linhas, todas "member_read" com a expressão de membership.
select tablename, policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename like 'intelligence\_%' order by 1;
-- 18) Isolamento completo: rode supabase/tests/billing_test.sql (usuário comum x empresa alheia, anon, administrador) e,
--     em homologação, supabase/tests/billing_concurrency.sh. Faça também o item 6 com 2 contas reais.

