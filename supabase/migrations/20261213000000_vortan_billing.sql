-- Controle financeiro da Vortan Intelligence. Aplicar depois de 20261212100000_vortan_intelligence.sql.
-- Nenhuma tabela abaixo é acessível direto pelo app: tudo passa por funções que validam quem chama.
-- 1 crédito = 1 geração de IA ou 1 mensagem enviada pela API. Envio manual (wa.me) não consome.
begin;

create table public.platform_admins (user_id uuid primary key references auth.users(id) on delete cascade, created_at timestamptz not null default now());

create table public.billing_plans (
  id text primary key check (id in ('basico','profissional','empresarial')), name text not null,
  ai_monthly int not null check (ai_monthly >= 0), wa_monthly int not null check (wa_monthly >= 0),
  ai_daily int not null check (ai_daily >= 0), wa_daily int not null check (wa_daily >= 0)
);
insert into public.billing_plans values ('basico','Básico',50,200,10,30), ('profissional','Profissional',300,1000,40,100), ('empresarial','Empresarial',1500,5000,150,400);

create table public.billing_rates (resource text primary key check (resource in ('ai','whatsapp')), unit_cost numeric(12,4) not null default 0 check (unit_cost >= 0));
insert into public.billing_rates values ('ai',0), ('whatsapp',0);

-- Sem linha ou sem plano = nenhum consumo pago. Limites nulos usam os do plano.
create table public.billing_accounts (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  plan_id text references public.billing_plans(id), suspended boolean not null default false,
  ai_monthly int check (ai_monthly >= 0), wa_monthly int check (wa_monthly >= 0),
  ai_daily int check (ai_daily >= 0), wa_daily int check (wa_daily >= 0),
  updated_by uuid, updated_at timestamptz not null default now()
);

-- Sem FK para workspaces: o histórico de custos sobrevive à exclusão da empresa.
create table public.billing_grants (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
  resource text not null check (resource in ('ai','whatsapp')), amount int not null check (amount <> 0),
  reason text not null check (length(btrim(reason)) > 0), request_id uuid not null unique,
  granted_by uuid not null, created_at timestamptz not null default now()
);
create table public.billing_usage (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
  resource text not null check (resource in ('ai','whatsapp')),
  state text not null default 'reservado' check (state in ('reservado','confirmado','estornado')),
  from_extra boolean not null default false, ref_key text not null, message_id uuid,
  day date not null, month date not null, unit_cost numeric(12,4) not null default 0,
  user_id uuid, provider text, model text, input_tokens int, output_tokens int, note text,
  created_at timestamptz not null default now(), settled_at timestamptz,
  unique (workspace_id, resource, ref_key)
);
create unique index billing_usage_one_reservation on public.billing_usage (message_id) where state = 'reservado';
create index billing_usage_month on public.billing_usage (workspace_id, resource, month);
create index billing_usage_day on public.billing_usage (workspace_id, resource, day);
create table public.billing_audit (
  id bigint generated always as identity primary key, workspace_id uuid, action text not null,
  actor uuid, details jsonb not null default '{}', created_at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['platform_admins','billing_plans','billing_rates','billing_accounts','billing_grants','billing_usage','billing_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

alter table public.intelligence_messages add column send_rejected boolean not null default false;

-- ---------- núcleo ----------
create function public.vi_today() returns date language sql stable set search_path = '' as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

create function public.vi_balance(p_ws uuid, p_resource text, p_exclude uuid default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.billing_accounts; p public.billing_plans; ml int := 0; dl int := 0; mu int; du int; extra int;
  d date := public.vi_today();
begin
  select * into a from public.billing_accounts where workspace_id = p_ws;
  select * into p from public.billing_plans where id = a.plan_id;
  if p.id is not null then
    ml := case when p_resource = 'ai' then coalesce(a.ai_monthly, p.ai_monthly) else coalesce(a.wa_monthly, p.wa_monthly) end;
    dl := case when p_resource = 'ai' then coalesce(a.ai_daily, p.ai_daily) else coalesce(a.wa_daily, p.wa_daily) end;
  end if;
  select count(*) filter (where month = date_trunc('month', d)::date and not from_extra), count(*) filter (where day = d) into mu, du
    from public.billing_usage where workspace_id = p_ws and resource = p_resource and state <> 'estornado' and id is distinct from p_exclude;
  select coalesce((select sum(amount) from public.billing_grants where workspace_id = p_ws and resource = p_resource), 0)
       - (select count(*) from public.billing_usage where workspace_id = p_ws and resource = p_resource and from_extra and state <> 'estornado' and id is distinct from p_exclude)
    into extra;
  return jsonb_build_object('plan', p.name, 'suspended', coalesce(a.suspended, false), 'month_limit', ml, 'day_limit', dl, 'month_used', mu, 'day_used', du, 'extra', extra);
end $$;

create function public.vi_decide(b jsonb) returns text language sql immutable set search_path = '' as $$
  select case
    when (b->>'suspended')::boolean then 'Consumo suspenso. Fale com a Vortan.'
    when b->>'plan' is null then 'Empresa sem plano ativo. Fale com a Vortan.'
    when (b->>'day_used')::int >= (b->>'day_limit')::int then 'Limite diário de créditos atingido.'
    when (b->>'month_used')::int >= (b->>'month_limit')::int and (b->>'extra')::int <= 0 then 'Limite mensal de créditos atingido.'
  end $$;

create function public.vi_reserve(p_ws uuid, p_resource text, p_ref text, p_message uuid, p_user uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare b jsonb; why text; v uuid; d date := public.vi_today();
begin
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));  -- impede duas reservas do mesmo saldo
  b := public.vi_balance(p_ws, p_resource);
  why := public.vi_decide(b);
  if why is not null then raise exception '%', why; end if;
  insert into public.billing_usage (workspace_id, resource, ref_key, message_id, user_id, day, month, from_extra, unit_cost)
  values (p_ws, p_resource, p_ref, p_message, p_user, d, date_trunc('month', d)::date,
    (b->>'month_used')::int >= (b->>'month_limit')::int, (select unit_cost from public.billing_rates where resource = p_resource))
  returning id into v;
  return v;
end $$;

-- Qualquer caminho que coloque uma mensagem na fila da API passa por aqui.
create function public.vi_bill_message() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = old.status then return new; end if;
  if new.status = 'na_fila' and old.status not in ('na_fila','enviando') then
    new.send_rejected := false;
    perform public.vi_reserve(new.workspace_id, 'whatsapp', gen_random_uuid()::text, new.id, auth.uid());
  elsif new.status in ('enviada','entregue','lida') then
    update public.billing_usage set state = 'confirmado', settled_at = now() where message_id = new.id and state = 'reservado';
  elsif new.status in ('pendente','aprovada','cancelada','rejeitada','falhou') then
    -- Resultado incerto (saiu do backend sem recusa clara) é cobrado; o resto é estornado.
    update public.billing_usage set state = case when old.status = 'enviando' and not new.send_rejected then 'confirmado' else 'estornado' end, settled_at = now()
      where message_id = new.id and state = 'reservado';
  end if;
  return new;
end $$;
create trigger vi_bill_message before update of status on public.intelligence_messages for each row execute function public.vi_bill_message();

-- ---------- fila: revalida o limite no momento real do envio ----------
create or replace function public.vi_claim_queue(p_limit int) returns setof jsonb language plpgsql security definer set search_path = '' as $$
declare q public.intelligence_queue; m public.intelligence_messages; s public.intelligence_settings; why text; h int; u uuid; b jsonb; d date := public.vi_today();
begin
  with stale as (update public.intelligence_queue set state = 'falhou', last_error = 'Resultado desconhecido' where state = 'processando' and locked_at < now() - interval '10 minutes' returning message_id)
  update public.intelligence_messages set status = 'falhou', error = 'Resultado desconhecido. Confira no WhatsApp antes de reenviar.' where id in (select message_id from stale);
  for q in select * from public.intelligence_queue where state = 'pendente' and run_after <= now() order by run_after limit p_limit for update skip locked loop
    if not pg_try_advisory_xact_lock(hashtextextended(q.workspace_id::text, 0)) then continue; end if;
    select * into m from public.intelligence_messages where id = q.message_id for update;
    s := public.vi_settings_row(q.workspace_id);
    h := extract(hour from now() at time zone s.timezone);
    if h < s.send_start_hour or h >= s.send_end_hour then continue; end if;
    if not exists (select 1 from public.intelligence_channels where workspace_id = q.workspace_id and enabled) then continue; end if;
    why := public.vi_block_reason(m, m.origin = 'automatico');
    if m.origin = 'automatico' and (not s.automation_enabled or s.rules->>m.category <> 'automatico') then why := 'Automação desativada.'; end if;
    if why is not null then
      update public.intelligence_queue set state = 'cancelado', last_error = why where id = q.id;
      update public.intelligence_messages set status = 'falhou', error = why, updated_at = now() where id = m.id;
      continue;
    end if;
    select id into u from public.billing_usage where message_id = m.id and state = 'reservado';
    b := public.vi_balance(q.workspace_id, 'whatsapp', u);
    why := public.vi_decide(b);
    if why is not null then  -- aguarda na fila, sem enviar
      update public.intelligence_queue set run_after = now() + interval '1 hour', last_error = why where id = q.id;
      update public.intelligence_messages set error = why where id = m.id;
      continue;
    end if;
    if u is null then perform public.vi_reserve(q.workspace_id, 'whatsapp', gen_random_uuid()::text, m.id, m.approved_by);
    else update public.billing_usage set day = d, month = date_trunc('month', d)::date, from_extra = (b->>'month_used')::int >= (b->>'month_limit')::int where id = u;
    end if;
    update public.intelligence_queue set state = 'processando', locked_at = now(), attempts = attempts + 1 where id = q.id;
    update public.intelligence_messages set status = 'enviando', error = null, updated_at = now() where id = m.id;
    return next jsonb_build_object('queue_id', q.id, 'body', m.body, 'phone_key', m.phone_key, 'category', m.category, 'client_name', m.client_name, 'quote_id', m.quote_id,
      'phone_number_id', (select phone_number_id from public.intelligence_channels where workspace_id = q.workspace_id),
      'last_inbound_at', (select last_inbound_at from public.intelligence_contacts where workspace_id = q.workspace_id and phone_key = m.phone_key),
      'wa_template', s.wa_templates->m.category,
      'company', (select data->>'company' from public.workspace_data where workspace_id = q.workspace_id));
  end loop;
end $$;

drop function public.vi_complete_job(uuid, boolean, text, text, boolean);
create function public.vi_complete_job(p_queue_id uuid, p_ok boolean, p_provider_id text, p_error text, p_retryable boolean, p_rejected boolean) returns void language plpgsql security definer set search_path = '' as $$
declare q public.intelligence_queue; again boolean;
begin
  select * into q from public.intelligence_queue where id = p_queue_id and state = 'processando' for update;
  if q.id is null then return; end if;
  again := not p_ok and p_retryable and q.attempts < q.max_attempts;
  update public.intelligence_queue set state = case when p_ok then 'concluido' when again then 'pendente' else 'falhou' end,
    run_after = now() + make_interval(mins => 5 * q.attempts * q.attempts), locked_at = null, last_error = p_error where id = q.id;
  update public.intelligence_messages set status = case when p_ok then 'enviada' when again then 'na_fila' else 'falhou' end,
    send_rejected = (not p_ok and p_rejected),
    sent_at = case when p_ok then now() end, sent_by = case when p_ok then approved_by end,
    provider_message_id = p_provider_id, error = p_error, updated_at = now() where id = q.message_id;
  perform public.vi_log(q.workspace_id, q.message_id, case when p_ok then 'enviada_api' else 'falha_envio' end, jsonb_build_object('erro', p_error, 'tentativa', q.attempts));
end $$;

-- ---------- IA (somente backend) ----------
create function public.vi_reserve_ai(p_ws uuid, p_user uuid, p_ref text) returns uuid language sql security definer set search_path = '' as $$
  select public.vi_reserve(p_ws, 'ai', p_ref, null, p_user) $$;
create function public.vi_settle_usage(p_id uuid, p_charge boolean, p_provider text, p_model text, p_in int, p_out int) returns void language sql security definer set search_path = '' as $$
  update public.billing_usage set state = case when p_charge then 'confirmado' else 'estornado' end, provider = p_provider, model = p_model, input_tokens = p_in, output_tokens = p_out, settled_at = now()
  where id = p_id and resource = 'ai' and state = 'reservado' $$;

-- ---------- empresa: só o próprio saldo, sem custos ----------
create function public.vi_usage_summary(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_member(p_ws);
  return jsonb_build_object('ai', public.vi_balance(p_ws, 'ai'), 'whatsapp', public.vi_balance(p_ws, 'whatsapp'));
end $$;

-- ---------- administração Vortan ----------
create function public.vi_is_platform_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid()) $$;
create function public.vi_require_admin() returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.vi_is_platform_admin() then raise exception 'Acesso restrito à Vortan.' using errcode = '42501'; end if;
end $$;
create function public.vi_admin_log(p_ws uuid, p_action text, p_details jsonb) returns void language sql security definer set search_path = '' as $$
  insert into public.billing_audit (workspace_id, action, actor, details) values (p_ws, p_action, auth.uid(), p_details) $$;

create function public.vi_admin_overview() returns jsonb language plpgsql security definer set search_path = '' as $$
declare m date := date_trunc('month', public.vi_today())::date;
begin
  perform public.vi_require_admin();
  return jsonb_build_object(
    'plans', (select jsonb_agg(to_jsonb(p) order by p.ai_monthly) from public.billing_plans p),
    'rates', (select jsonb_object_agg(resource, unit_cost) from public.billing_rates),
    'companies', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', w.id, 'name', d.data->>'company', 'account', to_jsonb(a),
        'ai', public.vi_balance(w.id, 'ai'), 'whatsapp', public.vi_balance(w.id, 'whatsapp'),
        'cost', (select coalesce(sum(unit_cost), 0) from public.billing_usage u where u.workspace_id = w.id and u.month = m and u.state = 'confirmado')
      ) order by d.data->>'company'), '[]'::jsonb)
      from public.workspaces w left join public.workspace_data d on d.workspace_id = w.id left join public.billing_accounts a on a.workspace_id = w.id));
end $$;

create function public.vi_admin_history(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  return jsonb_build_object(
    'months', (select coalesce(jsonb_agg(x order by x.month desc, x.resource), '[]'::jsonb) from (select month, resource, count(*) as units, sum(unit_cost) as cost from public.billing_usage where workspace_id = p_ws and state = 'confirmado' group by month, resource) x),
    'usage', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select id, resource, state, from_extra, unit_cost, created_at from public.billing_usage where workspace_id = p_ws order by created_at desc limit 100) x),
    'grants', (select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]'::jsonb) from public.billing_grants g where g.workspace_id = p_ws));
end $$;

create function public.vi_admin_save_plan(p_id text, p_ai_monthly int, p_wa_monthly int, p_ai_daily int, p_wa_daily int) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  update public.billing_plans set ai_monthly = p_ai_monthly, wa_monthly = p_wa_monthly, ai_daily = p_ai_daily, wa_daily = p_wa_daily where id = p_id;
  perform public.vi_admin_log(null, 'plano', jsonb_build_object('plano', p_id, 'limites', jsonb_build_array(p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily)));
end $$;

create function public.vi_admin_save_rate(p_resource text, p_cost numeric) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  update public.billing_rates set unit_cost = p_cost where resource = p_resource;
  perform public.vi_admin_log(null, 'custo', jsonb_build_object('recurso', p_resource, 'valor', p_cost));
end $$;

create function public.vi_admin_set_account(p_ws uuid, p_plan text, p_suspended boolean, p_ai_monthly int, p_wa_monthly int, p_ai_daily int, p_wa_daily int) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  insert into public.billing_accounts (workspace_id, plan_id, suspended, ai_monthly, wa_monthly, ai_daily, wa_daily, updated_by)
  values (p_ws, p_plan, p_suspended, p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily, auth.uid())
  on conflict (workspace_id) do update set plan_id = excluded.plan_id, suspended = excluded.suspended, ai_monthly = excluded.ai_monthly,
    wa_monthly = excluded.wa_monthly, ai_daily = excluded.ai_daily, wa_daily = excluded.wa_daily, updated_by = auth.uid(), updated_at = now();
  perform public.vi_admin_log(p_ws, 'conta', jsonb_build_object('plano', p_plan, 'suspensa', p_suspended, 'limites', jsonb_build_array(p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily)));
end $$;

create function public.vi_admin_grant(p_ws uuid, p_resource text, p_amount int, p_reason text, p_request uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));
  if (public.vi_balance(p_ws, p_resource)->>'extra')::int + p_amount < 0 then raise exception 'O saldo extra não pode ficar negativo.'; end if;
  insert into public.billing_grants (workspace_id, resource, amount, reason, request_id, granted_by) values (p_ws, p_resource, p_amount, p_reason, p_request, auth.uid());
  perform public.vi_admin_log(p_ws, 'credito_extra', jsonb_build_object('recurso', p_resource, 'quantidade', p_amount, 'motivo', p_reason));
end $$;

create function public.vi_admin_refund(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare w uuid;
begin
  perform public.vi_require_admin();
  update public.billing_usage set state = 'estornado', note = 'Estorno administrativo', settled_at = now() where id = p_id and state = 'confirmado' returning workspace_id into w;
  if w is null then raise exception 'Só consumo confirmado pode ser estornado, uma única vez.'; end if;
  perform public.vi_admin_log(w, 'estorno', jsonb_build_object('consumo', p_id));
end $$;

-- ---------- permissões ----------
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('vi_today','vi_balance','vi_decide','vi_reserve','vi_bill_message','vi_complete_job','vi_reserve_ai','vi_settle_usage','vi_usage_summary','vi_is_platform_admin','vi_require_admin','vi_admin_log','vi_admin_overview','vi_admin_history','vi_admin_save_plan','vi_admin_save_rate','vi_admin_set_account','vi_admin_grant','vi_admin_refund') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('vi_usage_summary','vi_is_platform_admin') or (f.proname like 'vi\_admin\_%' and f.proname <> 'vi_admin_log')
      then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('vi_complete_job','vi_reserve_ai','vi_settle_usage') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;

commit;
