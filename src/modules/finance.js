import { store } from '../lib/store.js';
import { esc, money, round2, todayISO, validISO, fmtDate, inRange, monthRange, monthName, addMonths, monthOf, nextId, normText } from '../lib/util.js';
import { icon, badge, empty, matches, field, selectField, areaField, datalist, openModal, confirmAction, autoFill, watchManual } from '../lib/ui.js';
import { openMessage } from '../lib/message.js';
import { downloadReceiptPdf } from '../lib/docs.js';
import { touchClient } from '../lib/model.js';

const $ = s => document.querySelector(s);
export const FIN_FILTERS = ['Todos', 'A receber', 'A pagar', 'Vencidos', 'Recebidos', 'Pagos'];
export const DEFAULT_CATEGORIES = {
  receita: ['Vendas', 'Serviços', 'Mensalidades', 'Outras receitas'],
  despesa: ['Aluguel', 'Fornecedores', 'Salários', 'Impostos', 'Marketing', 'Água, luz e internet', 'Outras despesas']
};
const METHODS = ['Pix', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito', 'Boleto', 'Transferência'];
const client = id => store.data.clients.find(c => c.id === Number(id));

// Status exibido: pendente + vencida vira "Vencido".
export const txStatus = (t, today = todayISO()) => t.status === 'Pago' ? (t.type === 'receita' ? 'Recebido' : 'Pago') : (t.dueDate < today ? 'Vencido' : (t.type === 'receita' ? 'A receber' : 'A pagar'));
export const refDate = t => t.status === 'Pago' ? (t.paidDate || t.dueDate) : t.dueDate;
const sum = list => round2(list.reduce((s, t) => s + (Number(t.amount) || 0), 0));

// Resumo financeiro. Recebido/pago respeitam o período (data do pagamento); em aberto considera tudo.
export function summarize(txs, from = '', to = '', today = todayISO()) {
  const paid = type => txs.filter(t => t.type === type && t.status === 'Pago' && inRange(t.paidDate || t.dueDate, from, to));
  const open = type => txs.filter(t => t.type === type && t.status !== 'Pago');
  const received = sum(paid('receita')), spent = sum(paid('despesa'));
  return {
    received, paid: spent, balance: round2(received - spent),
    toReceive: sum(open('receita')), toPay: sum(open('despesa')),
    overdueReceive: sum(open('receita').filter(t => t.dueDate < today)), overduePay: sum(open('despesa').filter(t => t.dueDate < today))
  };
}

function visible() {
  const { finFilter, finMonth } = store.state, month = finMonth === null ? monthOf(todayISO()) : finMonth, today = todayISO();
  const [from, to] = month ? monthRange(month) : ['', ''];
  const openFilters = ['A receber', 'A pagar', 'Vencidos']; // contas em aberto aparecem em qualquer período
  const list = store.data.transactions.filter(t => {
    if (finFilter === 'A receber' && !(t.type === 'receita' && t.status !== 'Pago')) return false;
    if (finFilter === 'A pagar' && !(t.type === 'despesa' && t.status !== 'Pago')) return false;
    if (finFilter === 'Vencidos' && !(t.status !== 'Pago' && t.dueDate < today)) return false;
    if (finFilter === 'Recebidos' && !(t.type === 'receita' && t.status === 'Pago')) return false;
    if (finFilter === 'Pagos' && !(t.type === 'despesa' && t.status === 'Pago')) return false;
    if (!openFilters.includes(finFilter) && !inRange(refDate(t), from, to)) return false;
    return matches(`${t.description} ${t.category || ''} ${t.supplier || ''} ${client(t.clientId)?.name || ''}`);
  });
  const asc = openFilters.includes(finFilter);
  return list.sort((a, b) => asc ? refDate(a).localeCompare(refDate(b)) : refDate(b).localeCompare(refDate(a)) || b.id - a.id);
}

export function renderFinance() {
  const { state, data } = store, today = todayISO();
  const month = state.finMonth === null ? monthOf(today) : state.finMonth;
  const [from, to] = month ? monthRange(month) : ['', ''], s = summarize(data.transactions, from, to, today), list = visible();
  const months = Array.from({ length: 15 }, (_, i) => addMonths(monthOf(today), i - 11));
  const period = month ? monthName(month) : 'todo o período';
  return `<div class="head"><div><h1>Financeiro</h1><p class="mu">Receitas, despesas e contas a pagar e receber.</p></div><div class="actions"><button class="btn p" data-newtx="receita">${icon('plus')}Nova receita</button><button class="btn" data-newtx="despesa">${icon('plus')}Nova despesa</button></div></div>
<div class="kpis">${[['money', `Recebido (${period})`, money(s.received), ''], ['money', `Pago (${period})`, money(s.paid), ''], ['doc', 'A receber (em aberto)', money(s.toReceive), s.overdueReceive ? `${money(s.overdueReceive)} vencido` : ''], ['doc', 'A pagar (em aberto)', money(s.toPay), s.overduePay ? `${money(s.overduePay)} vencido` : '']].map(x => `<div class="card kpi"><div class="ico">${icon(x[0])}</div><div><small>${x[1]}</small><b>${x[2]}</b>${x[3] ? `<i style="color:var(--rd)">${x[3]}</i>` : ''}</div></div>`).join('')}</div>
<div class="actions" style="margin-bottom:14px"><div class="chips" style="margin:0">${FIN_FILTERS.map(f => `<button class="chip ${state.finFilter === f ? 'on' : ''}" data-ffilter="${f}">${f}</button>`).join('')}</div><select class="in" id="fin-month" aria-label="Período" style="width:auto"><option value="" ${month === '' ? 'selected' : ''}>Todo o período</option>${months.map(m => `<option value="${m}" ${m === month ? 'selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></div>
<p class="mu" style="margin:-6px 0 12px">Resultado de ${esc(period)}: <b>${money(s.balance)}</b> · Contas em aberto aparecem em qualquer período.</p>
<div class="card">${list.length ? `<div class="tw"><table><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Valor</th><th>Status</th><th>Ações</th></tr></thead><tbody>${list.map(t => {
    const c = client(t.clientId), st = txStatus(t, today), who = t.type === 'receita' ? c?.name : t.supplier;
    return `<tr><td>${fmtDate(refDate(t))}</td><td><b>${esc(t.description)}</b>${who ? `<br><small class="mu">${esc(who)}</small>` : ''}</td><td>${esc(t.category || '—')}</td><td style="color:${t.type === 'receita' ? 'var(--gr)' : 'var(--rd)'};font-weight:600">${t.type === 'receita' ? '' : '− '}${money(t.amount)}</td><td>${badge(st)}</td><td class="actions">${t.status !== 'Pago' ? `<button class="btn sm" data-pay="${t.id}">${t.type === 'receita' ? 'Receber' : 'Pagar'}</button>` : `<button class="btn sm" data-undo="${t.id}">Desfazer</button>`}${t.type === 'receita' && t.status === 'Pago' ? `<button class="btn sm" data-receipt="${t.id}">Recibo</button>` : ''}${t.type === 'receita' && t.status !== 'Pago' && c ? `<button class="btn wa sm" data-charge="${t.id}" aria-label="Cobrar pelo WhatsApp">${icon('wa')}</button>` : ''}<button class="btn sm" data-tedit="${t.id}">Editar</button><button class="btn sm" data-tdel="${t.id}" aria-label="Excluir lançamento">×</button></td></tr>`;
  }).join('')}</tbody></table></div>` : empty('Nenhum lançamento encontrado.', 'money')}</div>`;
}

export function bindFinance() {
  const d = store.data, tx = id => d.transactions.find(t => t.id === Number(id));
  document.querySelectorAll('[data-ffilter]').forEach(b => b.onclick = () => { store.state.finFilter = b.dataset.ffilter; store.render(); });
  $('#fin-month').onchange = e => { store.state.finMonth = e.target.value; store.render(); };
  document.querySelectorAll('[data-newtx]').forEach(b => b.onclick = () => txModal(null, { type: b.dataset.newtx }));
  document.querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => txModal(tx(b.dataset.tedit)));
  document.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => { const t = tx(b.dataset.pay); t.status = 'Pago'; t.paidDate = todayISO(); if (t.clientId) touchClient(d, t.clientId); store.save(); store.toast(t.type === 'receita' ? 'Recebimento registrado.' : 'Pagamento registrado.'); store.render(); });
  document.querySelectorAll('[data-undo]').forEach(b => b.onclick = () => { const t = tx(b.dataset.undo); t.status = 'Pendente'; t.paidDate = ''; store.save(); store.toast('Lançamento voltou para pendente.'); store.render(); });
  document.querySelectorAll('[data-tdel]').forEach(b => b.onclick = () => { const t = tx(b.dataset.tdel); if (!confirmAction(`Excluir o lançamento "${t.description}"?`)) return; d.transactions = d.transactions.filter(x => x !== t); store.save(); store.toast('Lançamento excluído.'); store.render(); });
  document.querySelectorAll('[data-receipt]').forEach(b => b.onclick = async () => { b.disabled = true; try { await downloadReceiptPdf(tx(b.dataset.receipt)); store.toast('Recibo gerado.'); } catch (e) { console.error(e); store.toast('Não foi possível gerar o recibo.'); } finally { b.disabled = false; } });
  document.querySelectorAll('[data-charge]').forEach(b => b.onclick = () => { const t = tx(b.dataset.charge), c = client(t.clientId); openMessage({ client: c, kind: 'cobranca', title: 'Cobrança', vars: { descricao: t.description, valor: money(t.amount), vencimento: fmtDate(t.dueDate) } }); });
  // Veio de "Lançar receita" no orçamento: abre o formulário já preenchido.
  if (store.state.txDraft) { const draft = store.state.txDraft; store.state.txDraft = null; txModal(null, draft); }
}

function txModal(t = null, preset = {}) {
  const d = store.data, today = todayISO(), type0 = t?.type || preset.type || 'receita';
  const cats = type => [...DEFAULT_CATEGORIES[type], ...d.transactions.filter(x => x.type === type).map(x => x.category)];
  const suppliers = d.transactions.map(x => x.supplier);
  const v = { description: t?.description ?? preset.description ?? '', amount: t?.amount ?? preset.amount ?? '', dueDate: t?.dueDate || preset.dueDate || today, status: t?.status || 'Pendente', paidDate: t?.paidDate || today, category: t?.category ?? '', clientId: t?.clientId ?? preset.clientId ?? '', supplier: t?.supplier ?? '', quoteId: t?.quoteId ?? preset.quoteId ?? '', method: t?.method ?? '', notes: t?.notes ?? '' };
  const body = `<div class="fg">${selectField('Tipo', 'tx-type', [['receita', 'Receita (a receber)'], ['despesa', 'Despesa (a pagar)']], type0)}${selectField('Situação', 'tx-status', ['Pendente', 'Pago'], v.status)}${field('Descrição', 'tx-desc', { value: v.description, required: true, wide: true, attrs: 'maxlength="200"', list: 'tx-desc-list' })}${field('Valor (R$)', 'tx-amount', { value: v.amount, type: 'number', required: true, attrs: 'min="0.01" step="0.01" max="1000000000"' })}${field('Vencimento', 'tx-due', { value: v.dueDate, type: 'date', required: true })}<div id="tx-paid-wrap" ${v.status === 'Pago' ? '' : 'hidden'}>${field('Data do pagamento', 'tx-paid', { value: v.paidDate, type: 'date' })}</div>${field('Categoria', 'tx-cat', { value: v.category, list: 'tx-cat-list', attrs: 'maxlength="60"' })}<div id="tx-client-wrap">${selectField('Cliente', 'tx-client', [['', 'Sem cliente'], ...d.clients.map(c => [c.id, c.name])], v.clientId)}</div><div id="tx-supplier-wrap">${field('Fornecedor', 'tx-supplier', { value: v.supplier, list: 'tx-supplier-list', attrs: 'maxlength="120"' })}</div><div id="tx-quote-wrap">${selectField('Orçamento', 'tx-quote', [['', 'Sem orçamento'], ...d.quotes.map(q => [q.id, `#${q.id} · ${q.description}`])], v.quoteId)}</div>${field('Forma de pagamento', 'tx-method', { value: v.method, list: 'tx-method-list', attrs: 'maxlength="60"' })}${areaField('Observações', 'tx-notes', v.notes, { attrs: 'maxlength="500"' })}</div>${datalist('tx-cat-list', cats(type0))}${datalist('tx-supplier-list', suppliers)}${datalist('tx-method-list', METHODS)}${datalist('tx-desc-list', d.transactions.map(x => x.description))}`;

  const ui = openModal({
    title: t ? 'Editar lançamento' : 'Novo lançamento', body, submitLabel: 'Salvar lançamento',
    onSubmit: (m, fail) => {
      const g = sel => m.querySelector(sel).value, type = g('#tx-type'), status = g('#tx-status');
      const rec = { type, description: g('#tx-desc').trim(), amount: round2(g('#tx-amount')), dueDate: g('#tx-due'), status, paidDate: status === 'Pago' ? g('#tx-paid') : '', category: g('#tx-cat').trim(), clientId: type === 'receita' ? (Number(g('#tx-client')) || null) : null, supplier: type === 'despesa' ? g('#tx-supplier').trim() : '', quoteId: type === 'receita' ? (Number(g('#tx-quote')) || null) : null, method: g('#tx-method').trim(), notes: g('#tx-notes').trim() };
      if (!rec.description) return fail('Informe a descrição.');
      if (!(rec.amount > 0)) return fail('Informe um valor maior que zero.');
      if (!validISO(rec.dueDate)) return fail('Informe um vencimento válido.');
      if (status === 'Pago' && !validISO(rec.paidDate)) return fail('Informe a data do pagamento.');
      const dup = d.transactions.find(x => x !== t && x.type === rec.type && normText(x.description) === normText(rec.description) && x.amount === rec.amount && x.dueDate === rec.dueDate);
      if (dup) return fail('Já existe um lançamento idêntico (mesma descrição, valor e vencimento).');
      if (t) Object.assign(t, rec); else d.transactions.unshift({ id: nextId(d.transactions), ...rec, createdAt: today });
      if (rec.clientId) touchClient(d, rec.clientId);
      store.save(); store.toast('Lançamento salvo.'); store.render();
    }
  });

  // visibilidade por tipo/situação + preenchimento automático (sempre editável)
  const m = ui.modal, q = s => m.querySelector(s);
  const sync = () => {
    const type = q('#tx-type').value;
    q('#tx-client-wrap').hidden = q('#tx-quote-wrap').hidden = type !== 'receita'; q('#tx-supplier-wrap').hidden = type !== 'despesa';
    q('#tx-paid-wrap').hidden = q('#tx-status').value !== 'Pago';
    q('#tx-cat-list').innerHTML = [...new Set(cats(type))].map(c => `<option value="${esc(c)}"></option>`).join('');
  };
  q('#tx-type').onchange = sync; q('#tx-status').onchange = sync; sync();
  watchManual(q('#tx-desc'), q('#tx-amount'), q('#tx-cat'), q('#tx-method'));
  q('#tx-quote').onchange = () => {
    const quote = d.quotes.find(x => x.id === Number(q('#tx-quote').value)); if (!quote) return;
    autoFill(q('#tx-amount'), quote.total); autoFill(q('#tx-desc'), `Orçamento #${quote.id} - ${quote.description}`);
    if (!q('#tx-client').value) q('#tx-client').value = quote.clientId;
  };
  // Descrição já usada antes → reaproveita categoria, valor, cliente/fornecedor e forma de pagamento.
  q('#tx-desc').onchange = () => {
    if (t) return;
    const prev = d.transactions.find(x => x.type === q('#tx-type').value && normText(x.description) === normText(q('#tx-desc').value));
    if (!prev) return;
    autoFill(q('#tx-cat'), prev.category); autoFill(q('#tx-amount'), prev.amount); autoFill(q('#tx-method'), prev.method);
    if (prev.type === 'receita' && !q('#tx-client').value && prev.clientId) q('#tx-client').value = prev.clientId;
    if (prev.type === 'despesa') autoFill(q('#tx-supplier'), prev.supplier);
  };
  q('#tx-supplier').onchange = () => {
    const prev = d.transactions.find(x => x.type === 'despesa' && x.supplier && normText(x.supplier) === normText(q('#tx-supplier').value));
    if (prev) { autoFill(q('#tx-cat'), prev.category); autoFill(q('#tx-method'), prev.method); }
  };
}
