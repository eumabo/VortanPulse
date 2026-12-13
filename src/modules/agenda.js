import { store } from '../lib/store.js';
import { esc, todayISO, validISO, fmtDate, nextId, monthOf, monthName, addMonths, parseISO, isoOf, brToISO, money } from '../lib/util.js';
import { icon, badge, empty, field, selectField, areaField, openModal, confirmAction } from '../lib/ui.js';
import { openMessage } from '../lib/message.js';
import { touchClient } from '../lib/model.js';

const $ = s => document.querySelector(s);
export const EVENT_STATUS = ['Agendado', 'Realizado', 'Cancelado'];
const client = id => store.data.clients.find(c => c.id === Number(id));
const toMin = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };

// Tudo que tem data e deve aparecer na agenda: compromissos próprios + prazos de outros módulos.
export function itemsOn(iso, d = store.data) {
  const items = [];
  d.events.filter(e => e.date === iso).forEach(e => items.push({ kind: 'evento', time: e.start || '', ref: e }));
  d.tasks.filter(t => t.dueDate === iso && t.status !== 'Concluída').forEach(t => items.push({ kind: 'tarefa', time: '', ref: t }));
  d.transactions.filter(t => t.status !== 'Pago' && t.dueDate === iso).forEach(t => items.push({ kind: 'conta', time: '', ref: t }));
  d.followups.filter(f => f.status === 'Pendente' && brToISO(f.date) === iso).forEach(f => items.push({ kind: 'retorno', time: '', ref: f }));
  return items.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
}

export function findConflict(d, rec, ignore = null) {
  if (!rec.start) return null;
  const s = toMin(rec.start), e = rec.end ? toMin(rec.end) : s + 60;
  return d.events.find(x => x !== ignore && x.date === rec.date && x.status !== 'Cancelado' && x.start && (() => { const xs = toMin(x.start), xe = x.end ? toMin(x.end) : xs + 60; return s < xe && xs < e; })()) || null;
}

const KIND = { evento: ['var(--pr)', 'Compromisso'], tarefa: ['var(--am)', 'Tarefa'], conta: ['var(--rd)', 'Conta'], retorno: ['var(--gr)', 'Retorno'] };

export function renderAgenda() {
  const { state, data } = store, today = todayISO();
  const ym = state.agendaMonth || monthOf(today), selected = state.agendaDay && monthOf(state.agendaDay) === ym ? state.agendaDay : (monthOf(today) === ym ? today : `${ym}-01`);
  const first = parseISO(`${ym}-01`), lead = first.getDay(), days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`)];
  const grid = cells.map(iso => {
    if (!iso) return '<div class="cal-cell off"></div>';
    const items = itemsOn(iso, data), dots = [...new Set(items.map(i => i.kind))].map(k => `<i style="background:${KIND[k][0]}"></i>`).join('');
    return `<button class="cal-cell ${iso === selected ? 'on' : ''} ${iso === today ? 'today' : ''}" data-day="${iso}" aria-label="${fmtDate(iso)}${items.length ? `, ${items.length} item(ns)` : ''}"><span>${Number(iso.slice(8))}</span><span class="dots">${dots}</span></button>`;
  }).join('');
  const dayItems = itemsOn(selected, data);
  return `<div class="head"><div><h1>Agenda</h1><p class="mu">Compromissos, prazos, contas e retornos em um só lugar.</p></div><button class="btn p" id="new-event">${icon('plus')}Novo compromisso</button></div>
<div class="cols cols-2"><section class="card"><div class="ph"><button class="btn sm" id="cal-prev" aria-label="Mês anterior">←</button><h2 style="text-transform:capitalize">${esc(monthName(ym))}</h2><div class="actions"><button class="btn sm" id="cal-today">Hoje</button><button class="btn sm" id="cal-next" aria-label="Próximo mês">→</button></div></div><div class="cal-head">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(w => `<span>${w}</span>`).join('')}</div><div class="cal">${grid}</div><p class="mu" style="margin:12px 0 0;display:flex;gap:14px;flex-wrap:wrap">${Object.values(KIND).map(([c, l]) => `<span style="display:inline-flex;align-items:center;gap:5px"><i class="dot" style="background:${c}"></i>${l}</span>`).join('')}</p></section>
<section class="card"><div class="ph"><h2>${fmtDate(selected)}${selected === today ? ' · hoje' : ''}</h2></div>${dayItems.length ? dayItems.map(it => rowFor(it)).join('') : empty('Nada marcado para este dia.', 'cal')}</section></div>`;
}

function rowFor({ kind, ref: r }) {
  const dot = `<i class="dot" style="background:${KIND[kind][0]}"></i>`;
  if (kind === 'evento') {
    const c = client(r.clientId), when = r.start ? `${esc(r.start)}${r.end ? `–${esc(r.end)}` : ''} · ` : '';
    return `<div class="row"><div>${dot} <b>${esc(r.title)}</b><br><small class="mu">${when}${[c?.name, r.location].filter(Boolean).map(esc).join(' · ') || 'Compromisso'}</small></div>${badge(r.status)}<div class="actions">${r.status === 'Agendado' ? `<button class="btn sm" data-edone="${r.id}" aria-label="Marcar como realizado">${icon('check')}</button>` : ''}${c && r.status === 'Agendado' ? `<button class="btn wa sm" data-ewa="${r.id}" aria-label="Enviar confirmação">${icon('wa')}</button>` : ''}<button class="btn sm" data-eedit="${r.id}">Editar</button><button class="btn sm" data-edel="${r.id}" aria-label="Excluir compromisso">×</button></div></div>`;
  }
  if (kind === 'tarefa') return `<div class="row"><div>${dot} <b>${esc(r.title)}</b><br><small class="mu">Prazo da tarefa</small></div><a class="btn sm" href="#tarefas">Abrir</a></div>`;
  if (kind === 'conta') return `<div class="row"><div>${dot} <b>${esc(r.description)}</b><br><small class="mu">${r.type === 'receita' ? 'A receber' : 'A pagar'} · ${money(r.amount)}</small></div><a class="btn sm" href="#financeiro">Abrir</a></div>`;
  return `<div class="row"><div>${dot} <b>${esc(client(r.clientId)?.name || 'Cliente')}</b><br><small class="mu">${esc(r.reason)}</small></div><a class="btn sm" href="#acompanhamentos">Abrir</a></div>`;
}

export function bindAgenda() {
  const d = store.data, st = store.state, today = todayISO(), ym = () => st.agendaMonth || monthOf(today);
  const ev = id => d.events.find(e => e.id === Number(id));
  $('#cal-prev').onclick = () => { st.agendaMonth = addMonths(ym(), -1); st.agendaDay = null; store.render(); };
  $('#cal-next').onclick = () => { st.agendaMonth = addMonths(ym(), 1); st.agendaDay = null; store.render(); };
  $('#cal-today').onclick = () => { st.agendaMonth = monthOf(today); st.agendaDay = today; store.render(); };
  document.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { st.agendaDay = b.dataset.day; store.render(); });
  const selectedDay = () => document.querySelector('.cal-cell.on')?.dataset.day || today;
  $('#new-event').onclick = () => eventModal(null, selectedDay());
  document.querySelectorAll('[data-eedit]').forEach(b => b.onclick = () => eventModal(ev(b.dataset.eedit)));
  document.querySelectorAll('[data-edone]').forEach(b => b.onclick = () => { const e = ev(b.dataset.edone); e.status = 'Realizado'; if (e.clientId) touchClient(d, e.clientId); store.save(); store.toast('Compromisso marcado como realizado.'); store.render(); });
  document.querySelectorAll('[data-edel]').forEach(b => b.onclick = () => { const e = ev(b.dataset.edel); if (!confirmAction(`Excluir o compromisso "${e.title}"?`)) return; d.events = d.events.filter(x => x !== e); store.save(); store.toast('Compromisso excluído.'); store.render(); });
  document.querySelectorAll('[data-ewa]').forEach(b => b.onclick = () => { const e = ev(b.dataset.ewa); openMessage({ client: client(e.clientId), kind: 'agenda', title: 'Confirmar compromisso', vars: { titulo: e.title, data: fmtDate(e.date), hora: e.start || 'horário a combinar' } }); });
}

function eventModal(e = null, day = todayISO()) {
  const d = store.data;
  openModal({
    title: e ? 'Editar compromisso' : 'Novo compromisso', submitLabel: 'Salvar compromisso',
    body: `<div class="fg">${field('Título', 'ev-title', { value: e?.title, required: true, wide: true, attrs: 'maxlength="150"' })}${field('Data', 'ev-date', { value: e?.date || day, type: 'date', required: true })}${selectField('Status', 'ev-status', EVENT_STATUS, e?.status || 'Agendado')}${field('Início', 'ev-start', { value: e?.start, type: 'time' })}${field('Fim', 'ev-end', { value: e?.end, type: 'time' })}${selectField('Cliente', 'ev-client', [['', 'Sem cliente'], ...d.clients.map(c => [c.id, c.name])], e?.clientId ?? '')}${field('Local', 'ev-loc', { value: e?.location, attrs: 'maxlength="150"' })}${areaField('Observações', 'ev-notes', e?.notes || '', { attrs: 'maxlength="1000"' })}</div>`,
    onSubmit: (m, fail) => {
      const g = s => m.querySelector(s).value;
      const rec = { title: g('#ev-title').trim(), date: g('#ev-date'), status: g('#ev-status'), start: g('#ev-start'), end: g('#ev-end'), clientId: Number(g('#ev-client')) || null, location: g('#ev-loc').trim(), notes: g('#ev-notes').trim() };
      if (!rec.title) return fail('Informe o título.');
      if (!validISO(rec.date)) return fail('Informe uma data válida.');
      if (rec.end && !rec.start) return fail('Informe o horário de início.');
      if (rec.start && rec.end && rec.end <= rec.start) return fail('O horário final deve ser depois do início.');
      const clash = rec.status !== 'Cancelado' && findConflict(d, rec, e);
      if (clash && !confirmAction(`Já existe "${clash.title}" neste horário. Salvar mesmo assim?`)) return false;
      if (e) Object.assign(e, rec); else d.events.unshift({ id: nextId(d.events), ...rec, createdAt: todayISO() });
      if (rec.clientId) touchClient(d, rec.clientId);
      store.state.agendaMonth = monthOf(rec.date); store.state.agendaDay = rec.date;
      store.save(); store.toast('Compromisso salvo.'); store.render();
    }
  });
}
