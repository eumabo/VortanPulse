-- Corrige a liquidação quando o consumo real excede a reserva.
-- O saldo calculado excluindo a própria reserva já inclui os créditos reservados;
-- não se deve somar a reserva novamente ao saldo disponível.
begin;

create or replace function public.vi_ai_settle(
  p_id uuid,
  p_credits bigint,
  p_model text,
  p_in int,
  p_cached int,
  p_cache_write int,
  p_out int,
  p_cost_usd numeric,
  p_cost_brl numeric,
  p_usd_brl numeric
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  u public.billing_usage;
  b jsonb;
  w uuid;
  total bigint;
  ex bigint;
  monthly bigint;
begin
  if p_credits is null or p_credits < 0 or p_cost_brl is null or p_cost_brl < 0 then
    raise exception 'Liquidação inválida.';
  end if;
  select workspace_id into w from public.billing_usage where id = p_id and resource = 'ai';
  if w is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text, 0));
  select * into u from public.billing_usage where id = p_id for update;
  if u.state <> 'reservado' then return false; end if;

  b := public.vi_ai_balance(w, p_id);
  total := p_credits;
  monthly := u.credits - u.extra_credits;
  ex := greatest(total - monthly, 0);

  if total > u.credits then
    total := least(total, greatest((b->>'available')::bigint, u.credits));
    if p_credits > total then
      update public.billing_accounts set suspended = true, updated_at = now() where workspace_id = w;
      insert into public.billing_audit (workspace_id, action, details)
      values (w, 'estouro_custo_ia_suspensao',
        jsonb_build_object('consumo', p_id, 'calculado', p_credits, 'saldo_cobravel', total, 'reservado', u.credits));
    else
      insert into public.billing_audit (workspace_id, action, details)
      values (w, 'custo_acima_reserva_cobrado',
        jsonb_build_object('consumo', p_id, 'calculado', p_credits, 'cobrado', total, 'reservado', u.credits));
    end if;
  end if;

  monthly := least(total, greatest((b->>'month_limit')::bigint - (b->>'month_used')::bigint, 0));
  ex := greatest(total - monthly, 0);
  update public.billing_usage
  set state = case when p_credits = 0 then 'estornado' else 'confirmado' end,
      credits = total,
      extra_credits = ex,
      from_extra = ex > 0,
      provider = 'openai',
      model = p_model,
      input_tokens = p_in,
      cached_tokens = p_cached,
      cache_write_tokens = p_cache_write,
      output_tokens = p_out,
      cost_usd = p_cost_usd,
      unit_cost = p_cost_brl,
      usd_brl = p_usd_brl,
      settled_at = now()
  where id = p_id;
  return true;
end $$;

commit;
