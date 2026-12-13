-- Vortan Pulse — limite de automações ativas por plano, preço mensal por plano, recebimentos e margem estimada.
-- Aplicar DEPOIS de 20261213000000_vortan_billing.sql (e, antes dela, de 20261212100000_vortan_intelligence.sql).
-- Não recria nem altera tabelas base do Pulse. Só acrescenta colunas/tabelas/funções e substitui funções vi_* já existentes.
--
-- ANTES DE APLICAR (opcional, somente leitura): empresas que passariam do limite inicial de automações ativas.
--   select s.workspace_id, public.vi_active_automations(s.automation_enabled, s.rules) as ativas
--   from public.intelligence_settings s where public.vi_active_automations(s.automation_enabled, s.rules) > 1;
--   (rode depois de aplicar para ver a situação real; o limite inicial é 1/3/4 por plano e o Admin Vortan altera.)
begin;

-- ---------- 1. Plano: limite de automações e preço mensal ----------
-- Valores iniciais de automations_max são exemplos (como as franquias); o Admin Vortan ajusta.
-- monthly_price nulo = "não configurado": nenhuma receita estimada é calculada com preço inventado.
alter table public.billing_plans
  add column automations_max int not null default 0 check (automations_max >= 0),
  add column monthly_price numeric(12,2) check (monthly_price is null or monthly_price >= 0);
update public.billing_plans set automations_max = case id when 'basico' then 1 when 'profissional' then 3 else 4 end;

-- ---------- 2. Recebimentos efetivos (lançados pelo Admin; nenhuma API de cobrança é consultada) ----------
-- Sem FK para workspaces: o histórico financeiro sobrevive à exclusão da empresa (mesmo critério de billing_grants).
create table public.billing_payments (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
  month date not null check (extract(day from month) = 1),          -- competência (1º dia do mês)
  amount numeric(12,2) not null check (amount <> 0),                -- negativo = ajuste/estorno, exige observação
  received_on date not null, note text,
  request_id uuid not null unique,                                  -- o mesmo pedido nunca lança duas vezes
  recorded_by uuid not null, created_at timestamptz not null default now(),
  check (amount > 0 or length(btrim(coalesce(note, ''))) > 0)
);
create index billing_payments_ws_month on public.billing_payments (workspace_id, month);
alter table public.billing_payments enable row level security;
revoke all on public.billing_payments from public, anon, authenticated;
grant all on public.billing_payments to service_role;

-- ---------- 3. Limite de automações ativas ----------
-- "Ativa" = categoria com regra 'automatico' enquanto a automação da empresa está ligada. Sem plano = 0.
create function public.vi_automation_limit(p_ws uuid) returns int language sql stable security definer set search_path = '' as $$
  select coalesce((select p.automations_max from public.billing_accounts a join public.billing_plans p on p.id = a.plan_id where a.workspace_id = p_ws), 0) $$;

create function public.vi_active_automations(p_enabled boolean, p_rules jsonb) returns int language sql immutable set search_path = '' as $$
  select case when coalesce(p_enabled, false)
    then (select count(*)::int from jsonb_each_text(coalesce(p_rules, '{}'::jsonb)) where value = 'automatico') else 0 end $$;

-- Texto do motivo quando a configuração passa do limite do plano; null = dentro do limite.
create function public.vi_automation_violation(p_ws uuid, p_enabled boolean, p_rules jsonb) returns text language plpgsql stable security definer set search_path = '' as $$
declare lim int := public.vi_automation_limit(p_ws); act int := public.vi_active_automations(p_enabled, p_rules);
begin
  if act <= lim then return null; end if;
  return case when lim = 0 then format('O plano atual não libera automações ativas (você marcou %s). Fale com a Vortan.', act)
    else format('O plano permite %s automação(ões) ativa(s) e você marcou %s. Reduza as situações em Automático.', lim, act) end;
end $$;

-- Salvar configurações: valida o limite NO BANCO. Regras ausentes no pedido mantêm o valor atual (nunca ficam sem regra).
create or replace function public.vi_save_settings(p_ws uuid, p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare k text; r jsonb; en boolean; why text;
begin
  perform public.vi_require_member(p_ws);
  perform public.vi_settings_row(p_ws);
  r := coalesce(p->'rules', '{}'::jsonb);
  if jsonb_typeof(r) <> 'object' then raise exception 'Regra inválida.'; end if;
  for k in select jsonb_object_keys(r) loop
    if k not in ('reativacao','orcamento','acompanhamento','reclamacao','promocional') or r->>k not in ('aprovacao','automatico','desligado') then raise exception 'Regra inválida.'; end if;
  end loop;
  r := '{"reativacao":"aprovacao","orcamento":"aprovacao","acompanhamento":"aprovacao","reclamacao":"aprovacao","promocional":"aprovacao"}'::jsonb
    || (select rules from public.intelligence_settings where workspace_id = p_ws) || r || '{"reclamacao":"aprovacao"}'::jsonb;
  en := (p->>'automation_enabled')::boolean;
  if en is null then raise exception 'Informe se a automação está ligada.'; end if;
  why := public.vi_automation_violation(p_ws, en, r);
  if why is not null then raise exception '%', why; end if;
  update public.intelligence_settings set
    automation_enabled = en, rules = r,
    inactive_days = (p->>'inactive_days')::int, quote_wait_days = (p->>'quote_wait_days')::int,
    min_days_between = (p->>'min_days_between')::int, max_per_contact_30d = (p->>'max_per_contact_30d')::int,
    daily_limit = (p->>'daily_limit')::int, send_start_hour = (p->>'send_start_hour')::int, send_end_hour = (p->>'send_end_hour')::int,
    wa_templates = coalesce(p->'wa_templates','{}'), updated_by = auth.uid(), updated_at = now()
  where workspace_id = p_ws;
  perform public.vi_log(p_ws, null, 'configuracoes', p);
end $$;

-- Envio automático: recusa quando a empresa está acima do limite do plano (ex.: o Admin reduziu o limite depois).
create or replace function public.vi_enqueue_auto(p_ws uuid, p_client_id bigint, p_client_name text, p_phone text, p_category text, p_body text, p_dedupe_key text, p_quote_id bigint) returns uuid language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages; s public.intelligence_settings; why text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));
  s := public.vi_settings_row(p_ws);
  if not s.automation_enabled or coalesce(s.rules->>p_category,'') <> 'automatico' then raise exception 'Envio automático não autorizado.'; end if;
  why := public.vi_automation_violation(p_ws, s.automation_enabled, s.rules);
  if why is not null then raise exception '%', why; end if;
  if exists (select 1 from public.intelligence_messages where workspace_id = p_ws and dedupe_key = p_dedupe_key and status <> 'cancelada') then raise exception 'Duplicada.'; end if;
  insert into public.intelligence_messages (workspace_id, client_id, client_name, phone_key, quote_id, category, body, dedupe_key, status, origin, channel)
    values (p_ws, p_client_id, p_client_name, public.vi_phone_key(p_phone), p_quote_id, p_category, p_body, p_dedupe_key, 'pendente', 'automatico', 'api') returning * into m;
  why := public.vi_block_reason(m, true);
  if why is not null then raise exception '%', why; end if;  -- desfaz o insert
  update public.intelligence_messages set status = 'na_fila' where id = m.id;
  insert into public.intelligence_queue (workspace_id, message_id) values (p_ws, m.id);
  perform public.vi_log(p_ws, m.id, 'enfileirada_automaticamente');
  return m.id;
end $$;

-- Fila: igual à versão de 20261213000000, com duas correções na checagem do envio automático:
--  (a) regra ausente em s.rules não libera mais o envio (antes: null <> 'automatico' = null = não bloqueava);
--  (b) o limite de automações ativas do plano é revalidado no momento real do envio.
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
    if m.origin = 'automatico' then
      if not s.automation_enabled or coalesce(s.rules->>m.category, '') <> 'automatico' then why := 'Automação desativada.';
      else why := coalesce(why, public.vi_automation_violation(q.workspace_id, s.automation_enabled, s.rules)); end if;
    end if;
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

-- Empresa: o saldo de créditos ganha o uso do limite de automações (sem custos nem preços).
create or replace function public.vi_usage_summary(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_member(p_ws);
  return jsonb_build_object('ai', public.vi_balance(p_ws, 'ai'), 'whatsapp', public.vi_balance(p_ws, 'whatsapp'),
    'automations', jsonb_build_object('limit', public.vi_automation_limit(p_ws),
      'active', coalesce((select public.vi_active_automations(s.automation_enabled, s.rules) from public.intelligence_settings s where s.workspace_id = p_ws), 0)));
end $$;

-- ---------- 4. Administração Vortan ----------
-- Visão geral: igual à anterior, com a situação de automações de cada empresa.
create or replace function public.vi_admin_overview() returns jsonb language plpgsql security definer set search_path = '' as $$
declare m date := date_trunc('month', public.vi_today())::date;
begin
  perform public.vi_require_admin();
  return jsonb_build_object(
    'plans', (select jsonb_agg(to_jsonb(p) order by p.ai_monthly) from public.billing_plans p),
    'rates', (select jsonb_object_agg(resource, unit_cost) from public.billing_rates),
    'companies', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', w.id, 'name', d.data->>'company', 'account', to_jsonb(a),
        'ai', public.vi_balance(w.id, 'ai'), 'whatsapp', public.vi_balance(w.id, 'whatsapp'),
        'automations', jsonb_build_object('limit', public.vi_automation_limit(w.id),
          'active', coalesce((select public.vi_active_automations(s.automation_enabled, s.rules) from public.intelligence_settings s where s.workspace_id = w.id), 0)),
        'cost', (select coalesce(sum(unit_cost), 0) from public.billing_usage u where u.workspace_id = w.id and u.month = m and u.state = 'confirmado')
      ) order by d.data->>'company'), '[]'::jsonb)
      from public.workspaces w left join public.workspace_data d on d.workspace_id = w.id left join public.billing_accounts a on a.workspace_id = w.id));
end $$;

-- Histórico: igual ao anterior, com os recebimentos lançados.
create or replace function public.vi_admin_history(p_ws uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  return jsonb_build_object(
    'months', (select coalesce(jsonb_agg(x order by x.month desc, x.resource), '[]'::jsonb) from (select month, resource, count(*) as units, sum(unit_cost) as cost from public.billing_usage where workspace_id = p_ws and state = 'confirmado' group by month, resource) x),
    'usage', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select id, resource, state, from_extra, unit_cost, created_at from public.billing_usage where workspace_id = p_ws order by created_at desc limit 100) x),
    'grants', (select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]'::jsonb) from public.billing_grants g where g.workspace_id = p_ws),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'month', x.month, 'amount', x.amount, 'received_on', x.received_on, 'note', x.note, 'created_at', x.created_at) order by x.created_at desc), '[]'::jsonb) from public.billing_payments x where x.workspace_id = p_ws));
end $$;

-- Plano: acrescenta limite de automações e preço. Limite nulo mantém o atual; preço nulo limpa o preço. A assinatura antiga é substituída.
drop function public.vi_admin_save_plan(text, int, int, int, int);
create function public.vi_admin_save_plan(p_id text, p_ai_monthly int, p_wa_monthly int, p_ai_daily int, p_wa_daily int, p_automations_max int default null, p_monthly_price numeric default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.vi_require_admin();
  if p_monthly_price is not null and p_monthly_price <> round(p_monthly_price, 2) then raise exception 'O preço aceita no máximo 2 casas decimais.'; end if;
  update public.billing_plans set ai_monthly = p_ai_monthly, wa_monthly = p_wa_monthly, ai_daily = p_ai_daily, wa_daily = p_wa_daily,
    automations_max = coalesce(p_automations_max, automations_max), monthly_price = p_monthly_price where id = p_id;
  if not found then raise exception 'Plano não encontrado.'; end if;
  perform public.vi_admin_log(null, 'plano', jsonb_build_object('plano', p_id, 'limites', jsonb_build_array(p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily),
    'automacoes', p_automations_max, 'preco', p_monthly_price));
end $$;

-- Receita e margem por empresa em um mês (atual ou anterior).
--  ESTIMADO  = preço mensal do plano ATUAL (nulo se o plano não tem preço) e custo por unidade cadastrado × consumo confirmado.
--  RECEBIDO  = soma dos recebimentos lançados em billing_payments para a competência. Nunca é derivado do preço do plano.
create function public.vi_admin_finance(p_month date default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur date := date_trunc('month', public.vi_today())::date; m date;
begin
  perform public.vi_require_admin();
  m := date_trunc('month', coalesce(p_month, cur))::date;
  if m > cur then raise exception 'Escolha o mês atual ou um mês anterior.'; end if;
  return (
    with rows as (
      select w.id, d.data->>'company' as name, a.plan_id, p.name as plan_name, p.monthly_price,
        (select coalesce(sum(u.unit_cost), 0) from public.billing_usage u where u.workspace_id = w.id and u.month = m and u.state = 'confirmado') as cost,
        (select coalesce(sum(x.amount), 0) from public.billing_payments x where x.workspace_id = w.id and x.month = m) as received
      from public.workspaces w
      left join public.workspace_data d on d.workspace_id = w.id
      left join public.billing_accounts a on a.workspace_id = w.id
      left join public.billing_plans p on p.id = a.plan_id
    )
    select jsonb_build_object('month', m,
      'companies', coalesce((select jsonb_agg(jsonb_build_object(
          'id', r.id, 'name', r.name, 'plan_id', r.plan_id, 'plan', r.plan_name,
          'estimated_revenue', r.monthly_price, 'estimated_cost', r.cost,
          'estimated_margin', case when r.monthly_price is not null then r.monthly_price - r.cost end,
          'received', r.received, 'received_margin', r.received - r.cost) order by r.name) from rows r), '[]'::jsonb),
      'totals', jsonb_build_object(
        'estimated_revenue', (select coalesce(sum(monthly_price), 0) from rows),
        'estimated_cost', (select coalesce(sum(cost), 0) from rows),
        'estimated_margin', (select coalesce(sum(monthly_price - cost), 0) from rows where monthly_price is not null),
        'companies_without_price', (select count(*) from rows where monthly_price is null),
        'received', (select coalesce(sum(received), 0) from rows),
        'received_margin', (select coalesce(sum(received - cost), 0) from rows))));
end $$;

-- Lançamento manual de um recebimento. Idempotente por p_request: repetir o mesmo pedido não lança duas vezes.
create function public.vi_admin_record_payment(p_ws uuid, p_month date, p_amount numeric, p_received_on date, p_note text, p_request uuid) returns void language plpgsql security definer set search_path = '' as $$
declare m date; n int; today date := public.vi_today();
begin
  perform public.vi_require_admin();
  if p_request is null then raise exception 'Pedido sem identificador.'; end if;
  if not exists (select 1 from public.workspaces where id = p_ws) then raise exception 'Empresa não encontrada.'; end if;
  m := date_trunc('month', p_month)::date;
  if m is null or m > date_trunc('month', today)::date then raise exception 'Competência inválida.'; end if;
  if p_amount is null or p_amount = 0 or p_amount <> round(p_amount, 2) then raise exception 'Informe um valor diferente de zero, com até 2 casas decimais.'; end if;
  if p_amount < 0 and length(btrim(coalesce(p_note, ''))) = 0 then raise exception 'Ajustes negativos exigem uma observação.'; end if;
  if coalesce(p_received_on, today) > today then raise exception 'A data do recebimento não pode ser futura.'; end if;
  insert into public.billing_payments (workspace_id, month, amount, received_on, note, request_id, recorded_by)
    values (p_ws, m, p_amount, coalesce(p_received_on, today), nullif(btrim(p_note), ''), p_request, auth.uid())
    on conflict (request_id) do nothing;
  get diagnostics n = row_count;
  if n = 0 then return; end if;
  perform public.vi_admin_log(p_ws, 'recebimento', jsonb_build_object('mes', m, 'valor', p_amount, 'recebido_em', coalesce(p_received_on, today)));
end $$;

-- ---------- 5. Permissões das funções novas ----------
-- As funções substituídas com "create or replace" mantêm as permissões que já tinham.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('vi_automation_limit','vi_active_automations','vi_automation_violation','vi_admin_save_plan','vi_admin_finance','vi_admin_record_payment') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('vi_admin_save_plan','vi_admin_finance','vi_admin_record_payment') then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;

commit;
