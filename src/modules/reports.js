import { store } from '../lib/store.js';
import { esc, money, round2, todayISO, validISO, fmtDate, inRange, monthRange, monthOf, addMonths, monthShort, monthName, brToISO, toCSV, slug } from '../lib/util.js';
import { icon, empty } from '../lib/ui.js';
import { summarize, refDate, txStatus } from './finance.js';
import { isOverdue } from './tasks.js';
import { downloadReportPdf, downloadText } from '../lib/docs.js';

const $ = s => document.querySelector(s);
export const PERIODS = [['mes', 'Mês atual'], ['mes-anterior', 'Mês anterior'], ['3meses', 'Últimos 3 meses'], ['ano', 'Ano atual'], ['custom', 'Personalizado']];

export function periodRange(kind, from = '', to = '', today = todayISO()) {
  const ym = monthOf(today);
  if (kind === 'mes-anterior') { const p = addMonths(ym, -1); return { from: monthRange(p)[0], to: monthRange(p)[1], label: monthName(p) }; }
  if (kind === '3meses') { const s = addMonths(ym, -2); return { from: monthRange(s)[0], to: monthRange(ym)[1], label: `${monthName(s)} a ${monthName(ym)}` }; }
  if (kind === 'ano') return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31`, label: `Ano de ${today.slice(0, 4)}` };
  if (kind === 'custom') return { from, to, label: `${fmtDate(from)} a ${fmtDate(to)}` };
  return { from: monthRange(ym)[0], to: monthRange(ym)[1], label: monthName(ym) };
}

const byCategory = (txs, type, from, to) => {
  const m = new Map();
  txs.filter(t => t.type === type && t.status === 'Pago' && inRange(t.paidDate || t.dueDate, from, to)).forEach(t => { const k = t.category || 'Sem categoria'; m.set(k, round2((m.get(k) || 0) + t.amount)); });
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

// Todos os números do relatório saem daqui (tela, PDF e CSV usam o mesmo cálculo).
export function buildReport(d, from, to, today = todayISO()) {
  const fin = summarize(d.transactions, from, to, today);
  const endMonth = monthOf(to || today);
  const monthly = Array.from({ length: 6 }, (_, i) => addMonths(endMonth, i - 5)).map(ym => { const [a, b] = monthRange(ym), s = summarize(d.transactions, a, b, today); return { ym, income: s.received, expense: s.paid }; });
  const qs = d.quotes.filter(q => inRange(q.createdAt || brToISO(q.date), from, to));
  const status = {}; qs.forEach(q => { status[q.status] = (status[q.status] || 0) + 1; });
  const approved = qs.filter(q => q.status === 'Aprovado');
  const revenueByClient = new Map();
  d.transactions.filter(t => t.type === 'receita' && t.status === 'Pago' && t.clientId && inRange(t.paidDate || t.dueDate, from, to)).forEach(t => { const n = d.clients.find(c => c.id === t.clientId)?.name || 'Cliente removido'; revenueByClient.set(n, round2((revenueByClient.get(n) || 0) + t.amount)); });
  return {
    fin, monthly, incomeByCategory: byCategory(d.transactions, 'receita', from, to), expenseByCategory: byCategory(d.transactions, 'despesa', from, to),
    quotes: { created: qs.length, status, total: round2(qs.reduce((s, q) => s + q.total, 0)), approvedValue: round2(approved.reduce((s, q) => s + q.total, 0)), approvedCount: approved.length, rate: qs.length ? Math.round(approved.length / qs.length * 100) : 0 },
    clients: { total: d.clients.length, inactive: d.clients.filter(c => c.lastDays >= 30).length, top: [...revenueByClient.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5) },
    tasks: { open: d.tasks.filter(t => t.status !== 'Concluída').length, overdue: d.tasks.filter(t => isOverdue(t, today)).length, done: d.tasks.filter(t => t.status === 'Concluída' && inRange(t.doneDate, from, to)).length },
    events: d.events.filter(e => e.status === 'Realizado' && inRange(e.date, from, to)).length
  };
}

export function reportSections(r) {
  const f = r.fin;
  return [
    { title: 'Financeiro', rows: [['Receitas recebidas', money(f.received)], ['Despesas pagas', money(f.paid)], ['Resultado', money(f.balance)], ['A receber (em aberto)', money(f.toReceive)], ['A pagar (em aberto)', money(f.toPay)], ['Vencido a receber', money(f.overdueReceive)], ['Vencido a pagar', money(f.overduePay)]] },
    { title: 'Receitas por categoria', rows: r.incomeByCategory.map(([k, v]) => [k, money(v)]) },
    { title: 'Despesas por categoria', rows: r.expenseByCategory.map(([k, v]) => [k, money(v)]) },
    { title: 'Orçamentos', rows: [['Criados no período', String(r.quotes.created)], ['Valor total proposto', money(r.quotes.total)], ['Aprovados', `${r.quotes.approvedCount} (${money(r.quotes.approvedValue)})`], ['Taxa de aprovação', `${r.quotes.rate}%`], ...Object.entries(r.quotes.status).map(([k, v]) => [`Status: ${k}`, String(v)])] },
    { title: 'Clientes', rows: [['Clientes cadastrados', String(r.clients.total)], ['Sem movimentação há 30+ dias', String(r.clients.inactive)], ...r.clients.top.map(([k, v]) => [`Receita: ${k}`, money(v)])] },
    { title: 'Tarefas e agenda', rows: [['Tarefas abertas', String(r.tasks.open)], ['Tarefas atrasadas', String(r.tasks.overdue)], ['Tarefas concluídas no período', String(r.tasks.done)], ['Compromissos realizados', String(r.events)]] }
  ];
}

const bars = (rows, color = 'var(--pr)') => { const max = Math.max(...rows.map(r => r[1]), 1); return rows.length ? rows.map(([k, v]) => `<div style="margin:8px 0"><div class="ph" style="margin:0 0 3px"><span>${esc(k)}</span><b>${money(v)}</b></div><div class="bar"><span style="width:${Math.round(v / max * 100)}%;background:${color}"></span></div></div>`).join('') : '<p class="mu">Sem dados no período.</p>'; };

function current() {
  const { reportPeriod: k, reportFrom: f, reportTo: t } = store.state;
  const range = periodRange(k, f, t);
  return { ...range, valid: k !== 'custom' || (validISO(f) && validISO(t) && f <= t) };
}

export function renderReports() {
  const { state, data } = store, p = current();
  const custom = state.reportPeriod === 'custom';
  const head = `<div class="head"><div><h1>Relatórios</h1><p class="mu">Acompanhe o desempenho da empresa por período.</p></div><div class="actions"><button class="btn" id="rep-csv" ${p.valid ? '' : 'disabled'}>${icon('download')}Exportar CSV</button><button class="btn p" id="rep-pdf" ${p.valid ? '' : 'disabled'}>${icon('download')}Baixar PDF</button></div></div><div class="actions" style="margin-bottom:14px"><div class="chips" style="margin:0">${PERIODS.map(([k, l]) => `<button class="chip ${state.reportPeriod === k ? 'on' : ''}" data-rperiod="${k}">${l}</button>`).join('')}</div>${custom ? `<input class="in" type="date" id="rep-from" aria-label="De" value="${esc(state.reportFrom)}" style="width:auto"><input class="in" type="date" id="rep-to" aria-label="Até" value="${esc(state.reportTo)}" style="width:auto">` : ''}</div>`;
  if (!p.valid) return head + `<div class="card">${empty('Informe as datas inicial e final do período.', 'chart')}</div>`;
  const r = buildReport(data, p.from, p.to), f = r.fin;
  const kpis = [['money', 'Receitas recebidas', money(f.received)], ['money', 'Despesas pagas', money(f.paid)], ['chart', 'Resultado', money(f.balance)], ['doc', 'Taxa de aprovação', `${r.quotes.rate}%`]];
  const maxM = Math.max(...r.monthly.flatMap(m => [m.income, m.expense]), 1);
  return head + `<p class="mu" style="margin:-6px 0 12px">Período: <b>${esc(p.label)}</b></p><div class="kpis">${kpis.map(x => `<div class="card kpi"><div class="ico">${icon(x[0])}</div><div><small>${x[1]}</small><b>${x[2]}</b></div></div>`).join('')}</div>
<div class="cols"><section class="card"><h2>Receitas por categoria</h2>${bars(r.incomeByCategory, 'var(--gr)')}</section><section class="card"><h2>Despesas por categoria</h2>${bars(r.expenseByCategory, 'var(--rd)')}</section><section class="card"><h2>Maiores clientes (receita)</h2>${bars(r.clients.top)}</section></div>
<div class="cols" style="margin-top:14px"><section class="card"><h2>Receitas × despesas (6 meses)</h2>${r.monthly.map(m => `<div style="margin:8px 0"><div class="ph" style="margin:0 0 3px"><span>${esc(monthShort(m.ym))}</span><small class="mu">${money(m.income)} · ${money(m.expense)}</small></div><div class="bar"><span style="width:${Math.round(m.income / maxM * 100)}%;background:var(--gr)"></span></div><div class="bar" style="margin-top:3px"><span style="width:${Math.round(m.expense / maxM * 100)}%;background:var(--rd)"></span></div></div>`).join('')}<p class="mu" style="margin:8px 0 0">Verde: recebido · Vermelho: pago</p></section>
<section class="card"><h2>Orçamentos</h2><p>Criados: <b>${r.quotes.created}</b> · Aprovados: <b>${r.quotes.approvedCount}</b></p><p>Valor proposto: <b>${money(r.quotes.total)}</b></p><p>Valor aprovado: <b>${money(r.quotes.approvedValue)}</b></p>${Object.entries(r.quotes.status).map(([k, v]) => `<p class="mu" style="margin:2px 0">${esc(k)}: ${v}</p>`).join('')}</section>
<section class="card"><h2>Operação</h2><p>A receber em aberto: <b>${money(f.toReceive)}</b>${f.overdueReceive ? ` <span class="tag r">${money(f.overdueReceive)} vencido</span>` : ''}</p><p>A pagar em aberto: <b>${money(f.toPay)}</b>${f.overduePay ? ` <span class="tag r">${money(f.overduePay)} vencido</span>` : ''}</p><p>Tarefas abertas: <b>${r.tasks.open}</b> · Atrasadas: <b>${r.tasks.overdue}</b> · Concluídas no período: <b>${r.tasks.done}</b></p><p>Clientes sem movimentação (30+ dias): <b>${r.clients.inactive}</b></p></section></div>`;
}

export function bindReports() {
  const st = store.state;
  document.querySelectorAll('[data-rperiod]').forEach(b => b.onclick = () => { st.reportPeriod = b.dataset.rperiod; store.render(); });
  if ($('#rep-from')) { $('#rep-from').onchange = e => { st.reportFrom = e.target.value; store.render(); }; $('#rep-to').onchange = e => { st.reportTo = e.target.value; store.render(); }; }
  const p = current(); if (!p.valid) return;
  $('#rep-pdf').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await downloadReportPdf(p.label, reportSections(buildReport(store.data, p.from, p.to))); store.toast('Relatório gerado.'); }
    catch (err) { console.error(err); store.toast('Não foi possível gerar o PDF.'); } finally { b.disabled = false; }
  };
  $('#rep-csv').onclick = () => {
    const d = store.data, today = todayISO();
    const rows = [['Tipo', 'Descrição', 'Categoria', 'Cliente / Fornecedor', 'Vencimento', 'Pagamento', 'Situação', 'Valor (R$)']];
    d.transactions.filter(t => inRange(refDate(t), p.from, p.to)).sort((a, b) => refDate(a).localeCompare(refDate(b))).forEach(t => rows.push([t.type === 'receita' ? 'Receita' : 'Despesa', t.description, t.category || '', t.type === 'receita' ? (d.clients.find(c => c.id === t.clientId)?.name || '') : (t.supplier || ''), fmtDate(t.dueDate), fmtDate(t.paidDate), txStatus(t, today), t.amount]));
    downloadText(toCSV(rows), `lancamentos-${slug(p.label)}.csv`); store.toast('CSV exportado.');
  };
}
