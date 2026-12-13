-- Vortan Intelligence. Aplicar depois das migrações base do Pulse (workspaces, workspace_members, workspace_data).
-- Leitura: RLS por empresa. Escrita: somente pelas funções abaixo (nenhum INSERT/UPDATE/DELETE direto).
begin;

create table public.intelligence_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  automation_enabled boolean not null default false,
  rules jsonb not null default '{"reativacao":"aprovacao","orcamento":"aprovacao","acompanhamento":"aprovacao","reclamacao":"aprovacao","promocional":"aprovacao"}',
  inactive_days int not null default 30 check (inactive_days between 1 and 730),
  quote_wait_days int not null default 3 check (quote_wait_days between 1 and 90),
  min_days_between int not null default 7 check (min_days_between between 1 and 365),
  max_per_contact_30d int not null default 3 check (max_per_contact_30d between 1 and 30),
  daily_limit int not null default 30 check (daily_limit between 1 and 1000),
  send_start_hour int not null default 9 check (send_start_hour between 0 and 23),
  send_end_hour int not null default 18 check (send_end_hour between 1 and 24),
  timezone text not null default 'America/Sao_Paulo',
  wa_templates jsonb not null default '{}',
  updated_by uuid, updated_at timestamptz not null default now()
);

create table public.intelligence_contacts (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  phone_key text not null check (length(phone_key) between 10 and 15),
  client_id bigint,  -- id do cliente no JSON do workspace (não há FK possível)
  marketing_consent text not null default 'desconhecido' check (marketing_consent in ('desconhecido','concedido','revogado')),
  consent_source text, consent_at timestamptz,
  blocked boolean not null default false, blocked_reason text, blocked_at timestamptz,
  complaint_open boolean not null default false,
  last_inbound_at timestamptz, updated_by uuid, updated_at timestamptz not null default now(),
  primary key (workspace_id, phone_key)
);

create table public.intelligence_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  client_id bigint not null, client_name text not null, phone_key text not null, quote_id bigint,
  category text not null check (category in ('reativacao','orcamento','acompanhamento','reclamacao','promocional')),
  body text not null check (length(btrim(body)) between 1 and 1000),
  status text not null default 'pendente' check (status in ('pendente','aprovada','na_fila','enviando','enviada','entregue','lida','falhou','rejeitada','cancelada')),
  origin text not null default 'usuario' check (origin in ('usuario','automatico')),
  generator text not null default 'modelo' check (generator in ('modelo','ia','manual')),
  channel text check (channel in ('manual','api')),
  dedupe_key text not null,
  outcome text check (outcome in ('respondeu','recuperado','sem_interesse')),
  error text, provider_message_id text,
  created_by uuid, created_at timestamptz not null default now(),
  approved_by uuid, approved_at timestamptz,
  rejected_by uuid, rejected_at timestamptz,
  sent_by uuid, sent_at timestamptz,
  replied_at timestamptz, updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index intelligence_messages_dedupe on public.intelligence_messages (workspace_id, dedupe_key) where status <> 'cancelada';
create index intelligence_messages_recent on public.intelligence_messages (workspace_id, created_at desc);
create index intelligence_messages_phone on public.intelligence_messages (workspace_id, phone_key);
create unique index intelligence_messages_provider on public.intelligence_messages (provider_message_id) where provider_message_id is not null;

create table public.intelligence_queue (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  message_id uuid not null unique,
  state text not null default 'pendente' check (state in ('pendente','processando','concluido','falhou','cancelado')),
  attempts int not null default 0, max_attempts int not null default 3,
  run_after timestamptz not null default now(), locked_at timestamptz, last_error text,
  foreign key (workspace_id, message_id) references public.intelligence_messages (workspace_id, id) on delete cascade
);
create index intelligence_queue_due on public.intelligence_queue (run_after) where state = 'pendente';

create table public.intelligence_interactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid, phone_key text not null, body text not null,
  source text not null check (source in ('manual','whatsapp')),
  is_complaint boolean not null default false, is_opt_out boolean not null default false,
  provider_message_id text unique, created_by uuid, created_at timestamptz not null default now(),
  foreign key (workspace_id, message_id) references public.intelligence_messages (workspace_id, id)
);

create table public.intelligence_audit (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid, action text not null, actor uuid, details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- Número do WhatsApp de cada empresa. Só o administrador (service_role / SQL Editor) grava,
-- para que uma empresa nunca possa apontar para o número de outra. Tokens ficam nos segredos das funções.
create table public.intelligence_channels (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  phone_number_id text not null unique, enabled boolean not null default false
);

do $$ declare t text; begin
  foreach t in array array['settings','contacts','messages','queue','interactions','audit','channels'] loop
    execute format('alter table public.intelligence_%s enable row level security', t);
    execute format('revoke all on public.intelligence_%s from public, anon, authenticated', t);
    execute format('grant all on public.intelligence_%s to service_role', t);
    if t <> 'queue' then
      execute format('grant select on public.intelligence_%s to authenticated', t);
      execute format('create policy member_read on public.intelligence_%s for select to authenticated using (exists (select 1 from public.workspace_members m where m.workspace_id = intelligence_%s.workspace_id and m.user_id = auth.uid()))', t, t);
    end if;
  end loop;
end $$;

-- ---------- auxiliares internos ----------
create function public.vi_phone_key(p text) returns text language sql immutable set search_path = '' as $$
  select case when d like '55%' and length(d) in (12,13) then substr(d,3) else d end
  from (select regexp_replace(coalesce(p,''), '\D', '', 'g') as d) x $$;

create function public.vi_require_member(p_ws uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.workspace_members m where m.workspace_id = p_ws and m.user_id = auth.uid())
  then raise exception 'Sem acesso a esta empresa.' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));  -- serializa limites e duplicidade por empresa
end $$;

create function public.vi_log(p_ws uuid, p_msg uuid, p_action text, p_details jsonb default '{}') returns void language sql security definer set search_path = '' as $$
  insert into public.intelligence_audit (workspace_id, message_id, action, actor, details) values (p_ws, p_msg, p_action, auth.uid(), p_details) $$;

create function public.vi_settings_row(p_ws uuid) returns public.intelligence_settings language plpgsql security definer set search_path = '' as $$
declare s public.intelligence_settings;
begin
  insert into public.intelligence_settings (workspace_id) values (p_ws) on conflict do nothing;
  select * into s from public.intelligence_settings where workspace_id = p_ws;
  return s;
end $$;

-- Motivo para NÃO enviar (null = liberado).
create function public.vi_block_reason(m public.intelligence_messages, p_auto boolean) returns text language plpgsql security definer set search_path = '' as $$
declare s public.intelligence_settings; c public.intelligence_contacts; n int;
begin
  s := public.vi_settings_row(m.workspace_id);
  select * into c from public.intelligence_contacts where workspace_id = m.workspace_id and phone_key = m.phone_key;
  if coalesce(c.blocked, false) and (p_auto or m.category <> 'reclamacao') then return 'Contato na lista de bloqueio.'; end if;
  if (p_auto or m.category in ('reativacao','promocional')) and coalesce(c.marketing_consent,'desconhecido') <> 'concedido'
    then return 'Sem consentimento registrado para este contato.'; end if;
  if p_auto and (m.category = 'reclamacao' or coalesce(c.complaint_open, false)) then return 'Reclamação exige aprovação.'; end if;
  if m.category = 'reclamacao' then return null; end if;
  select count(*) filter (where coalesce(x.sent_at, x.approved_at, x.created_at) > now() - make_interval(days => s.min_days_between)) into n
    from public.intelligence_messages x where x.workspace_id = m.workspace_id and x.phone_key = m.phone_key and x.id <> m.id
    and x.status in ('aprovada','na_fila','enviando','enviada','entregue','lida');
  if n > 0 then return 'Intervalo mínimo entre mensagens ainda não cumprido.'; end if;
  select count(*) into n from public.intelligence_messages x where x.workspace_id = m.workspace_id and x.phone_key = m.phone_key and x.id <> m.id
    and x.status in ('aprovada','na_fila','enviando','enviada','entregue','lida') and coalesce(x.sent_at, x.approved_at, x.created_at) > now() - interval '30 days';
  if n >= s.max_per_contact_30d then return 'Limite de mensagens para este contato nos últimos 30 dias.'; end if;
  select count(*) into n from public.intelligence_messages x where x.workspace_id = m.workspace_id and x.id <> m.id
    and (x.status in ('na_fila','enviando') or (x.status = 'aprovada' and (x.approved_at at time zone s.timezone)::date = (now() at time zone s.timezone)::date)
      or (x.sent_at at time zone s.timezone)::date = (now() at time zone s.timezone)::date);
  if n >= s.daily_limit then return 'Limite diário da empresa atingido.'; end if;
  return null;
end $$;

create function public.vi_lock_message(p_id uuid, p_allowed text[]) returns public.intelligence_messages language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  select * into m from public.intelligence_messages where id = p_id;
  if m.id is null then raise exception 'Mensagem não encontrada.'; end if;
  perform public.vi_require_member(m.workspace_id);
  select * into m from public.intelligence_messages where id = p_id for update;
  if not (m.status = any(p_allowed)) then raise exception 'Ação não permitida para o status atual.'; end if;
  return m;
end $$;

create function public.vi_cancel_contact(p_ws uuid, p_phone text) returns void language sql security definer set search_path = '' as $$
  update public.intelligence_queue q set state = 'cancelado' from public.intelligence_messages m
    where q.message_id = m.id and m.workspace_id = p_ws and m.phone_key = p_phone and m.status = 'na_fila';
  update public.intelligence_messages set status = 'cancelada', updated_at = now()
    where workspace_id = p_ws and phone_key = p_phone and status in ('pendente','aprovada','na_fila') $$;

-- ---------- funções do usuário ----------
create function public.vi_save_settings(p_ws uuid, p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare k text; r jsonb;
begin
  perform public.vi_require_member(p_ws);
  perform public.vi_settings_row(p_ws);
  r := p->'rules';
  for k in select jsonb_object_keys(r) loop
    if k not in ('reativacao','orcamento','acompanhamento','reclamacao','promocional') or r->>k not in ('aprovacao','automatico','desligado') then raise exception 'Regra inválida.'; end if;
  end loop;
  update public.intelligence_settings set
    automation_enabled = (p->>'automation_enabled')::boolean,
    rules = r || '{"reclamacao":"aprovacao"}'::jsonb,
    inactive_days = (p->>'inactive_days')::int, quote_wait_days = (p->>'quote_wait_days')::int,
    min_days_between = (p->>'min_days_between')::int, max_per_contact_30d = (p->>'max_per_contact_30d')::int,
    daily_limit = (p->>'daily_limit')::int, send_start_hour = (p->>'send_start_hour')::int, send_end_hour = (p->>'send_end_hour')::int,
    wa_templates = coalesce(p->'wa_templates','{}'), updated_by = auth.uid(), updated_at = now()
  where workspace_id = p_ws;
  perform public.vi_log(p_ws, null, 'configuracoes', p);
end $$;

create function public.vi_set_contact(p_ws uuid, p_phone text, p_client_id bigint, p_consent text default null, p_source text default null, p_blocked boolean default null, p_complaint boolean default null) returns void language plpgsql security definer set search_path = '' as $$
declare k text := public.vi_phone_key(p_phone);
begin
  perform public.vi_require_member(p_ws);
  if p_consent = 'concedido' and coalesce(btrim(p_source),'') = '' then raise exception 'Informe como o consentimento foi obtido.'; end if;
  insert into public.intelligence_contacts (workspace_id, phone_key, client_id) values (p_ws, k, p_client_id) on conflict do nothing;
  update public.intelligence_contacts set client_id = p_client_id,
    marketing_consent = coalesce(p_consent, marketing_consent),
    consent_source = case when p_consent is null then consent_source else p_source end,
    consent_at = case when p_consent is null then consent_at else now() end,
    blocked = coalesce(p_blocked, blocked),
    blocked_at = case when p_blocked then now() when p_blocked = false then null else blocked_at end,
    blocked_reason = case when p_blocked then p_source when p_blocked = false then null else blocked_reason end,
    complaint_open = coalesce(p_complaint, complaint_open), updated_by = auth.uid(), updated_at = now()
  where workspace_id = p_ws and phone_key = k;
  if p_blocked or p_consent = 'revogado' then perform public.vi_cancel_contact(p_ws, k); end if;
  perform public.vi_log(p_ws, null, 'contato', jsonb_build_object('phone_key',k,'consent',p_consent,'blocked',p_blocked,'complaint',p_complaint,'source',p_source));
end $$;

create function public.vi_create_message(p_ws uuid, p_client_id bigint, p_client_name text, p_phone text, p_category text, p_body text, p_dedupe_key text, p_quote_id bigint default null, p_generator text default 'modelo') returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid; k text := public.vi_phone_key(p_phone);
begin
  perform public.vi_require_member(p_ws);
  if exists (select 1 from public.intelligence_contacts c where c.workspace_id = p_ws and c.phone_key = k and c.blocked) and p_category <> 'reclamacao'
    then raise exception 'Contato na lista de bloqueio.'; end if;
  insert into public.intelligence_messages (workspace_id, client_id, client_name, phone_key, quote_id, category, body, dedupe_key, generator, created_by)
  values (p_ws, p_client_id, p_client_name, k, p_quote_id, p_category, btrim(p_body), p_dedupe_key, p_generator, auth.uid()) returning id into v;
  perform public.vi_log(p_ws, v, 'criada');
  return v;
end $$;

-- Editar uma mensagem aprovada exige nova aprovação.
create function public.vi_edit_message(p_id uuid, p_body text) returns void language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  m := public.vi_lock_message(p_id, array['pendente','aprovada','falhou']);
  update public.intelligence_messages set body = btrim(p_body), generator = 'manual', status = 'pendente', approved_by = null, approved_at = null, updated_at = now() where id = p_id;
  perform public.vi_log(m.workspace_id, p_id, 'editada', jsonb_build_object('antes', m.body));
end $$;

create function public.vi_approve_message(p_id uuid) returns text language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages; why text; api boolean;
begin
  m := public.vi_lock_message(p_id, array['pendente','falhou']);
  why := public.vi_block_reason(m, false);
  if why is not null then raise exception '%', why; end if;
  select exists (select 1 from public.intelligence_channels where workspace_id = m.workspace_id and enabled) into api;
  update public.intelligence_messages set status = case when api then 'na_fila' else 'aprovada' end, channel = case when api then 'api' else 'manual' end,
    approved_by = auth.uid(), approved_at = now(), error = null, updated_at = now() where id = p_id;
  if api then
    insert into public.intelligence_queue (workspace_id, message_id) values (m.workspace_id, p_id)
    on conflict (message_id) do update set state = 'pendente', attempts = 0, run_after = now(), last_error = null;
  end if;
  perform public.vi_log(m.workspace_id, p_id, 'aprovada');
  return case when api then 'na_fila' else 'aprovada' end;
end $$;

create function public.vi_reject_message(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  m := public.vi_lock_message(p_id, array['pendente','aprovada','na_fila','falhou']);
  update public.intelligence_queue set state = 'cancelado' where message_id = p_id;
  update public.intelligence_messages set status = 'rejeitada', rejected_by = auth.uid(), rejected_at = now(), updated_at = now() where id = p_id;
  perform public.vi_log(m.workspace_id, p_id, 'rejeitada');
end $$;

create function public.vi_confirm_manual_send(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  m := public.vi_lock_message(p_id, array['aprovada']);
  update public.intelligence_messages set status = 'enviada', channel = 'manual', sent_by = auth.uid(), sent_at = now(), updated_at = now() where id = p_id;
  perform public.vi_log(m.workspace_id, p_id, 'envio_manual_confirmado');
end $$;

create function public.vi_record_reply(p_id uuid, p_body text, p_complaint boolean, p_opt_out boolean) returns void language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  m := public.vi_lock_message(p_id, array['enviada','entregue','lida']);
  insert into public.intelligence_interactions (workspace_id, message_id, phone_key, body, source, is_complaint, is_opt_out, created_by)
    values (m.workspace_id, p_id, m.phone_key, p_body, 'manual', p_complaint, p_opt_out, auth.uid());
  update public.intelligence_messages set replied_at = now(), outcome = coalesce(outcome,'respondeu'), updated_at = now() where id = p_id;
  if p_complaint or p_opt_out then
    perform public.vi_set_contact(m.workspace_id, m.phone_key, m.client_id, case when p_opt_out then 'revogado' end, case when p_opt_out then 'Pedido do cliente' end,
      case when p_opt_out then true end, case when p_complaint then true end);
  end if;
  perform public.vi_log(m.workspace_id, p_id, 'resposta_registrada');
end $$;

create function public.vi_set_outcome(p_id uuid, p_outcome text) returns void language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages;
begin
  m := public.vi_lock_message(p_id, array['enviada','entregue','lida']);
  update public.intelligence_messages set outcome = p_outcome, updated_at = now() where id = p_id;
  perform public.vi_log(m.workspace_id, p_id, 'resultado', jsonb_build_object('resultado', p_outcome));
end $$;

-- ---------- funções do backend (somente service_role) ----------
create function public.vi_enqueue_auto(p_ws uuid, p_client_id bigint, p_client_name text, p_phone text, p_category text, p_body text, p_dedupe_key text, p_quote_id bigint) returns uuid language plpgsql security definer set search_path = '' as $$
declare m public.intelligence_messages; s public.intelligence_settings; why text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 0));
  s := public.vi_settings_row(p_ws);
  if not s.automation_enabled or coalesce(s.rules->>p_category,'') <> 'automatico' then raise exception 'Envio automático não autorizado.'; end if;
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

create function public.vi_claim_queue(p_limit int) returns setof jsonb language plpgsql security definer set search_path = '' as $$
declare q public.intelligence_queue; m public.intelligence_messages; s public.intelligence_settings; why text; h int;
begin
  -- Trabalho interrompido: não reenviar sozinho, pois a mensagem pode ter saído.
  with stale as (update public.intelligence_queue set state = 'falhou', last_error = 'Resultado desconhecido' where state = 'processando' and locked_at < now() - interval '10 minutes' returning message_id)
  update public.intelligence_messages set status = 'falhou', error = 'Resultado desconhecido. Confira no WhatsApp antes de reenviar.' where id in (select message_id from stale);
  for q in select * from public.intelligence_queue where state = 'pendente' and run_after <= now() order by run_after limit p_limit for update skip locked loop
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
    update public.intelligence_queue set state = 'processando', locked_at = now(), attempts = attempts + 1 where id = q.id;
    update public.intelligence_messages set status = 'enviando', updated_at = now() where id = m.id;
    return next jsonb_build_object('queue_id', q.id, 'body', m.body, 'phone_key', m.phone_key, 'category', m.category, 'client_name', m.client_name, 'quote_id', m.quote_id,
      'phone_number_id', (select phone_number_id from public.intelligence_channels where workspace_id = q.workspace_id),
      'last_inbound_at', (select last_inbound_at from public.intelligence_contacts where workspace_id = q.workspace_id and phone_key = m.phone_key),
      'wa_template', s.wa_templates->m.category,
      'company', (select data->>'company' from public.workspace_data where workspace_id = q.workspace_id));
  end loop;
end $$;

create function public.vi_complete_job(p_queue_id uuid, p_ok boolean, p_provider_id text, p_error text, p_retryable boolean) returns void language plpgsql security definer set search_path = '' as $$
declare q public.intelligence_queue; again boolean;
begin
  select * into q from public.intelligence_queue where id = p_queue_id and state = 'processando' for update;
  if q.id is null then return; end if;
  again := not p_ok and p_retryable and q.attempts < q.max_attempts;
  update public.intelligence_queue set state = case when p_ok then 'concluido' when again then 'pendente' else 'falhou' end,
    run_after = now() + make_interval(mins => 5 * q.attempts * q.attempts), locked_at = null, last_error = p_error where id = q.id;
  update public.intelligence_messages set status = case when p_ok then 'enviada' when again then 'na_fila' else 'falhou' end,
    sent_at = case when p_ok then now() end, sent_by = case when p_ok then approved_by end,
    provider_message_id = p_provider_id, error = p_error, updated_at = now() where id = q.message_id;
  perform public.vi_log(q.workspace_id, q.message_id, case when p_ok then 'enviada_api' else 'falha_envio' end, jsonb_build_object('erro', p_error, 'tentativa', q.attempts));
end $$;

create function public.vi_inbound(p_phone_number_id text, p_from text, p_body text, p_provider_id text, p_complaint boolean, p_opt_out boolean) returns void language plpgsql security definer set search_path = '' as $$
declare ws uuid; k text := public.vi_phone_key(p_from); mid uuid;
begin
  select workspace_id into ws from public.intelligence_channels where phone_number_id = p_phone_number_id;
  if ws is null then return; end if;
  select id into mid from public.intelligence_messages where workspace_id = ws and phone_key = k and status in ('enviada','entregue','lida') order by sent_at desc limit 1;
  insert into public.intelligence_interactions (workspace_id, message_id, phone_key, body, source, is_complaint, is_opt_out, provider_message_id)
    values (ws, mid, k, p_body, 'whatsapp', p_complaint, p_opt_out, p_provider_id) on conflict (provider_message_id) do nothing;
  if not found then return; end if;
  insert into public.intelligence_contacts (workspace_id, phone_key) values (ws, k) on conflict do nothing;
  update public.intelligence_contacts set last_inbound_at = now(), complaint_open = complaint_open or p_complaint,
    blocked = blocked or p_opt_out, blocked_at = case when p_opt_out then now() else blocked_at end,
    blocked_reason = case when p_opt_out then 'Pedido do cliente' else blocked_reason end,
    marketing_consent = case when p_opt_out then 'revogado' else marketing_consent end, updated_at = now()
    where workspace_id = ws and phone_key = k;
  update public.intelligence_messages set replied_at = now(), outcome = coalesce(outcome,'respondeu') where id = mid;
  if p_opt_out then perform public.vi_cancel_contact(ws, k); end if;
  perform public.vi_log(ws, mid, 'resposta_whatsapp', jsonb_build_object('opt_out', p_opt_out, 'reclamacao', p_complaint));
end $$;

create function public.vi_status_update(p_phone_number_id text, p_provider_id text, p_status text, p_error text) returns void language sql security definer set search_path = '' as $$
  update public.intelligence_messages m set
    status = case when p_status = 'read' then 'lida' when p_status = 'delivered' and m.status <> 'lida' then 'entregue' when p_status = 'failed' and m.status = 'enviada' then 'falhou' else m.status end,
    error = coalesce(p_error, m.error), updated_at = now()
  from public.intelligence_channels c where c.phone_number_id = p_phone_number_id and m.workspace_id = c.workspace_id and m.provider_message_id = p_provider_id $$;

-- Permissões: nada é público; cada função é liberada só para quem precisa.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'vi\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('vi_save_settings','vi_set_contact','vi_create_message','vi_edit_message','vi_approve_message','vi_reject_message','vi_confirm_manual_send','vi_record_reply','vi_set_outcome')
      then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('vi_enqueue_auto','vi_claim_queue','vi_complete_job','vi_inbound','vi_status_update')
      then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;

commit;
