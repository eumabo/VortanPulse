-- Créditos de IA. HOMOLOGAÇÃO, após as 4 migrações. Tudo é desfeito (rollback). Sucesso = aviso "AI CREDITS OK".
-- Precisa de ao menos 1 empresa com 1 membro; o isolamento entre empresas usa uma segunda, se existir.
begin;
create function pg_temp.eq(l text, got anyelement, want anyelement) returns void language plpgsql as $$
begin if got is distinct from want then raise exception 'FALHA [%]: esperado %, obtido %', l, want, got; end if; end $$;
create function pg_temp.err(stmt text, pat text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then if sqlerrm like pat then return; end if; raise exception 'FALHA: % -> %', stmt, sqlerrm; end;
  raise exception 'FALHA: deveria recusar: %', stmt;
end $$;

do $$
declare w uuid; u uuid; o uuid; r uuid; ord jsonb; req uuid := gen_random_uuid(); oid uuid;
  function_sig text;  -- assinaturas verificadas no final
begin
  select m.workspace_id, m.user_id into w, u from public.workspace_members m order by 1, 2 limit 1;
  if w is null then raise exception 'FALHA: sem empresa com membro.'; end if;
  perform pg_temp.eq('todas empresas com plano', (select count(*) from public.workspaces x left join public.billing_accounts a on a.workspace_id = x.id where a.plan_id is null)::int, 0);
  perform pg_temp.eq('gatilho plano padrão', exists (select 1 from pg_trigger where tgname = 'vi_workspace_default_billing_plan' and not tgisinternal), true);
  delete from public.billing_usage where workspace_id = w; delete from public.billing_grants where workspace_id = w;
  delete from public.billing_orders where workspace_id = w; delete from public.billing_accounts where workspace_id = w;

  perform pg_temp.eq('plano pro', (select ai_monthly from public.billing_plans where id = 'profissional'), 10000);
  perform pg_temp.eq('plano emp', (select ai_monthly from public.billing_plans where id = 'empresarial'), 25000);
  insert into public.billing_accounts (workspace_id, plan_id, ai_monthly) values (w, 'basico', 999);
  insert into public.billing_grants (workspace_id, resource, unit, amount, reason, request_id, granted_by) values (w, 'ai', 'credito', 500, 't', gen_random_uuid(), u);
  perform pg_temp.err(format('select public.vi_ai_reserve(%L, %L, ''b'', 1, 0)', w, u), 'A IA está disponível somente%');

  update public.billing_accounts set plan_id = 'profissional', ai_monthly = 100 where workspace_id = w;
  delete from public.billing_grants where workspace_id = w;
  perform pg_temp.err(format('select public.vi_ai_reserve(%L, %L, ''i'', 101, 0)', w, u), 'Créditos de IA insuficientes.');
  r := public.vi_ai_reserve(w, u, 'a', 100, 0.03);
  perform pg_temp.err(format('select public.vi_ai_reserve(%L, %L, ''c'', 1, 0)', w, u), 'Créditos de IA insuficientes.');
  perform pg_temp.eq('liquida', public.vi_ai_settle(r, 7, 'm', 10, 0, 0, 5, 0.0003, 0.0018, 6), true);
  perform pg_temp.eq('segunda liquidação ignorada', public.vi_ai_settle(r, 0, 'm', 0, 0, 0, 0, 0, 0, 6), false);
  perform pg_temp.eq('saldo real', (public.vi_ai_balance(w)->>'available')::int, 93);

  r := public.vi_ai_reserve(w, u, 'overrun', 5, 0.01);
  perform pg_temp.eq('excedente cobrado', public.vi_ai_settle(r, 7, 'm', 10, 0, 0, 5, 0.0003, 0.0018, 6), true);
  perform pg_temp.eq('saldo após excedente', (public.vi_ai_balance(w)->>'available')::int, 86);

  r := public.vi_ai_reserve(w, u, 'exp1', 50, 0.01);                       -- vencida sem envio: devolve
  update public.billing_usage set expires_at = now() - interval '1 second' where id = r;
  perform public.vi_ai_expire(w);
  perform pg_temp.eq('devolvida', (public.vi_ai_balance(w)->>'available')::int, 86);
  r := public.vi_ai_reserve(w, u, 'exp2', 3, 0.001); perform public.vi_ai_start(r); -- vencida já enviada: cobra o teto
  update public.billing_usage set expires_at = now() - interval '1 second' where id = r;
  perform public.vi_ai_expire(w);
  perform pg_temp.eq('cobrada', (public.vi_ai_balance(w)->>'available')::int, 83);

  -- renovação: consumo do ciclo anterior não pesa e extras permanecem
  insert into public.billing_grants (workspace_id, resource, unit, amount, reason, request_id, granted_by) values (w, 'ai', 'credito', 20, 't', gen_random_uuid(), u);
  update public.billing_usage set day = (select cycle_start from public.vi_cycle(w)) - 1 where workspace_id = w;
  perform pg_temp.eq('renovou + extra', (public.vi_ai_balance(w)->>'available')::int, 120);

  perform set_config('request.jwt.claims', json_build_object('sub', u)::text, true);
  ord := public.vi_create_topup_order(w, req); oid := (ord->>'id')::uuid;
  perform pg_temp.eq('pedido idempotente', public.vi_create_topup_order(w, req)->>'id', ord->>'id');
  perform pg_temp.err(format('select public.vi_confirm_topup(%L, ''x'', ''p1'', 1, ''BRL'')', oid), 'Valor ou moeda divergente.');
  perform pg_temp.eq('credita', public.vi_confirm_topup(oid, 'x', 'p1', 20.00, 'BRL'), 'creditado');
  perform pg_temp.eq('repetido', public.vi_confirm_topup(oid, 'x', 'p1', 20.00, 'BRL'), 'duplicado');
  perform pg_temp.eq('outro pagamento', public.vi_confirm_topup(oid, 'x', 'p2', 20.00, 'BRL'), 'ja_pago');
  perform pg_temp.eq('creditou uma vez', (public.vi_ai_balance(w)->>'extra')::int, 20020);

  -- Se o custo ultrapassar a reserva e todo o saldo, cobra o saldo disponível e suspende a empresa.
  r := public.vi_ai_reserve(w, u, 'overrun-exhaust', 20120, 6.036);
  perform public.vi_ai_settle(r, 20121, 'm', 1000, 0, 0, 1000, 1.0, 6.0363, 6);
  perform pg_temp.eq('suspende após exceder saldo', (select suspended from public.billing_accounts where workspace_id = w), true);
  perform pg_temp.eq('saldo nunca negativo', (public.vi_ai_balance(w)->>'available')::int, 0);
  perform pg_temp.err(format('select public.vi_ai_reserve(%L, %L, ''blocked'', 1, 0.001)', w, u), 'Consumo suspenso%');

  select id into o from public.workspaces x where x.id <> w and not exists (select 1 from public.workspace_members m where m.workspace_id = x.id and m.user_id = u) limit 1;
  if o is null then raise notice 'AVISO: isolamento entre empresas pulado (só 1 empresa).';
  else
    perform pg_temp.err(format('select public.vi_ai_history(%L)', o), 'Sem acesso%');
    perform pg_temp.err(format('select public.vi_create_topup_order(%L, gen_random_uuid())', o), 'Sem acesso%');
    perform pg_temp.err(format('select public.vi_ai_reserve(%L, %L, ''z'', 1, 0)', o, u), 'Sem acesso%');
  end if;

  foreach function_sig in array array['public.vi_ai_reserve(uuid,uuid,text,bigint,numeric)', 'public.vi_ai_settle(uuid,bigint,text,integer,integer,integer,integer,numeric,numeric,numeric)',
    'public.vi_ai_start(uuid)', 'public.vi_confirm_topup(uuid,text,text,numeric,text)', 'public.vi_ai_balance(uuid,uuid)'] loop
    perform pg_temp.eq('authenticated ' || function_sig, has_function_privilege('authenticated', function_sig, 'execute'), false);
    perform pg_temp.eq('anon ' || function_sig, has_function_privilege('anon', function_sig, 'execute'), false);
  end loop;
  perform pg_temp.eq('sem escrita direta', has_table_privilege('authenticated', 'public.billing_orders', 'insert'), false);
  raise notice 'AI CREDITS OK';
end $$;
rollback;
