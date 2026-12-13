-- Créditos monetários de IA. Aplicar DEPOIS de 20261214000000. Homologação primeiro.
-- Reaproveita billing_plans/accounts/usage/grants. Não apaga linhas. WhatsApp continua contando unidades.
-- A partir daqui, para IA: ai_monthly = CRÉDITOS por ciclo (antes: gerações); ai_daily continua sendo gerações/dia.
-- ANTES DE APLICAR, confira dados antigos em unidades (ficam preservados, mas não viram créditos sozinhos):
--   select * from public.billing_accounts where ai_monthly is not null;   -- limite próprio passa a ser lido como créditos
--   select * from public.billing_grants where resource = 'ai';            -- extras antigos: reconceda em créditos no Admin
begin;

update public.billing_plans set ai_monthly = case id when 'basico' then 0 when 'profissional' then 10000 else 25000 end,
  monthly_price = case id when 'basico' then 0 when 'profissional' then 49.90 else 99.90 end;
alter table public.billing_plans add constraint billing_plans_basico_sem_ia check (id <> 'basico' or ai_monthly = 0);

-- Ciclo mensal ancorado na data da assinatura. Contas existentes mantêm o mês-calendário.
alter table public.billing_accounts add column cycle_anchor date;
update public.billing_accounts set cycle_anchor = date_trunc('month', public.vi_today())::date;
alter table public.billing_accounts alter column cycle_anchor set default public.vi_today(), alter column cycle_anchor set not null;

-- Toda empresa nova começa no plano gratuito. Empresas existentes sem conta/plano
-- recebem Básico; contas e limites já configurados são preservados.
create function public.vi_assign_default_billing_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.billing_accounts (workspace_id, plan_id)
  values (new.id, 'basico') on conflict (workspace_id) do nothing;
  return new;
end $$;
revoke all on function public.vi_assign_default_billing_plan() from public, anon, authenticated;
create trigger vi_workspace_default_billing_plan
after insert on public.workspaces for each row execute function public.vi_assign_default_billing_plan();

insert into public.billing_accounts (workspace_id, plan_id)
select w.id, 'basico' from public.workspaces w
on conflict (workspace_id) do update set plan_id = 'basico' where billing_accounts.plan_id is null;

alter table public.billing_usage alter column unit_cost type numeric(18,10),
  add column credits bigint check (credits >= 0), add column extra_credits bigint not null default 0,
  add column expires_at timestamptz, add column started_at timestamptz,
  add column cached_tokens int, add column cache_write_tokens int, add column cost_usd numeric(18,12), add column usd_brl numeric(12,6),
  add constraint billing_usage_extra_valido check (extra_credits >= 0 and extra_credits <= coalesce(credits, 0));
alter table public.billing_grants add column unit text not null default 'unidade' check (unit in ('unidade','credito'));

create table public.billing_ai_config (
  id boolean primary key default true check (id), reservation_minutes int not null check (reservation_minutes between 2 and 1440),
  topup_price numeric(12,2) not null check (topup_price > 0), topup_credits int not null check (topup_credits > 0));
insert into public.billing_ai_config values (true, 10, 20.00, 20000);

-- origin prepara a recarga automática futura (ainda não implementada).
create table public.billing_orders (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, user_id uuid not null,
  origin text not null default 'manual' check (origin in ('manual','automatica')),
  credits int not null check (credits > 0), amount numeric(12,2) not null check (amount > 0),
  status text not null default 'pendente' check (status in ('pendente','pago','cancelado')),
  request_id uuid not null unique, provider text, provider_payment_id text, paid_at timestamptz,
  created_at timestamptz not null default now(), unique (provider, provider_payment_id));
create index billing_orders_ws on public.billing_orders (workspace_id, created_at desc);

do $$ declare t text; begin
  foreach t in array array['billing_ai_config','billing_orders'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

create function public.vi_cycle(p_ws uuid, out cycle_start date, out cycle_end date) language plpgsql stable security definer set search_path = '' as $$
declare d date := public.vi_today(); a date; n int;
begin
  select cycle_anchor into a from public.billing_accounts where workspace_id = p_ws;
  a := coalesce(a, date_trunc('month', d)::date);
  n := (extract(year from d)::int - extract(year from a)::int) * 12 + extract(month from d)::int - extract(month from a)::int;
  if (a + make_interval(months => n))::date > d then n := n - 1; end if;
  cycle_start := (a + make_interval(months => n))::date;          -- sempre a partir da âncora (dia 31 não "desliza")
  cycle_end := (a + make_interval(months => n + 1))::date;
end $$;

create function public.vi_ai_balance(p_ws uuid, p_exclude uuid default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.billing_accounts; p public.billing_plans; d date := public.vi_today(); c record;
  ml bigint := 0; dl int := 0; mu bigint; du int; eu bigint; eu_cycle bigint; et bigint; avail bigint := 0;
begin
  select * into a from public.billing_accounts where workspace_id = p_ws;
  select * into p from public.billing_plans where id = a.plan_id;
  select * into c from public.vi_cycle(p_ws);
  if p.id is not null and p.id <> 'basico' then ml := coalesce(a.ai_monthly, p.ai_monthly); dl := coalesce(a.ai_daily, p.ai_daily); end if;
  select coalesce(sum(credits - extra_credits) filter (where day >= c.cycle_start and day < c.cycle_end), 0),
         count(*) filter (where day = d), coalesce(sum(extra_credits), 0),
         coalesce(sum(extra_credits) filter (where day >= c.cycle_start and day < c.cycle_end), 0)
    into mu, du, eu, eu_cycle
    from public.billing_usage where workspace_id = p_ws and resource = 'ai' and credits is not null and state <> 'estornado' and id is distinct from p_exclude;
  select coalesce(sum(amount), 0) into et from public.billing_grants where workspace_id = p_ws and resource = 'ai' and unit = 'credito';
  if p.id is not null and p.id <> 'basico' and not a.suspended then avail := greatest(ml - mu, 0) + greatest(et - eu, 0); end if;
  return jsonb_build_object('plan', p.name, 'plan_id', p.id, 'suspended', coalesce(a.suspended, false), 'month_limit', ml, 'day_limit', dl,
    'month_used', mu, 'day_used', du, 'extra', et - eu, 'available', avail, 'received', ml + et - (eu - eu_cycle), 'used', mu + eu_cycle,
    'cycle_start', c.cycle_start, 'cycle_end', c.cycle_end);
end $$;

-- Reserva vencida: se a chamada saiu, cobra o teto; se não saiu, devolve. Nada fica preso.
create function public.vi_ai_expire(p_ws uuid) returns void language sql security definer set search_path = '' as $$
  update public.billing_usage set state = case when started_at is null then 'estornado' else 'confirmado' end, settled_at = now(), note = 'Reserva vencida'
  where workspace_id = p_ws and resource = 'ai' and state = 'reservado' and expires_at <= now() $$;

create or replace function public.vi_balance(p_ws uuid, p_resource text, p_exclude uuid default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.billing_accounts; p public.billing_plans; ml int := 0; dl int := 0; mu int; du int; extra int; d date := public.vi_today();
begin
  if p_resource = 'ai' then return public.vi_ai_balance(p_ws, p_exclude); end if;
  select * into a from public.billing_accounts where workspace_id = p_ws;
  select * into p from public.billing_plans where id = a.plan_id;
  if p.id is not null then ml := coalesce(a.wa_monthly, p.wa_monthly); dl := coalesce(a.wa_daily, p.wa_daily); end if;
  select count(*) filter (where month = date_trunc('month', d)::date and not from_extra), count(*) filter (where day = d) into mu, du
    from public.billing_usage where workspace_id = p_ws and resource = p_resource and state <> 'estornado' and id is distinct from p_exclude;
  select coalesce((select sum(amount) from public.billing_grants where workspace_id = p_ws and resource = p_resource), 0)
       - (select count(*) from public.billing_usage where workspace_id = p_ws and resource = p_resource and from_extra and state <> 'estornado' and id is distinct from p_exclude)
    into extra;
  return jsonb_build_object('plan', p.name, 'suspended', coalesce(a.suspended, false), 'month_limit', ml, 'day_limit', dl, 'month_used', mu, 'day_used', du, 'extra', extra);
end $$;

-- O sistema antigo de IA por unidade deixa de existir (um único caminho de cobrança).
drop function public.vi_reserve_ai(uuid, uuid, text);
drop function public.vi_settle_usage(uuid, boolean, text, text, int, int);

create function public.vi_ai_reserve(p_ws uuid, p_user uuid, p_ref text, p_credits bigint, p_max_cost_brl numeric) returns uuid language plpgsql security definer set search_path = '' as $$
declare b jsonb; v uuid; free bigint; d date := public.vi_today();
begin
  if p_credits is null or p_credits <= 0 or p_max_cost_brl is null or p_max_cost_brl < 0 then raise exception 'Reserva inválida.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));
  if not exists (select 1 from public.workspace_members m where m.workspace_id = p_ws and m.user_id = p_user) then
    raise exception 'Sem acesso a esta empresa.' using errcode = '42501'; end if;
  perform public.vi_ai_expire(p_ws);
  b := public.vi_ai_balance(p_ws);
  if (b->>'suspended')::boolean then raise exception 'Consumo suspenso. Fale com a Vortan.'; end if;
  if b->>'plan_id' is null then raise exception 'Empresa sem plano ativo. Fale com a Vortan.'; end if;
  if b->>'plan_id' = 'basico' then raise exception 'A IA está disponível somente nos planos pagos.'; end if;
  if (b->>'day_used')::int >= (b->>'day_limit')::int then raise exception 'Limite diário de créditos atingido.'; end if;
  if (b->>'available')::bigint < p_credits then raise exception 'Créditos de IA insuficientes.'; end if;
  free := greatest((b->>'month_limit')::bigint - (b->>'month_used')::bigint, 0);
  insert into public.billing_usage (workspace_id, resource, ref_key, user_id, day, month, credits, extra_credits, from_extra, unit_cost, expires_at)
  values (p_ws, 'ai', p_ref, p_user, d, date_trunc('month', d)::date, p_credits, p_credits - least(p_credits, free), p_credits > free, p_max_cost_brl,
    now() + make_interval(mins => (select reservation_minutes from public.billing_ai_config)))
  returning id into v;
  return v;
end $$;

create function public.vi_ai_start(p_id uuid) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.billing_usage set started_at = now() where id = p_id and resource = 'ai' and state = 'reservado' and started_at is null and expires_at > now();
  return found;
end $$;

-- Ajusta a reserva ao consumo real. Idempotente: só liquida o que está reservado.
create function public.vi_ai_settle(p_id uuid, p_credits bigint, p_model text, p_in int, p_cached int, p_cache_write int, p_out int, p_cost_usd numeric, p_cost_brl numeric, p_usd_brl numeric)
returns boolean language plpgsql security definer set search_path = '' as $$
declare u public.billing_usage; b jsonb; w uuid; total bigint; ex bigint; monthly bigint;
begin
  if p_credits is null or p_credits < 0 or p_cost_brl is null or p_cost_brl < 0 then raise exception 'Liquidação inválida.'; end if;
  select workspace_id into w from public.billing_usage where id = p_id and resource = 'ai';
  if w is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text, 0));
  select * into u from public.billing_usage where id = p_id for update;
  if u.state <> 'reservado' then return false; end if;
  b := public.vi_ai_balance(w, p_id);  -- saldo sem contar a própria reserva
  total := p_credits; monthly := u.credits - u.extra_credits; ex := greatest(total - monthly, 0);
  if total > u.credits then   -- cobra também do saldo restante; nunca absorve silenciosamente o excedente
    total := least(total, u.credits + greatest((b->>'available')::bigint, 0));
    if p_credits > total then
      update public.billing_accounts set suspended = true, updated_at = now() where workspace_id = w;
      insert into public.billing_audit (workspace_id, action, details) values (w, 'estouro_custo_ia_suspensao',
        jsonb_build_object('consumo', p_id, 'calculado', p_credits, 'saldo_cobravel', total, 'reservado', u.credits));
    else
      insert into public.billing_audit (workspace_id, action, details) values (w, 'custo_acima_reserva_cobrado',
        jsonb_build_object('consumo', p_id, 'calculado', p_credits, 'cobrado', total, 'reservado', u.credits));
    end if;
  end if;
  monthly := least(total, greatest((b->>'month_limit')::bigint - (b->>'month_used')::bigint, 0));
  ex := greatest(total - monthly, 0);
  update public.billing_usage set state = case when p_credits = 0 then 'estornado' else 'confirmado' end,
    credits = total, extra_credits = ex, from_extra = ex > 0, provider = 'openai', model = p_model, input_tokens = p_in, cached_tokens = p_cached,
    cache_write_tokens = p_cache_write, output_tokens = p_out, cost_usd = p_cost_usd, unit_cost = p_cost_brl, usd_brl = p_usd_brl, settled_at = now()
  where id = p_id;
  return true;
end $$;

create or replace function public.vi_usage_summary(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_member(p_ws);
  perform public.vi_ai_expire(p_ws);
  return jsonb_build_object('ai', public.vi_ai_balance(p_ws), 'whatsapp', public.vi_balance(p_ws, 'whatsapp'),
    'automations', jsonb_build_object('limit', public.vi_automation_limit(p_ws),
      'active', coalesce((select public.vi_active_automations(s.automation_enabled, s.rules) from public.intelligence_settings s where s.workspace_id = p_ws), 0)));
end $$;

-- Histórico da própria empresa: créditos e datas, sem custos do provedor nem notas internas.
create function public.vi_ai_history(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_member(p_ws);
  perform public.vi_ai_expire(p_ws);
  return jsonb_build_object(
    'usage', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select created_at, state, credits from public.billing_usage
      where workspace_id = p_ws and resource = 'ai' and credits is not null order by created_at desc limit 50) x),
    'received', (select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]'::jsonb) from (select created_at, amount as credits from public.billing_grants
      where workspace_id = p_ws and resource = 'ai' and unit = 'credito' order by created_at desc limit 50) g));
end $$;

-- Preço e quantidade vêm do banco; o navegador só envia o identificador do pedido.
create function public.vi_create_topup_order(p_ws uuid, p_request uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.billing_orders; b jsonb;
begin
  perform public.vi_require_member(p_ws);
  b := public.vi_ai_balance(p_ws);
  if b->>'plan_id' is null or b->>'plan_id' = 'basico' or (b->>'suspended')::boolean then raise exception 'Recarga disponível somente nos planos pagos ativos.'; end if;
  insert into public.billing_orders (workspace_id, user_id, credits, amount, request_id)
    select p_ws, auth.uid(), topup_credits, topup_price, p_request from public.billing_ai_config on conflict (request_id) do nothing;
  select * into o from public.billing_orders where request_id = p_request and workspace_id = p_ws;
  if o.id is null then raise exception 'Pedido inválido.'; end if;
  return jsonb_build_object('id', o.id, 'credits', o.credits, 'amount', o.amount, 'status', o.status);
end $$;

-- Somente o webhook (service_role). Credita uma única vez por pedido e por pagamento.
create function public.vi_confirm_topup(p_order uuid, p_provider text, p_payment_id text, p_amount numeric, p_currency text) returns text language plpgsql security definer set search_path = '' as $$
declare o public.billing_orders;
begin
  select * into o from public.billing_orders where id = p_order for update;
  if o.id is null then raise exception 'Pedido não encontrado.'; end if;
  if p_currency is distinct from 'BRL' or p_amount is distinct from o.amount then raise exception 'Valor ou moeda divergente.'; end if;
  if coalesce(btrim(p_provider), '') = '' or coalesce(btrim(p_payment_id), '') = '' then raise exception 'Pagamento sem identificação.'; end if;
  if o.status = 'pago' then
    if o.provider = p_provider and o.provider_payment_id = p_payment_id then return 'duplicado'; end if;
    insert into public.billing_audit (workspace_id, action, details) values (o.workspace_id, 'pagamento_extra_verificar', jsonb_build_object('pedido', o.id, 'provedor', p_provider, 'pagamento', p_payment_id));
    return 'ja_pago';
  end if;
  if o.status <> 'pendente' then raise exception 'Pedido cancelado.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(o.workspace_id::text, 0));
  update public.billing_orders set status = 'pago', provider = p_provider, provider_payment_id = p_payment_id, paid_at = now() where id = o.id;
  insert into public.billing_grants (workspace_id, resource, unit, amount, reason, request_id, granted_by) values (o.workspace_id, 'ai', 'credito', o.credits, 'Recarga', o.id, o.user_id);
  insert into public.billing_payments (workspace_id, month, amount, received_on, note, request_id, recorded_by)
    values (o.workspace_id, date_trunc('month', public.vi_today())::date, o.amount, public.vi_today(), 'Recarga de créditos (' || p_provider || ')', o.id, o.user_id);
  insert into public.billing_audit (workspace_id, action, details) values (o.workspace_id, 'recarga_paga', jsonb_build_object('pedido', o.id, 'creditos', o.credits));
  return 'creditado';
end $$;

create or replace function public.vi_admin_grant(p_ws uuid, p_resource text, p_amount int, p_reason text, p_request uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));
  if (public.vi_balance(p_ws, p_resource)->>'extra')::bigint + p_amount < 0 then raise exception 'O saldo extra não pode ficar negativo.'; end if;
  insert into public.billing_grants (workspace_id, resource, unit, amount, reason, request_id, granted_by)
    values (p_ws, p_resource, case p_resource when 'ai' then 'credito' else 'unidade' end, p_amount, p_reason, p_request, auth.uid());
  perform public.vi_admin_log(p_ws, 'credito_extra', jsonb_build_object('recurso', p_resource, 'quantidade', p_amount, 'motivo', p_reason));
end $$;

-- Passar a um plano pago inicia um novo ciclo na data da mudança.
create function public.vi_set_cycle_on_plan() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.plan_id in ('profissional','empresarial') and (old.plan_id is null or old.plan_id = 'basico') then new.cycle_anchor := public.vi_today(); end if;
  return new;
end $$;
create trigger vi_set_cycle_on_plan before update of plan_id on public.billing_accounts for each row execute function public.vi_set_cycle_on_plan();

create function public.vi_admin_set_cycle(p_ws uuid, p_anchor date) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  if p_anchor is null or p_anchor > public.vi_today() then raise exception 'Data de ciclo inválida.'; end if;
  update public.billing_accounts set cycle_anchor = p_anchor, updated_by = auth.uid(), updated_at = now() where workspace_id = p_ws;
  if not found then raise exception 'Defina o plano primeiro.'; end if;
  perform public.vi_admin_log(p_ws, 'ciclo', jsonb_build_object('inicio', p_anchor));
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('vi_cycle','vi_ai_balance','vi_ai_expire','vi_ai_reserve','vi_ai_start','vi_ai_settle','vi_ai_history','vi_create_topup_order','vi_confirm_topup','vi_set_cycle_on_plan','vi_admin_set_cycle') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('vi_ai_history','vi_create_topup_order','vi_admin_set_cycle') then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('vi_ai_reserve','vi_ai_start','vi_ai_settle','vi_confirm_topup') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;

commit;
