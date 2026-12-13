-- Compatibilidade: chamadas antigas de vi_admin_save_plan com 5 argumentos
-- devem atualizar apenas os limites e preservar preço/limite de automações.
begin;

drop function public.vi_admin_save_plan(text,integer,integer,integer,integer,integer,numeric);

create function public.vi_admin_save_plan(
  p_id text,
  p_ai_monthly int,
  p_wa_monthly int,
  p_ai_daily int,
  p_wa_daily int,
  p_automations_max int,
  p_monthly_price numeric
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.vi_require_admin();
  if p_monthly_price is not null and p_monthly_price <> round(p_monthly_price, 2) then
    raise exception 'O preço aceita no máximo 2 casas decimais.';
  end if;
  update public.billing_plans
  set ai_monthly = p_ai_monthly,
      wa_monthly = p_wa_monthly,
      ai_daily = p_ai_daily,
      wa_daily = p_wa_daily,
      automations_max = coalesce(p_automations_max, automations_max),
      monthly_price = p_monthly_price
  where id = p_id;
  if not found then raise exception 'Plano não encontrado.'; end if;
  perform public.vi_admin_log(null, 'plano', jsonb_build_object(
    'plano', p_id,
    'limites', jsonb_build_array(p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily),
    'automacoes', p_automations_max,
    'preco', p_monthly_price
  ));
end $$;

-- Assinatura antiga: preserva monthly_price e automations_max.
create function public.vi_admin_save_plan(
  p_id text,
  p_ai_monthly int,
  p_wa_monthly int,
  p_ai_daily int,
  p_wa_daily int
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.vi_require_admin();
  update public.billing_plans
  set ai_monthly = p_ai_monthly,
      wa_monthly = p_wa_monthly,
      ai_daily = p_ai_daily,
      wa_daily = p_wa_daily
  where id = p_id;
  if not found then raise exception 'Plano não encontrado.'; end if;
  perform public.vi_admin_log(null, 'plano_compatibilidade_app_antigo',
    jsonb_build_object('plano', p_id, 'limites', jsonb_build_array(p_ai_monthly, p_wa_monthly, p_ai_daily, p_wa_daily)));
end $$;

revoke all on function public.vi_admin_save_plan(text,integer,integer,integer,integer) from public, anon, authenticated;
grant execute on function public.vi_admin_save_plan(text,integer,integer,integer,integer) to authenticated;
revoke all on function public.vi_admin_save_plan(text,integer,integer,integer,integer,integer,numeric) from public, anon, authenticated;
grant execute on function public.vi_admin_save_plan(text,integer,integer,integer,integer,integer,numeric) to authenticated;

commit;
