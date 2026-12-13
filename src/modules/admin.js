// Painel exclusivo da Vortan. A tela só aparece para administradores; quem protege de fato são as funções do banco.
import { store } from '../lib/store.js';
import { esc, money } from '../lib/util.js';
import { empty, field, selectField, openModal, confirmAction } from '../lib/ui.js';
import { call } from '../intelligence/api.js';

let admin = false, data = null, fin = null, finMonth = '', generation = 0;
export const isAdmin = () => admin;
export function resetAdmin() { admin = false; data = null; fin = null; finMonth = ''; generation++; }
export async function checkAdmin() {
  const mine = generation;
  try { const r = await store.supabase.rpc('vi_is_platform_admin'); if (mine === generation) admin = r.data === true; } catch { /* sem migração */ }
  return admin;
}
export async function loadAdmin() {
  const mine = generation, r = await store.supabase.rpc('vi_admin_overview');
  if (mine !== generation) return;
  if (r.error) { store.toast(r.error.message); return; }
  data = r.data; await loadFinance(mine); if (location.hash === '#admin') store.render();
}
// Receita e margem do mês escolhido. Se a migração ainda não foi aplicada, o restante do painel continua funcionando.
async function loadFinance(mine = generation) {
  const r = await store.supabase.rpc('vi_admin_finance', finMonth ? { p_month: `${finMonth}-01` } : {});
  if (mine !== generation) return;
  fin = r.error || !r.data ? null : r.data;
  if (fin && !finMonth) finMonth = String(fin.month).slice(0, 7);
}

const FIELDS = [['ai_monthly', 'Créditos IA/mês'], ['wa_monthly', 'WhatsApp/mês'], ['ai_daily', 'IA/dia'], ['wa_daily', 'WhatsApp/dia']];
const num = v => String(v).trim() === '' ? null : Number(v);
const valid = v => v === null || (Number.isInteger(v) && v >= 0);
const PLAN_FIELDS = [...FIELDS, ['automations_max', 'Automações ativas']];
const brl = v => v === null || v === undefined ? '—' : money(Number(v));
const automations = c => c.automations ? ` · aut. ${c.automations.active}/${c.automations.limit}` : '';
const usage = b => `${b.month_used}/${b.month_limit} mês · ${b.day_used}/${b.day_limit} dia · ${b.extra} extra`;
const state = c => c.account?.suspended ? 'Suspensa' : !c.ai.plan ? 'Sem plano' : [c.ai, c.whatsapp].some(b => (b.day_limit && b.day_used >= b.day_limit) || (b.month_limit && b.month_used >= b.month_limit)) ? '100%' : [c.ai, c.whatsapp].some(b => b.day_used >= b.day_limit * 0.8 && b.day_limit || b.month_used >= b.month_limit * 0.8 && b.month_limit) ? '80%' : 'Normal';

function financeCard() {
  if (!fin) return '<section class="card" style="margin-bottom:14px"><h2>Receita e margem</h2><p class="mu">Indisponível: aplique a migração 20261214000000 no Supabase.</p></section>';
  const t = fin.totals;
  const rows = fin.companies.map(c => `<tr><td>${esc(c.name || 'Sem nome')}<br><small>${esc(c.plan || 'Sem plano')}${c.estimated_revenue === null ? ' · preço não configurado' : ''}</small></td><td>${brl(c.estimated_revenue)}</td><td>${brl(c.estimated_cost)}</td><td>${brl(c.estimated_margin)}</td><td>${brl(c.received)}</td><td>${brl(c.received_margin)}</td><td class="actions"><button class="btn sm" data-pay="${c.id}">Registrar recebimento</button></td></tr>`).join('');
  return `<section class="card" style="margin-bottom:14px"><h2>Receita e margem</h2><p class="mu"><b>Estimado</b> = preço mensal do plano atual e custo por unidade cadastrado. <b>Recebido</b> = somente pagamentos lançados aqui manualmente; nenhuma cobrança é consultada em sistema externo.</p><div class="fg">${field('Mês', 'fin-month', { type: 'month', value: finMonth })}</div>${fin.companies.length ? `<div class="tw"><table><thead><tr><th>Empresa</th><th>Receita estimada</th><th>Custo estimado</th><th>Margem estimada</th><th>Recebido</th><th>Recebido − custo</th><th></th></tr></thead><tbody>${rows}<tr><td><b>Total</b></td><td><b>${brl(t.estimated_revenue)}</b></td><td><b>${brl(t.estimated_cost)}</b></td><td><b>${brl(t.estimated_margin)}</b></td><td><b>${brl(t.received)}</b></td><td><b>${brl(t.received_margin)}</b></td><td></td></tr></tbody></table></div>${t.companies_without_price ? `<p class="mu">${t.companies_without_price} empresa(s) sem preço de plano ficam fora da receita e da margem estimadas.</p>` : ''}` : empty('Nenhuma empresa cadastrada.')}</section>`;
}

export function renderAdmin() {
  const head = '<div class="head"><div><h1>Admin Vortan</h1><p class="mu">Planos, créditos, consumo e custos estimados.</p></div></div>';
  if (!data) return `${head}<section class="card">${empty('Carregando…')}</section>`;
  const total = data.companies.reduce((s, c) => s + Number(c.cost), 0);
  return `${head}<section class="card" style="margin-bottom:14px"><h2>Empresas</h2><p class="mu">Custo estimado no mês: ${money(total)}</p>${data.companies.length ? `<div class="tw"><table><thead><tr><th>Empresa</th><th>Situação</th><th>IA</th><th>WhatsApp</th><th>Custo no mês</th><th></th></tr></thead><tbody>${data.companies.map(c => `<tr><td>${esc(c.name || 'Sem nome')}<br><small>${esc(String(c.id).slice(0, 8))} · ${esc(c.ai.plan || '—')}${automations(c)}</small></td><td>${state(c)}</td><td>${usage(c.ai)}</td><td>${usage(c.whatsapp)}</td><td>${money(Number(c.cost))}</td><td class="actions"><button class="btn sm" data-acc="${c.id}">Limites</button><button class="btn sm" data-grant="${c.id}">Crédito extra</button><button class="btn sm" data-log="${c.id}">Histórico</button></td></tr>`).join('')}</tbody></table></div>` : empty('Nenhuma empresa cadastrada.')}</section>
${financeCard()}
<section class="card settings-card" style="margin-bottom:14px"><h2>Planos</h2>${data.plans.map(p => `<form data-plan="${p.id}"><h3>${esc(p.name)}</h3><div class="fg">${PLAN_FIELDS.map(([k, l]) => field(l, `${p.id}-${k}`, { type: 'number', value: p[k] ?? '', required: true })).join('')}${field('Preço mensal (R$)', `${p.id}-price`, { value: p.monthly_price ?? '', placeholder: 'não configurado', attrs: 'inputmode="decimal"' })}</div><button class="btn sm" type="submit">Salvar ${esc(p.name)}</button></form>`).join('')}</section>
<form class="card settings-card" id="ad-rates"><h2>Custo estimado por unidade (R$)</h2><p class="mu">O custo da IA é calculado pelos tokens de cada chamada.</p><div class="fg">${field('1 mensagem pela API', 'rate-wa', { value: data.rates.whatsapp, required: true })}</div><button class="btn sm" type="submit">Salvar custos</button></form>`;
}

const done = async ok => { if (ok) { store.toast('Salvo.'); await loadAdmin(); } return ok; };
const company = id => data.companies.find(c => c.id === id);

function account(c) {
  const a = c.account || {};
  openModal({
    title: `Limites — ${c.name || 'Empresa'}`,
    body: `<div class="fg">${selectField('Plano', 'ac-plan', [['', 'Sem plano (bloqueado)'], ...data.plans.map(p => [p.id, p.name])], a.plan_id || '', { wide: true })}${FIELDS.map(([k, l]) => field(`${l} (vazio = plano)`, `ac-${k}`, { type: 'number', value: a[k] ?? '' })).join('')}${field('Início do ciclo (vazio = manter)', 'ac-cycle', { type: 'date' })}</div><label><input type="checkbox" id="ac-off" ${a.suspended ? 'checked' : ''}> Suspender consumo pago</label>`,
    onSubmit: async (m, fail) => {
      const v = Object.fromEntries(FIELDS.map(([k]) => [k, num(m.querySelector(`#ac-${k}`).value)]));
      if (!Object.values(v).every(valid)) return fail('Use números inteiros, zero ou maiores.');
      const cycle = m.querySelector('#ac-cycle').value;
      const saved = await call('vi_admin_set_account', { p_ws: c.id, p_plan: m.querySelector('#ac-plan').value || null, p_suspended: m.querySelector('#ac-off').checked, p_ai_monthly: v.ai_monthly, p_wa_monthly: v.wa_monthly, p_ai_daily: v.ai_daily, p_wa_daily: v.wa_daily });
      return done(saved && (!cycle || await call('vi_admin_set_cycle', { p_ws: c.id, p_anchor: cycle })));
    }
  });
}
function grant(c) {
  const request = crypto.randomUUID();   // o mesmo formulário nunca credita duas vezes
  openModal({
    title: `Crédito extra — ${c.name || 'Empresa'}`, submitLabel: 'Liberar',
    body: `<div class="fg">${selectField('Recurso', 'gr-res', [['ai', 'IA'], ['whatsapp', 'WhatsApp']], 'ai')}${field('Quantidade (negativa remove)', 'gr-amount', { type: 'number', required: true })}${field('Motivo', 'gr-reason', { required: true })}</div>`,
    onSubmit: async (m, fail) => {
      const amount = Number(m.querySelector('#gr-amount').value), reason = m.querySelector('#gr-reason').value.trim();
      if (!Number.isInteger(amount) || !amount || !reason) return fail('Informe a quantidade e o motivo.');
      return done(await call('vi_admin_grant', { p_ws: c.id, p_resource: m.querySelector('#gr-res').value, p_amount: amount, p_reason: reason, p_request: request }));
    }
  });
}
function payment(c) {
  const request = crypto.randomUUID();   // o mesmo formulário nunca lança duas vezes
  openModal({
    title: `Registrar recebimento — ${c.name || 'Empresa'}`, submitLabel: 'Registrar',
    body: `<div class="fg">${field('Competência (mês)', 'pay-month', { type: 'month', value: finMonth, required: true })}${field('Valor recebido (R$; negativo = ajuste)', 'pay-amount', { required: true, attrs: 'inputmode="decimal"' })}${field('Recebido em', 'pay-date', { type: 'date' })}${field('Observação', 'pay-note', { wide: true })}</div>`,
    onSubmit: async (m, fail) => {
      const raw = m.querySelector('#pay-amount').value.trim(), month = m.querySelector('#pay-month').value;
      if (!/^-?\d+([.,]\d{1,2})?$/.test(raw) || Number(raw.replace(',', '.')) === 0 || !month) return fail('Informe a competência e um valor diferente de zero, com até 2 casas decimais.');
      return done(await call('vi_admin_record_payment', { p_ws: c.id, p_month: `${month}-01`, p_amount: Number(raw.replace(',', '.')), p_received_on: m.querySelector('#pay-date').value || null, p_note: m.querySelector('#pay-note').value.trim() || null, p_request: request }));
    }
  });
}
async function history(c) {
  const { data: h, error } = await store.supabase.rpc('vi_admin_history', { p_ws: c.id });
  if (error || !h) { store.toast(error?.message || 'Sem histórico.'); return; }
  const date = v => new Date(v).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  const row = text => `<div class="row"><small>${text}</small></div>`;
  const ui = openModal({
    title: `Histórico — ${c.name || 'Empresa'}`, submitLabel: 'Fechar',
    body: `<h2>Por mês</h2>${h.months.map(x => row(`${date(x.month).slice(3)} · ${esc(x.resource)} · ${x.units} un. · ${money(Number(x.cost))}`)).join('') || empty('Sem consumo confirmado.')}<h2>Recebimentos</h2>${(h.payments || []).map(x => row(`${date(x.month).slice(3)} · ${money(Number(x.amount))} · recebido em ${date(x.received_on)}${x.note ? ` · ${esc(x.note)}` : ''}`)).join('') || empty('Nenhum.')}<h2>Créditos extras</h2>${h.grants.map(g => row(`${date(g.created_at)} · ${esc(g.resource)} · ${g.amount} · ${esc(g.reason)}`)).join('') || empty('Nenhum.')}<h2>Últimos consumos</h2>${h.usage.map(x => `<div class="row"><small>${date(x.created_at)} · ${esc(x.resource)} · ${esc(x.state)}${x.from_extra ? ' · extra' : ''}</small>${x.state === 'confirmado' ? `<button type="button" class="btn sm" data-refund="${x.id}">Estornar</button>` : ''}</div>`).join('') || empty('Nenhum.')}`
  });
  ui.modal.querySelectorAll('[data-refund]').forEach(b => b.onclick = async () => {
    if (confirmAction('Estornar este consumo?') && await done(await call('vi_admin_refund', { p_id: b.dataset.refund }))) ui.close();
  });
}

export function bindAdmin() {
  if (!data) return;
  document.querySelectorAll('[data-acc]').forEach(b => b.onclick = () => account(company(b.dataset.acc)));
  document.querySelectorAll('[data-grant]').forEach(b => b.onclick = () => grant(company(b.dataset.grant)));
  document.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => payment(company(b.dataset.pay)));
  const fm = document.getElementById('fin-month');
  if (fm) fm.onchange = async () => { if (fm.value) { finMonth = fm.value; await loadFinance(); store.render(); } };
  document.querySelectorAll('[data-log]').forEach(b => b.onclick = () => history(company(b.dataset.log)));
  document.querySelectorAll('[data-plan]').forEach(f => f.onsubmit = async e => {
    e.preventDefault();
    const id = f.dataset.plan, v = Object.fromEntries(PLAN_FIELDS.map(([k]) => [k, num(document.getElementById(`${id}-${k}`).value)])), priceRaw = document.getElementById(`${id}-price`).value.trim().replace(',', '.');
    if (Object.values(v).some(x => x === null || !valid(x))) { store.toast('Use números inteiros, zero ou maiores.'); return; }
    if (priceRaw && !/^\d+(\.\d{1,2})?$/.test(priceRaw)) { store.toast('Preço inválido: use até 2 casas decimais.'); return; }
    await done(await call('vi_admin_save_plan', { p_id: id, p_ai_monthly: v.ai_monthly, p_wa_monthly: v.wa_monthly, p_ai_daily: v.ai_daily, p_wa_daily: v.wa_daily, p_automations_max: v.automations_max, p_monthly_price: priceRaw ? Number(priceRaw) : null }));
  });
  document.getElementById('ad-rates').onsubmit = async e => {
    e.preventDefault();
    const costs = [['whatsapp', 'rate-wa']].map(([r, id]) => [r, Number(document.getElementById(id).value.replace(',', '.'))]);
    if (costs.some(([, v]) => !Number.isFinite(v) || v < 0)) { store.toast('Informe valores válidos.'); return; }
    for (const [p_resource, p_cost] of costs) if (!await call('vi_admin_save_rate', { p_resource, p_cost })) return;
    await done(true);
  };
}
