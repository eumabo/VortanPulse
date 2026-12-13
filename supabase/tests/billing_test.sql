-- Vortan Pulse — testes do controle financeiro. Rode no SQL Editor de um projeto de HOMOLOGAÇÃO, DEPOIS das 3 migrações
-- (intelligence, billing e automation_limits_and_revenue). Tudo é desfeito (rollback). Sucesso = aviso "BILLING OK".
-- Pré-requisitos: ao menos 1 empresa em public.workspaces. Com 2 ou mais empresas, os testes de isolamento rodam completos;
-- com 1, alguns itens mostram "AVISO: pulado". Os testes de concorrência REAL (duas sessões em paralelo) estão em billing_concurrency.sh.
begin;

-- ---------- utilitários (só existem nesta sessão) ----------
create function pg_temp.eq(label text, got anyelement, want anyelement) returns void language plpgsql as $$
begin if got is distinct from want then raise exception 'FALHA [%]: esperado %, obtido %', label, want, got; end if; end $$;

create function pg_temp.expect_error(stmt text, pat text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlerrm like pat then return; end if;
    raise exception 'FALHA: erro diferente do esperado. Pedido: % | Esperado: % | Recebido: %', stmt, pat, sqlerrm;
  end;
  raise exception 'FALHA: deveria ter sido recusado: %', stmt;
end $$;

-- Executa como um papel real (authenticated/anon) com um usuário do Supabase Auth, como a API faz.
create function pg_temp.as_user(p_uid uuid, p_role text, p_stmt text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid)::text end, true);
  execute format('set local role %I', p_role);
  begin execute p_stmt;
  exception when others then reset role; perform set_config('request.jwt.claims', '', true); raise;
  end;
  reset role; perform set_config('request.jwt.claims', '', true);
end $$;

create function pg_temp.scalar_as(p_uid uuid, p_role text, p_query text) returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid)::text end, true);
  execute format('set local role %I', p_role);
  begin execute p_query into r;
  exception when others then reset role; perform set_config('request.jwt.claims', '', true); raise;
  end;
  reset role; perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

create function pg_temp.expect_error_as(p_uid uuid, p_role text, p_stmt text, p_pat text) returns void language plpgsql as $$
begin
  begin perform pg_temp.as_user(p_uid, p_role, p_stmt);
  exception when others then
    if sqlerrm like p_pat then return; end if;
    raise exception 'FALHA: erro diferente do esperado (como %). Pedido: % | Esperado: % | Recebido: %', p_role, p_stmt, p_pat, sqlerrm;
  end;
  raise exception 'FALHA: deveria ter sido recusado (como %): %', p_role, p_stmt;
end $$;

create function pg_temp.reset_ws(p_ws uuid) returns void language plpgsql as $$
begin
  delete from public.billing_usage where workspace_id = p_ws;      delete from public.billing_grants where workspace_id = p_ws;
  delete from public.billing_payments where workspace_id = p_ws;   delete from public.billing_accounts where workspace_id = p_ws;
  delete from public.intelligence_interactions where workspace_id = p_ws;
  delete from public.intelligence_messages where workspace_id = p_ws;   -- a fila sai junto (cascata)
  delete from public.intelligence_contacts where workspace_id = p_ws;  delete from public.intelligence_channels where workspace_id = p_ws;
  delete from public.intelligence_settings where workspace_id = p_ws;
end $$;

create function pg_temp.acct(p_ws uuid, p_plan text, p_ai_m int, p_ai_d int, p_wa_m int, p_wa_d int, p_susp boolean default false) returns void language sql as $$
  insert into public.billing_accounts (workspace_id, plan_id, suspended, ai_monthly, ai_daily, wa_monthly, wa_daily) values (p_ws, p_plan, p_susp, p_ai_m, p_ai_d, p_wa_m, p_wa_d)
  on conflict (workspace_id) do update set plan_id = excluded.plan_id, suspended = excluded.suspended, ai_monthly = excluded.ai_monthly, ai_daily = excluded.ai_daily, wa_monthly = excluded.wa_monthly, wa_daily = excluded.wa_daily $$;

create function pg_temp.bal(p_ws uuid, p_res text, p_field text) returns int language sql as $$ select (public.vi_balance(p_ws, p_res)->>p_field)::int $$;

-- Janela de envio 0–24h e canal da API ligado, para a fila poder liberar envios.
create function pg_temp.queue_ready(p_ws uuid) returns void language plpgsql as $$
begin
  perform public.vi_settings_row(p_ws);
  update public.intelligence_settings set send_start_hour = 0, send_end_hour = 24 where workspace_id = p_ws;
  insert into public.intelligence_channels (workspace_id, phone_number_id, enabled) values (p_ws, 'pn-test-' || p_ws::text, true)
    on conflict (workspace_id) do update set enabled = true;
end $$;

-- Mensagem manual na fila da API: o gatilho de cobrança reserva o crédito ao entrar em 'na_fila'.
create function pg_temp.mk_msg(p_ws uuid, p_n int) returns uuid language plpgsql as $$
declare m uuid;
begin
  insert into public.intelligence_messages (workspace_id, client_id, client_name, phone_key, category, body, dedupe_key, channel)
    values (p_ws, p_n, 'Teste ' || p_n, '1199999' || lpad(p_n::text, 4, '0'), 'acompanhamento', 'x', 'bt-' || p_n, 'api') returning id into m;
  update public.intelligence_messages set status = 'na_fila' where id = m;
  insert into public.intelligence_queue (workspace_id, message_id) values (p_ws, m);
  return m;
end $$;

create function pg_temp.usage_of(p_msg uuid, p_state text) returns int language sql as $$ select count(*)::int from public.billing_usage where message_id = p_msg and state = p_state $$;
create function pg_temp.msg_status(p_msg uuid) returns text language sql as $$ select status from public.intelligence_messages where id = p_msg $$;
create function pg_temp.claim_n() returns int language sql as $$ select count(*)::int from public.vi_claim_queue(1000) $$;
create function pg_temp.due(p_msg uuid) returns void language sql as $$ update public.intelligence_queue set run_after = now() where message_id = p_msg and state = 'pendente' $$;

-- Contexto: uma empresa de teste, um membro dela e uma empresa "de fora" onde esse membro NÃO é membro.
create temp table _ctx (ws uuid, member uuid, other uuid, other_is_real boolean);
do $$
declare w uuid; u uuid; o uuid; real boolean := true;
begin
  select id into w from public.workspaces order by id limit 1;
  if w is null then raise exception 'FALHA: cadastre ao menos uma empresa em public.workspaces antes de rodar este teste.'; end if;
  select user_id into u from public.workspace_members where workspace_id = w order by user_id limit 1;
  if u is null then
    select id into u from auth.users order by id limit 1;
    if u is null then raise exception 'FALHA: o teste precisa de ao menos um usuário em auth.users.'; end if;
    insert into public.workspace_members (workspace_id, user_id) values (w, u);   -- desfeito no rollback
  end if;
  select id into o from public.workspaces x where x.id <> w and not exists (select 1 from public.workspace_members m where m.workspace_id = x.id and m.user_id = u) order by id limit 1;
  if o is null then o := gen_random_uuid(); real := false; end if;
  insert into _ctx values (w, u, o, real);
end $$;

-- IA: cada reserva do teste vale 1 crédito, então "limite N" continua significando N reservas.
create function pg_temp.ai_reserve(p_ws uuid, p_user uuid, p_ref text) returns uuid language sql as $$
  select public.vi_ai_reserve(p_ws, (select member from _ctx), p_ref, 1, 0.10) $$;
create function pg_temp.ai_settle(p_id uuid, p_charge boolean, p_provider text, p_model text, p_in int, p_out int) returns void language sql as $$
  select public.vi_ai_settle(p_id, case when p_charge then 1 else 0 end, p_model, p_in, 0, 0, p_out, 0, case when p_charge then 0.10 else 0 end, 6); $$;

-- =====================================================================================================================
-- 1. Sem plano, limite mensal, referência duplicada e estorno (IA)
-- =====================================================================================================================
do $$
declare ws uuid; a uuid;
begin
  select _ctx.ws into ws from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''t0'')', ws), 'Empresa sem plano ativo%');
  perform pg_temp.acct(ws, 'profissional', 2, 10, 1, 10);
  a := pg_temp.ai_reserve(ws, null, 't1');
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''t1'')', ws), '%duplicate key%');        -- mesma referência
  perform pg_temp.ai_reserve(ws, null, 't2');
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''t3'')', ws), 'Créditos de IA insuficientes.');
  perform pg_temp.ai_settle(a, false, null, null, null, null);                                                          -- estorno libera 1
  perform pg_temp.ai_reserve(ws, null, 't4');
  perform pg_temp.eq('mensal usado', pg_temp.bal(ws, 'ai', 'month_used'), 2);
  raise notice 'OK 1: sem plano, limite mensal, referência duplicada, estorno';
end $$;

-- =====================================================================================================================
-- 2. Limite diário (IA e WhatsApp)
-- =====================================================================================================================
do $$
declare ws uuid; d1 uuid; m1 uuid; m2 uuid; m3 uuid; y date;
begin
  select _ctx.ws into ws from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'profissional', 100, 2, 100, 2);
  d1 := pg_temp.ai_reserve(ws, null, 'd1'); perform pg_temp.ai_reserve(ws, null, 'd2');
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''d3'')', ws), 'Limite diário de créditos atingido.');
  perform pg_temp.eq('dia usado', pg_temp.bal(ws, 'ai', 'day_used'), 2);
  -- consumo de ontem não conta no limite de hoje
  y := public.vi_today() - 1;
  insert into public.billing_usage (workspace_id, resource, state, ref_key, day, month) values (ws, 'ai', 'confirmado', 'ontem', y, date_trunc('month', y)::date);
  perform pg_temp.eq('ontem não conta hoje', pg_temp.bal(ws, 'ai', 'day_used'), 2);
  perform pg_temp.ai_settle(d1, false, null, null, null, null);                                                         -- estorno libera 1 no dia
  perform pg_temp.ai_reserve(ws, null, 'd4');
  -- WhatsApp: o gatilho da fila aplica o mesmo limite diário
  perform pg_temp.reset_ws(ws); perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 2); perform pg_temp.queue_ready(ws);
  m1 := pg_temp.mk_msg(ws, 1); m2 := pg_temp.mk_msg(ws, 2);
  perform pg_temp.expect_error(format('select pg_temp.mk_msg(%L, 3)', ws), 'Limite diário de créditos atingido.');
  update public.intelligence_messages set status = 'cancelada' where id = m1;                                                -- cancelar estorna
  m3 := pg_temp.mk_msg(ws, 4);
  perform pg_temp.eq('whatsapp dia usado', pg_temp.bal(ws, 'whatsapp', 'day_used'), 2);
  raise notice 'OK 2: limite diário (IA e WhatsApp), ontem não conta, estorno devolve';
end $$;

-- =====================================================================================================================
-- 3. Créditos extras: usados depois da franquia, respeitam o limite diário, não expiram, não ficam negativos
-- =====================================================================================================================
do $$
declare ws uuid; u uuid; e0 uuid; e1 uuid; e2 uuid;
begin
  select _ctx.ws, _ctx.member into ws, u from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'profissional', 1, 10, 1, 10);
  insert into public.billing_grants (unit, workspace_id, resource, amount, reason, request_id, granted_by) values ('credito', ws, 'ai', 2, 'teste', gen_random_uuid(), u);
  e0 := pg_temp.ai_reserve(ws, null, 'x0'); e1 := pg_temp.ai_reserve(ws, null, 'x1'); e2 := pg_temp.ai_reserve(ws, null, 'x2');
  perform pg_temp.eq('franquia primeiro', (select from_extra from public.billing_usage where id = e0), false);
  perform pg_temp.eq('extra depois', (select from_extra from public.billing_usage where id = e1), true);
  perform pg_temp.eq('saldo extra zerado', pg_temp.bal(ws, 'ai', 'extra'), 0);
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''x3'')', ws), 'Créditos de IA insuficientes.');
  perform pg_temp.ai_settle(e1, false, null, null, null, null);                                                         -- estornar um extra devolve o extra
  perform pg_temp.eq('extra devolvido', pg_temp.bal(ws, 'ai', 'extra'), 1);
  perform pg_temp.ai_reserve(ws, null, 'x4');
  -- extras respeitam o limite diário
  perform pg_temp.reset_ws(ws); perform pg_temp.acct(ws, 'profissional', 1, 2, 1, 2);
  insert into public.billing_grants (unit, workspace_id, resource, amount, reason, request_id, granted_by) values ('credito', ws, 'ai', 5, 'teste', gen_random_uuid(), u);
  perform pg_temp.ai_reserve(ws, null, 'y1'); perform pg_temp.ai_reserve(ws, null, 'y2');
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''y3'')', ws), 'Limite diário de créditos atingido.');
  -- extras não expiram: crédito concedido há 40 dias continua valendo; franquia usada no mês passado não pesa neste mês
  perform pg_temp.reset_ws(ws); perform pg_temp.acct(ws, 'profissional', 1, 10, 1, 10);
  insert into public.billing_grants (unit, workspace_id, resource, amount, reason, request_id, granted_by, created_at) values ('credito', ws, 'ai', 3, 'antigo', gen_random_uuid(), u, now() - interval '40 days');
  insert into public.billing_usage (workspace_id, resource, state, ref_key, day, month) values (ws, 'ai', 'confirmado', 'mes-passado', (public.vi_today() - interval '40 days')::date, date_trunc('month', public.vi_today() - interval '40 days')::date);
  perform pg_temp.eq('extra antigo vale', pg_temp.bal(ws, 'ai', 'extra'), 3);
  perform pg_temp.eq('franquia do mês passado não pesa', pg_temp.bal(ws, 'ai', 'month_used'), 0);
  raise notice 'OK 3: créditos extras (ordem de uso, limite diário, estorno, não expiram)';
end $$;

-- =====================================================================================================================
-- 4. Suspensão
-- =====================================================================================================================
do $$
declare ws uuid; m uuid; k int;
begin
  select _ctx.ws into ws from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100, true); perform pg_temp.queue_ready(ws);
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''s0'')', ws), 'Consumo suspenso%');
  perform pg_temp.expect_error(format('select pg_temp.mk_msg(%L, 10)', ws), 'Consumo suspenso%');                            -- fila recusa
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100, false);
  m := pg_temp.mk_msg(ws, 11);
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100, true);                                                         -- suspende com a mensagem já na fila
  perform pg_temp.eq('fila não envia suspensa', pg_temp.claim_n(), 0);
  perform pg_temp.eq('segue na fila', pg_temp.msg_status(m), 'na_fila');
  perform pg_temp.eq('motivo registrado', (select error from public.intelligence_messages where id = m), 'Consumo suspenso. Fale com a Vortan.');
  perform pg_temp.eq('reprogramada', (select run_after > now() + interval '30 minutes' from public.intelligence_queue where message_id = m), true);
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100, false); perform pg_temp.due(m);
  perform pg_temp.eq('volta a enviar', pg_temp.claim_n(), 1);
  perform pg_temp.eq('enviando', pg_temp.msg_status(m), 'enviando');
  raise notice 'OK 4: suspensão (IA, fila e envio em andamento)';
end $$;

-- =====================================================================================================================
-- 5. Prevenção de consumo duplicado
-- =====================================================================================================================
do $$
declare ws uuid; u uuid; m uuid; q uuid; a uuid; b uuid; wa_usage uuid; n int;
begin
  select _ctx.ws, _ctx.member into ws, u from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100); perform pg_temp.queue_ready(ws);
  m := pg_temp.mk_msg(ws, 20);
  perform pg_temp.eq('1 reserva', pg_temp.usage_of(m, 'reservado'), 1);
  update public.intelligence_messages set status = 'na_fila' where id = m;                                                    -- repetir o mesmo status não reserva de novo
  perform pg_temp.eq('sem reserva dupla', (select count(*)::int from public.billing_usage where message_id = m), 1);
  perform pg_temp.expect_error(format('insert into public.billing_usage (workspace_id, resource, ref_key, message_id, day, month) values (%L, ''whatsapp'', ''forcada'', %L, current_date, date_trunc(''month'', current_date)::date)', ws, m), '%duplicate key%');
  -- tentativa que falha com certeza (não saiu): volta à fila e continua com UMA só cobrança
  perform pg_temp.eq('enviou', pg_temp.claim_n(), 1);
  select id into q from public.intelligence_queue where message_id = m;
  perform public.vi_complete_job(q, false, null, 'timeout 429', true, false);
  perform pg_temp.eq('voltou à fila', pg_temp.msg_status(m), 'na_fila');
  perform pg_temp.eq('uma cobrança só após retentar', (select count(*)::int from public.billing_usage where message_id = m and state <> 'estornado'), 1);
  update public.intelligence_queue set run_after = now() where id = q; perform pg_temp.claim_n();
  perform pg_temp.eq('uma cobrança só após 2ª tentativa', (select count(*)::int from public.billing_usage where message_id = m and state <> 'estornado'), 1);
  -- sucesso confirma; repetir a conclusão não cobra de novo
  perform public.vi_complete_job(q, true, 'wamid.1', null, false, false);
  perform pg_temp.eq('confirmada', pg_temp.usage_of(m, 'confirmado'), 1);
  perform public.vi_complete_job(q, true, 'wamid.1', null, false, false);
  perform pg_temp.eq('conclusão repetida não duplica', (select count(*)::int from public.billing_usage where message_id = m), 1);
  -- liquidar a IA duas vezes não muda o resultado nem confunde recursos
  a := pg_temp.ai_reserve(ws, null, 'dup1');
  perform pg_temp.ai_settle(a, true, 'p', 'm', 1, 1); perform pg_temp.ai_settle(a, false, 'p', 'm', 1, 1);
  perform pg_temp.eq('2ª liquidação ignorada', (select state from public.billing_usage where id = a), 'confirmado');
  select id into wa_usage from public.billing_usage where message_id = m;
  perform pg_temp.ai_settle(wa_usage, false, null, null, null, null);
  perform pg_temp.eq('liquidar IA não mexe em WhatsApp', (select state from public.billing_usage where id = wa_usage), 'confirmado');
  -- resultado incerto é cobrado; recusa clara do provedor é estornada
  m := pg_temp.mk_msg(ws, 21); perform pg_temp.claim_n(); select id into q from public.intelligence_queue where message_id = m;
  perform public.vi_complete_job(q, false, null, 'queda de rede', false, false);
  perform pg_temp.eq('incerto cobrado', pg_temp.usage_of(m, 'confirmado'), 1);
  m := pg_temp.mk_msg(ws, 22); perform pg_temp.claim_n(); select id into q from public.intelligence_queue where message_id = m;
  perform public.vi_complete_job(q, false, null, 'WhatsApp 400', false, true);
  perform pg_temp.eq('recusa clara estornada', pg_temp.usage_of(m, 'estornado'), 1);
  raise notice 'OK 5: consumo duplicado (reserva única, retentativa, conclusão repetida, liquidação repetida, incerto x recusado)';
end $$;

-- =====================================================================================================================
-- 6. Concorrência: serialização por empresa (a prova em paralelo real está em billing_concurrency.sh)
-- =====================================================================================================================
do $$
declare ws uuid; key bigint; src text;
begin
  select _ctx.ws into ws from _ctx; perform pg_temp.reset_ws(ws);
  for src in select unnest(array['vi_reserve','vi_admin_grant','vi_require_member','vi_enqueue_auto']) loop
    if (select prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname = src) not like '%pg_advisory_xact_lock%' then raise exception 'FALHA: % não serializa por empresa', src; end if;
  end loop;
  if (select prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname = 'vi_claim_queue') not like '%pg_try_advisory_xact_lock%' then raise exception 'FALHA: a fila não trava por empresa'; end if;
  perform pg_temp.eq('índice de reserva única', (select count(*)::int from pg_indexes where indexname = 'billing_usage_one_reservation' and indexdef like '%UNIQUE%'), 1);
  perform pg_temp.eq('unique (empresa, recurso, referência)', (select count(*)::int from pg_constraint where conrelid = 'public.billing_usage'::regclass and contype = 'u' and pg_get_constraintdef(oid) like '%workspace_id, resource, ref_key%'), 1);
  -- a reserva realmente segura o cadeado da empresa
  perform pg_temp.acct(ws, 'profissional', 5, 5, 5, 5);
  perform pg_temp.ai_reserve(ws, null, 'lock1');
  key := hashtextextended(ws::text, 0);
  if not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and ((classid::bigint << 32) | objid::bigint) = key) then raise exception 'FALHA: a reserva não segura o cadeado da empresa'; end if;
  -- no limite exato, só uma de duas tentativas passa
  perform pg_temp.reset_ws(ws); perform pg_temp.acct(ws, 'profissional', 1, 5, 1, 5);
  perform pg_temp.ai_reserve(ws, null, 'last1');
  perform pg_temp.expect_error(format('select pg_temp.ai_reserve(%L, null, ''last2'')', ws), 'Créditos de IA insuficientes.');
  raise notice 'OK 6: serialização por empresa (cadeados, índices únicos, limite exato)';
end $$;

-- =====================================================================================================================
-- 7. Isolamento entre empresas e permissões (como usuário comum e como visitante, nos papéis reais da API)
-- =====================================================================================================================
do $$
declare ws uuid; u uuid; o uuid; real boolean; fn text; bad text; foreign_msg uuid; own_msg uuid;
begin
  select _ctx.ws, _ctx.member, _ctx.other, _ctx.other_is_real into ws, u, o, real from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'basico', 10, 10, 10, 10);
  -- o próprio membro enxerga e usa a sua empresa
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_usage_summary(%L)', ws));
  perform pg_temp.eq('não é admin', pg_temp.scalar_as(u, 'authenticated', 'select public.vi_is_platform_admin()::text'), 'false');
  -- ... mas nada de outra empresa
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_usage_summary(%L)', o), 'Sem acesso a esta empresa.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_save_settings(%L, ''{}''::jsonb)', o), 'Sem acesso a esta empresa.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_set_contact(%L, ''27998123401'', 1)', o), 'Sem acesso a esta empresa.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_create_message(%L, 1, ''X'', ''27998123401'', ''acompanhamento'', ''oi'', ''iso-1'')', o), 'Sem acesso a esta empresa.');
  perform pg_temp.expect_error_as(null, 'authenticated', format('select public.vi_usage_summary(%L)', ws), 'Sem acesso a esta empresa.');   -- sem login
  -- tabelas: usuário comum não lê nem escreve o que é interno; visitante não lê nada
  foreach fn in array array['billing_usage','billing_accounts','billing_grants','billing_payments','billing_plans','billing_rates','billing_audit','platform_admins','intelligence_queue'] loop
    perform pg_temp.expect_error_as(u, 'authenticated', format('select count(*) from public.%I', fn), 'permission denied%');
  end loop;
  foreach fn in array array['intelligence_messages','intelligence_settings','intelligence_contacts','intelligence_channels','intelligence_audit','intelligence_interactions'] loop
    perform pg_temp.expect_error_as(u, 'authenticated', format('delete from public.%I', fn), 'permission denied%');
    perform pg_temp.expect_error_as(null, 'anon', format('select count(*) from public.%I', fn), 'permission denied%');
  end loop;
  perform pg_temp.expect_error_as(u, 'authenticated', format('update public.intelligence_messages set status = ''enviada'' where workspace_id = %L', ws), 'permission denied%');
  perform pg_temp.expect_error_as(u, 'authenticated', format('insert into public.billing_grants (workspace_id, resource, amount, reason, request_id, granted_by) values (%L, ''ai'', 999, ''x'', gen_random_uuid(), %L)', ws, u), 'permission denied%');
  perform pg_temp.expect_error_as(null, 'anon', format('select public.vi_usage_summary(%L)', ws), 'permission denied%');
  -- funções do administrador recusam quem não é da Vortan
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_overview()', 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_history(%L)', ws), 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_finance()', 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, current_date, 10, current_date, null, gen_random_uuid())', ws), 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_save_plan(''basico'', 1, 1, 1, 1, 9, 1)', 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_save_rate(''ai'', 1)', 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_set_account(%L, ''empresarial'', false, null, null, null, null)', ws), 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_grant(%L, ''ai'', 999, ''x'', gen_random_uuid())', ws), 'Acesso restrito à Vortan.');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_refund(gen_random_uuid())', 'Acesso restrito à Vortan.');
  -- funções internas (backend) não são executáveis pela API pública
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_balance(%L, ''ai'')', o), 'permission denied%');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_ai_reserve(%L, null, ''hack'', 1, 0)', ws), 'permission denied%');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_claim_queue(10)', 'permission denied%');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_enqueue_auto(%L, 1, ''X'', ''27998123401'', ''orcamento'', ''oi'', ''k'', null)', ws), 'permission denied%');
  perform pg_temp.expect_error_as(null, 'anon', 'select public.vi_inbound(''pn'', ''5527998123401'', ''parar'', ''id'', false, true)', 'permission denied%');
  -- lista fechada de funções expostas: qualquer função vi_* nova precisa ser decidida aqui
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'vi\_%'
    and has_function_privilege('authenticated', p.oid, 'execute') and p.proname <> all (array['vi_save_settings','vi_set_contact','vi_create_message','vi_edit_message','vi_approve_message','vi_reject_message','vi_confirm_manual_send','vi_record_reply','vi_set_outcome','vi_usage_summary','vi_is_platform_admin','vi_admin_overview','vi_admin_history','vi_admin_save_plan','vi_admin_save_rate','vi_admin_set_account','vi_admin_grant','vi_admin_refund','vi_admin_finance','vi_admin_record_payment','vi_ai_history','vi_create_topup_order','vi_admin_set_cycle']);
  if bad is not null then raise exception 'FALHA: funções executáveis por usuários logados fora da lista: %', bad; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'vi\_%' and has_function_privilege('anon', p.oid, 'execute');
  if bad is not null then raise exception 'FALHA: funções executáveis por visitantes: %', bad; end if;
  -- toda função vi_* fixa search_path vazio; só as 4 funções puras (sem acesso a tabelas) podem não ser SECURITY DEFINER
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'vi\_%' and coalesce(p.proconfig, '{}') <> array['search_path=""'];
  if bad is not null then raise exception 'FALHA: função sem search_path vazio: %', bad; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'vi\_%' and not p.prosecdef
    and p.proname <> all (array['vi_phone_key','vi_active_automations','vi_decide','vi_today']);
  if bad is not null then raise exception 'FALHA: função com acesso a dados que não é SECURITY DEFINER: %', bad; end if;
  select string_agg(c.relname, ', ') into bad from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and (c.relname like 'intelligence\_%' or c.relname like 'billing\_%' or c.relname = 'platform_admins') and not c.relrowsecurity;
  if bad is not null then raise exception 'FALHA: tabela sem RLS: %', bad; end if;
  -- RLS: o membro só vê linhas da própria empresa
  insert into public.intelligence_messages (workspace_id, client_id, client_name, phone_key, category, body, dedupe_key) values (ws, 1, 'Minha', '11999990001', 'acompanhamento', 'x', 'iso-own') returning id into own_msg;
  perform pg_temp.eq('vê as próprias', pg_temp.scalar_as(u, 'authenticated', format('select count(*)::text from public.intelligence_messages where workspace_id = %L', ws)), '1');
  if real then
    insert into public.intelligence_messages (workspace_id, client_id, client_name, phone_key, category, body, dedupe_key) values (o, 1, 'Alheia', '11999990002', 'acompanhamento', 'x', 'iso-foreign') returning id into foreign_msg;
    insert into public.intelligence_settings (workspace_id) values (o) on conflict do nothing;
    insert into public.intelligence_contacts (workspace_id, phone_key) values (o, '11999990002') on conflict do nothing;
    perform pg_temp.eq('não vê mensagens alheias', pg_temp.scalar_as(u, 'authenticated', format('select count(*)::text from public.intelligence_messages where workspace_id = %L', o)), '0');
    perform pg_temp.eq('não vê configurações alheias', pg_temp.scalar_as(u, 'authenticated', format('select count(*)::text from public.intelligence_settings where workspace_id = %L', o)), '0');
    perform pg_temp.eq('não vê contatos alheios', pg_temp.scalar_as(u, 'authenticated', format('select count(*)::text from public.intelligence_contacts where workspace_id = %L', o)), '0');
    perform pg_temp.eq('total visível = só as próprias', pg_temp.scalar_as(u, 'authenticated', 'select count(*)::text from public.intelligence_messages'), '1');
    foreach fn in array array['vi_approve_message','vi_reject_message','vi_confirm_manual_send','vi_set_outcome'] loop
      perform pg_temp.expect_error_as(u, 'authenticated', case fn when 'vi_set_outcome' then format('select public.vi_set_outcome(%L, ''recuperado'')', foreign_msg) else format('select public.%I(%L)', fn, foreign_msg) end, 'Sem acesso a esta empresa.');
    end loop;
    perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_edit_message(%L, ''invadido'')', foreign_msg), 'Sem acesso a esta empresa.');
    perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_record_reply(%L, ''x'', false, false)', foreign_msg), 'Sem acesso a esta empresa.');
    perform pg_temp.eq('mensagem alheia intacta', (select body from public.intelligence_messages where id = foreign_msg), 'x');
  else
    raise notice 'AVISO: pulado — só há 1 empresa; os testes de visibilidade de dados de outra empresa precisam de 2.';
  end if;
  raise notice 'OK 7: isolamento entre empresas, permissões por papel, lista fechada de funções, SECURITY DEFINER com search_path vazio, RLS';
end $$;

-- =====================================================================================================================
-- 8. Limite de automações ativas por plano (validado no banco)
-- =====================================================================================================================
create function pg_temp.cfg(p_enabled boolean, p_rules jsonb) returns text language sql as $$
  select jsonb_build_object('automation_enabled', p_enabled, 'rules', p_rules, 'inactive_days', 30, 'quote_wait_days', 3, 'min_days_between', 7, 'max_per_contact_30d', 3,
    'daily_limit', 30, 'send_start_hour', 0, 'send_end_hour', 24, 'wa_templates', '{}'::jsonb)::text $$;
create function pg_temp.save_as(p_u uuid, p_ws uuid, p_enabled boolean, p_rules jsonb) returns void language sql as $$
  select pg_temp.as_user(p_u, 'authenticated', format('select public.vi_save_settings(%L, %L::jsonb)', p_ws, pg_temp.cfg(p_enabled, p_rules))) $$;
create function pg_temp.fail_save(p_u uuid, p_ws uuid, p_enabled boolean, p_rules jsonb, p_pat text) returns void language sql as $$
  select pg_temp.expect_error_as(p_u, 'authenticated', format('select public.vi_save_settings(%L, %L::jsonb)', p_ws, pg_temp.cfg(p_enabled, p_rules)), p_pat) $$;

do $$
declare ws uuid; u uuid; m uuid; r jsonb; s jsonb;
begin
  select _ctx.ws, _ctx.member into ws, u from _ctx; perform pg_temp.reset_ws(ws);
  update public.billing_plans set automations_max = 1 where id = 'basico';
  update public.billing_plans set automations_max = 3 where id = 'profissional';
  perform pg_temp.acct(ws, 'basico', 100, 100, 100, 100); perform pg_temp.queue_ready(ws);
  -- dentro e acima do limite do plano básico (1)
  perform pg_temp.save_as(u, ws, true, '{"orcamento":"automatico"}');
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"automatico","reativacao":"automatico"}', 'O plano permite 1 automação(ões) ativa(s) e você marcou 2%');
  perform pg_temp.eq('rejeição não altera o salvo', (select rules->>'reativacao' from public.intelligence_settings where workspace_id = ws), 'aprovacao');
  -- automação desligada não conta; ligar de novo com as mesmas regras é recusado
  perform pg_temp.save_as(u, ws, false, '{"orcamento":"automatico","reativacao":"automatico"}');
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"automatico","reativacao":"automatico"}', 'O plano permite 1%');
  -- "desligado" e "aprovacao" não contam
  perform pg_temp.save_as(u, ws, true, '{"orcamento":"automatico","reativacao":"desligado","acompanhamento":"aprovacao"}');
  -- reclamação nunca é automática, mesmo se o pedido insistir, e não conta
  perform pg_temp.save_as(u, ws, true, '{"orcamento":"automatico","reclamacao":"automatico"}');
  perform pg_temp.eq('reclamação sempre com aprovação', (select rules->>'reclamacao' from public.intelligence_settings where workspace_id = ws), 'aprovacao');
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"banana"}', 'Regra inválida.');
  perform pg_temp.fail_save(u, ws, true, '{"inexistente":"automatico"}', 'Regra inválida.');
  -- regra ausente no pedido mantém o valor atual (não some)
  perform pg_temp.save_as(u, ws, true, '{}');
  perform pg_temp.eq('regra ausente mantém', (select rules->>'orcamento' from public.intelligence_settings where workspace_id = ws), 'automatico');
  -- sem plano = 0 automações
  delete from public.billing_accounts where workspace_id = ws;
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"automatico"}', 'O plano atual não libera automações ativas%');
  perform pg_temp.save_as(u, ws, true, '{"orcamento":"aprovacao"}');
  -- plano maior libera mais
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100);
  perform pg_temp.save_as(u, ws, true, '{"orcamento":"automatico","reativacao":"automatico","acompanhamento":"automatico"}');
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"automatico","reativacao":"automatico","acompanhamento":"automatico","promocional":"automatico"}', 'O plano permite 3%');
  -- o resumo da empresa mostra o uso do limite (sem preços nem custos)
  s := pg_temp.scalar_as(u, 'authenticated', format('select public.vi_usage_summary(%L)::text', ws))::jsonb;
  perform pg_temp.eq('limite no resumo', s->'automations'->>'limit', '3'); perform pg_temp.eq('ativas no resumo', s->'automations'->>'active', '3');
  if s::text like '%price%' or s::text like '%cost%' then raise exception 'FALHA: o resumo da empresa expõe preço ou custo'; end if;

  -- backend: o Admin reduz o limite depois. Enfileirar automático é recusado e o que já estava na fila é cancelado no envio.
  perform public.vi_set_contact(ws, '27998123401', 1, 'concedido', 'balcão') from (select set_config('request.jwt.claims', json_build_object('sub', u)::text, true)) x;
  perform set_config('request.jwt.claims', '', true);
  m := public.vi_enqueue_auto(ws, 1, 'Ana', '27998123401', 'orcamento', 'Olá Ana', 'auto-1', 10);
  perform pg_temp.eq('automático enfileirado dentro do limite', pg_temp.msg_status(m), 'na_fila');
  update public.billing_plans set automations_max = 2 where id = 'profissional';                                              -- 3 ativas > 2
  perform public.vi_set_contact(ws, '27998123402', 2, 'concedido', 'balcão') from (select set_config('request.jwt.claims', json_build_object('sub', u)::text, true)) x;
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.expect_error(format('select public.vi_enqueue_auto(%L, 2, ''Bia'', ''27998123402'', ''orcamento'', ''Olá Bia'', ''auto-2'', 11)', ws), 'O plano permite 2%');
  perform pg_temp.eq('já na fila é cancelado no envio', pg_temp.claim_n(), 0);
  perform pg_temp.eq('falhou com motivo', pg_temp.msg_status(m), 'falhou');
  perform pg_temp.eq('motivo do limite', (select error like 'O plano permite 2%' from public.intelligence_messages where id = m), true);
  perform pg_temp.eq('reserva estornada', pg_temp.usage_of(m, 'estornado'), 1);
  perform pg_temp.fail_save(u, ws, true, '{"orcamento":"automatico","reativacao":"automatico","acompanhamento":"automatico"}', 'O plano permite 2%');

  -- regressão: regra removida direto do banco NÃO libera envio automático já enfileirado
  update public.billing_plans set automations_max = 3 where id = 'profissional';
  perform pg_temp.reset_ws(ws); perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100); perform pg_temp.queue_ready(ws);
  perform public.vi_set_contact(ws, '27998123401', 1, 'concedido', 'balcão') from (select set_config('request.jwt.claims', json_build_object('sub', u)::text, true)) x;
  perform set_config('request.jwt.claims', '', true);
  update public.intelligence_settings set automation_enabled = true, rules = rules || '{"orcamento":"automatico"}' where workspace_id = ws;
  m := public.vi_enqueue_auto(ws, 1, 'Ana', '27998123401', 'orcamento', 'Olá Ana', 'auto-3', 10);
  update public.intelligence_settings set rules = rules - 'orcamento' where workspace_id = ws;
  perform pg_temp.eq('sem regra, nada sai', pg_temp.claim_n(), 0);
  perform pg_temp.eq('sem regra, falhou', pg_temp.msg_status(m), 'falhou');
  -- automação desligada também cancela
  update public.intelligence_settings set rules = rules || '{"orcamento":"automatico"}', automation_enabled = true where workspace_id = ws;
  perform pg_temp.queue_ready(ws);
  m := public.vi_enqueue_auto(ws, 3, 'Caio', '27998123403', 'orcamento', 'Olá', 'auto-4', 12) from (select public.vi_set_contact(ws, '27998123403', 3, 'concedido', 'balcão') from (select set_config('request.jwt.claims', json_build_object('sub', u)::text, true)) y) x;
  perform set_config('request.jwt.claims', '', true);
  update public.intelligence_settings set automation_enabled = false where workspace_id = ws;
  perform pg_temp.eq('desligada, nada sai', pg_temp.claim_n(), 0);
  perform pg_temp.eq('desligada, falhou', pg_temp.msg_status(m), 'falhou');
  raise notice 'OK 8: limite de automações ativas (salvar, enfileirar, enviar), reclamação, regra ausente, sem plano, resumo sem custos';
end $$;

-- =====================================================================================================================
-- 9. Preço por plano, receita e margem ESTIMADAS x valores EFETIVAMENTE RECEBIDOS
-- =====================================================================================================================
create function pg_temp.fin(p_u uuid, p_ws uuid, p_month date) returns jsonb language plpgsql as $$
declare f jsonb;
begin
  f := pg_temp.scalar_as(p_u, 'authenticated', format('select public.vi_admin_finance(%L)::text', p_month))::jsonb;
  return jsonb_build_object('row', (select c from jsonb_array_elements(f->'companies') c where c->>'id' = p_ws::text), 'totals', f->'totals', 'month', f->'month');
end $$;

do $$
declare ws uuid; u uuid; o uuid; real boolean; cur date := date_trunc('month', public.vi_today())::date; prev date; a uuid; f jsonb; rq uuid := gen_random_uuid(); h jsonb;
begin
  select _ctx.ws, _ctx.member, _ctx.other, _ctx.other_is_real into ws, u, o, real from _ctx; perform pg_temp.reset_ws(ws);
  prev := (cur - interval '1 month')::date;
  insert into public.platform_admins (user_id) values (u) on conflict do nothing;                                              -- desfeito no rollback
  update public.billing_plans set monthly_price = null where id = 'basico';
  perform pg_temp.acct(ws, 'basico', 100, 100, 100, 100);
  -- plano sem preço: nenhuma receita inventada
  f := pg_temp.fin(u, ws, cur);
  perform pg_temp.eq('sem preço = sem receita estimada', f->'row'->>'estimated_revenue' is null, true);
  perform pg_temp.eq('sem preço = sem margem estimada', f->'row'->>'estimated_margin' is null, true);
  if (f->'totals'->>'companies_without_price')::int < 1 then raise exception 'FALHA: empresas sem preço não foram contadas'; end if;
  -- o Admin define o preço e o custo por unidade
  perform pg_temp.as_user(u, 'authenticated', 'select public.vi_admin_save_plan(''basico'', 0, 100, 100, 100, 1, 99.90)');
  perform pg_temp.as_user(u, 'authenticated', 'select public.vi_admin_save_rate(''ai'', 0.10)');
  perform pg_temp.eq('preço salvo', (select monthly_price from public.billing_plans where id = 'basico'), 99.90);
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_save_plan(''basico'', 0, 100, 100, 100, 1, 10.005)', 'O preço aceita no máximo 2 casas decimais.');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_save_plan(''basico'', 0, 100, 100, 100, 1, -5)', '%check constraint%');
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_save_plan(''nao_existe'', 1, 1, 1, 1, 1, 1)', 'Plano não encontrado.');
  perform pg_temp.as_user(u, 'authenticated', 'select public.vi_admin_save_plan(''basico'', 0, 100, 100, 100)');             -- 5 argumentos (app antigo) mantém preço e limite
  perform pg_temp.eq('app antigo não apaga o preço', (select monthly_price from public.billing_plans where id = 'basico'), 99.90);
  -- consumo: só o confirmado entra no custo (reservado e estornado não)
  a := pg_temp.ai_reserve(ws, null, 'f1'); perform pg_temp.ai_settle(a, true, 'p', 'm', 1, 1);
  a := pg_temp.ai_reserve(ws, null, 'f2'); perform pg_temp.ai_settle(a, true, 'p', 'm', 1, 1);
  a := pg_temp.ai_reserve(ws, null, 'f3'); perform pg_temp.ai_settle(a, true, 'p', 'm', 1, 1);
  a := pg_temp.ai_reserve(ws, null, 'f4'); perform pg_temp.ai_settle(a, false, null, null, null, null);
  perform pg_temp.ai_reserve(ws, null, 'f5');
  f := pg_temp.fin(u, ws, cur);
  perform pg_temp.eq('receita estimada', (f->'row'->>'estimated_revenue')::numeric, 99.90);
  perform pg_temp.eq('custo estimado', (f->'row'->>'estimated_cost')::numeric, 0.30);
  perform pg_temp.eq('margem estimada', (f->'row'->>'estimated_margin')::numeric, 99.60);
  perform pg_temp.eq('nada recebido ainda', (f->'row'->>'received')::numeric, 0::numeric);
  perform pg_temp.eq('resultado do recebido = -custo', (f->'row'->>'received_margin')::numeric, -0.30);
  -- recebimentos: lançamentos manuais, separados do estimado
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 60.00, current_date, ''Pix'', %L)', ws, cur, rq));
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 60.00, current_date, ''Pix'', %L)', ws, cur, rq));   -- mesmo pedido repetido
  perform pg_temp.eq('pedido repetido lança uma vez', (select count(*)::int from public.billing_payments where workspace_id = ws), 1);
  perform pg_temp.eq('auditado uma vez', (select count(*)::int from public.billing_audit where workspace_id = ws and action = 'recebimento'), 1);
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 39.90, null, null, gen_random_uuid())', ws, cur));
  f := pg_temp.fin(u, ws, cur);
  perform pg_temp.eq('recebido', (f->'row'->>'received')::numeric, 99.90);
  perform pg_temp.eq('recebido - custo', (f->'row'->>'received_margin')::numeric, 99.60);
  perform pg_temp.eq('estimado não muda ao receber', (f->'row'->>'estimated_revenue')::numeric, 99.90);
  -- receber menos que o estimado deixa os dois números diferentes (nada é presumido)
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, -40.00, null, ''Estorno parcial'', gen_random_uuid())', ws, cur));
  f := pg_temp.fin(u, ws, cur);
  perform pg_temp.eq('recebido após ajuste', (f->'row'->>'received')::numeric, 59.90);
  perform pg_temp.eq('estimado intacto após ajuste', (f->'row'->>'estimated_revenue')::numeric, 99.90);
  -- validações
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, -5, null, null, gen_random_uuid())', ws, cur), 'Ajustes negativos exigem uma observação.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 0, null, null, gen_random_uuid())', ws, cur), 'Informe um valor%');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 10.005, null, null, gen_random_uuid())', ws, cur), 'Informe um valor%');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 10, current_date + 5, null, gen_random_uuid())', ws, cur), 'A data do recebimento não pode ser futura.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 10, null, null, gen_random_uuid())', ws, (cur + interval '3 months')::date), 'Competência inválida.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 10, null, null, null)', ws, cur), 'Pedido sem identificador.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 10, null, null, gen_random_uuid())', gen_random_uuid(), cur), 'Empresa não encontrada.');
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_finance(%L)', (cur + interval '1 month')::date), 'Escolha o mês atual ou um mês anterior.');
  -- cada recebimento fica no mês de competência
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_record_payment(%L, %L, 25.00, null, ''atrasado'', gen_random_uuid())', ws, prev));
  perform pg_temp.eq('mês anterior recebe só o dele', (pg_temp.fin(u, ws, prev)->'row'->>'received')::numeric, 25.00);
  perform pg_temp.eq('mês atual não muda', (pg_temp.fin(u, ws, cur)->'row'->>'received')::numeric, 59.90);
  -- histórico lista os recebimentos; só o administrador vê
  h := pg_temp.scalar_as(u, 'authenticated', format('select public.vi_admin_history(%L)::text', ws))::jsonb;
  perform pg_temp.eq('histórico de recebimentos', jsonb_array_length(h->'payments'), 4);
  -- a visão geral do admin mostra preço e automações; o resumo da empresa (já testado) não mostra preço
  h := pg_temp.scalar_as(u, 'authenticated', 'select public.vi_admin_overview()::text')::jsonb;
  perform pg_temp.eq('plano com preço na visão geral', (select (p->>'monthly_price')::numeric from jsonb_array_elements(h->'plans') p where p->>'id' = 'basico'), 99.90);
  if not (select bool_and(c ? 'automations') from jsonb_array_elements(h->'companies') c) then raise exception 'FALHA: visão geral sem automações por empresa'; end if;
  delete from public.platform_admins where user_id = u;
  perform pg_temp.expect_error_as(u, 'authenticated', 'select public.vi_admin_finance()', 'Acesso restrito à Vortan.');       -- deixou de ser admin
  raise notice 'OK 9: preço por plano, receita/margem estimadas separadas do recebido, lançamentos idempotentes e validados';
end $$;

-- =====================================================================================================================
-- 10. Estorno administrativo só uma vez
-- =====================================================================================================================
do $$
declare ws uuid; u uuid; a uuid;
begin
  select _ctx.ws, _ctx.member into ws, u from _ctx; perform pg_temp.reset_ws(ws);
  perform pg_temp.acct(ws, 'profissional', 100, 100, 100, 100);
  insert into public.platform_admins (user_id) values (u) on conflict do nothing;
  a := pg_temp.ai_reserve(ws, null, 'r1'); perform pg_temp.ai_settle(a, true, 'p', 'm', 1, 1);
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_refund(%L)', a));
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_refund(%L)', a), 'Só consumo confirmado pode ser estornado%');
  perform pg_temp.eq('estornado uma vez', (select state from public.billing_usage where id = a), 'estornado');
  -- crédito extra: repetir o mesmo pedido não credita duas vezes, e o saldo não fica negativo
  perform pg_temp.as_user(u, 'authenticated', format('select public.vi_admin_grant(%L, ''ai'', 5, ''bônus'', %L)', ws, '11111111-1111-1111-1111-111111111111'));
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_grant(%L, ''ai'', 5, ''bônus'', %L)', ws, '11111111-1111-1111-1111-111111111111'), '%duplicate key%');
  perform pg_temp.eq('creditou uma vez', pg_temp.bal(ws, 'ai', 'extra'), 5);
  perform pg_temp.expect_error_as(u, 'authenticated', format('select public.vi_admin_grant(%L, ''ai'', -6, ''erro'', gen_random_uuid())', ws), 'O saldo extra não pode ficar negativo.');
  delete from public.platform_admins where user_id = u;
  raise notice 'OK 10: estorno administrativo único, crédito extra idempotente e sem saldo negativo';
end $$;

do $$ begin raise notice 'BILLING OK'; end $$;
rollback;
