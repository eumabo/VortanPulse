#!/usr/bin/env bash
# Concorrência REAL do controle de créditos: várias sessões simultâneas disputam o mesmo saldo.
# ATENÇÃO: grava no banco (com limpeza ao final). Use SOMENTE em projeto de HOMOLOGAÇÃO.
# Uso: I_UNDERSTAND_THIS_WRITES=yes DATABASE_URL='postgresql://...' WS_ID='<uuid de uma empresa de teste>' bash supabase/tests/billing_concurrency.sh
# Requer psql. Só toca em billing_accounts dessa empresa (restaurada no fim) e em consumo com referência 'conc-%' (apagado no fim).
set -u
[ "${I_UNDERSTAND_THIS_WRITES:-}" = yes ] || { echo "Defina I_UNDERSTAND_THIS_WRITES=yes (este teste grava no banco)."; exit 2; }
: "${DATABASE_URL:?defina DATABASE_URL}"; : "${WS_ID:?defina WS_ID}"
Q() { psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
N=12; LIMIT=3; fail=0
Q -c "select 1 from public.workspaces where id = '$WS_ID'" | grep -q 1 || { echo "Empresa não encontrada."; exit 2; }
UID_=$(Q -c "select user_id from public.workspace_members where workspace_id = '$WS_ID' limit 1"); [ -n "$UID_" ] || { echo "Empresa sem membro."; exit 2; }
SAVED=$(Q -c "select coalesce((select to_jsonb(a)::text from public.billing_accounts a where workspace_id = '$WS_ID'), '')")
cleanup() {
  Q -c "delete from public.billing_usage where workspace_id = '$WS_ID' and ref_key like 'conc-%'" >/dev/null
  if [ -n "$SAVED" ]; then Q -c "delete from public.billing_accounts where workspace_id = '$WS_ID'; insert into public.billing_accounts select * from jsonb_populate_record(null::public.billing_accounts, \$j\$$SAVED\$j\$::jsonb)" >/dev/null
  else Q -c "delete from public.billing_accounts where workspace_id = '$WS_ID'" >/dev/null; fi
}
trap cleanup EXIT
Q -c "delete from public.billing_usage where workspace_id = '$WS_ID' and ref_key like 'conc-%'" >/dev/null
EXTRA=$(Q -c "select public.vi_balance('$WS_ID','ai')->>'extra'"); [ "$EXTRA" = 0 ] || { echo "A empresa tem créditos extras ($EXTRA): use outra empresa de teste."; exit 2; }
MU=$(Q -c "select public.vi_balance('$WS_ID','ai')->>'month_used'"); DU=$(Q -c "select public.vi_balance('$WS_ID','ai')->>'day_used'")
Q -c "insert into public.billing_accounts (workspace_id, plan_id, ai_monthly, ai_daily, wa_monthly, wa_daily) values ('$WS_ID','profissional',$((MU+LIMIT)),$((DU+100)),1,1)
      on conflict (workspace_id) do update set plan_id='profissional', suspended=false, ai_monthly=excluded.ai_monthly, ai_daily=excluded.ai_daily" >/dev/null

# 1) N sessões disputam LIMIT créditos: exatamente LIMIT podem passar.
for i in $(seq 1 $N); do ( Q -c "select public.vi_ai_reserve('$WS_ID', '$UID_', 'conc-$i', 1, 0)" >/dev/null 2>&1 && echo ok || echo no ) > /tmp/conc.$i & done; wait
OK=$(cat /tmp/conc.* | grep -c ok); rm -f /tmp/conc.*
USED=$(Q -c "select count(*) from public.billing_usage where workspace_id = '$WS_ID' and ref_key like 'conc-%' and state <> 'estornado'")
echo "Disputa pelo saldo: $OK de $N passaram (esperado $LIMIT); reservas gravadas: $USED"
[ "$OK" = "$LIMIT" ] && [ "$USED" = "$LIMIT" ] || { echo "FALHA: passou do limite sob concorrência"; fail=1; }

# 2) a mesma referência enviada por N sessões ao mesmo tempo cobra uma vez só.
Q -c "update public.billing_accounts set ai_monthly = ai_monthly + 50 where workspace_id = '$WS_ID'" >/dev/null
for i in $(seq 1 $N); do ( Q -c "select public.vi_ai_reserve('$WS_ID', '$UID_', 'conc-dup', 1, 0)" >/dev/null 2>&1 && echo ok || echo no ) > /tmp/conc.$i & done; wait
OK=$(cat /tmp/conc.* | grep -c ok); rm -f /tmp/conc.*
echo "Mesma referência: $OK de $N foram aceitas (esperado 1)"
[ "$OK" = 1 ] || { echo "FALHA: consumo duplicado sob concorrência"; fail=1; }
[ $fail = 0 ] && echo "CONCORRÊNCIA OK" || exit 1
