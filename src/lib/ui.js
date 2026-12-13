import { store } from './store.js';
import { esc } from './util.js';

// Mesmos traçados do projeto original + os que faltavam (sun/moon eram usados pelo botão de tema sem existir).
export const icons = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', doc: 'M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6',
  users: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-3 3-5 6-5s6 2 6 5M17 6a3 3 0 010 6M21 20c0-2-1.5-3.5-3.5-4.3',
  rec: 'M20 11a8 8 0 00-14-4L4 9M4 4v5h5M4 13a8 8 0 0014 4l2-2M20 20v-5h-5',
  cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  cog: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-2-4-2 1-2-1-1-2h-4l-1 2-2 1-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 1 1 2h4l1-2 2-1 2 1 2-4-2-1z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-5-5', plus: 'M12 5v14M5 12h14',
  wa: 'M4 20l1.3-4A8 8 0 118 19zM9 9c0 3 3 6 6 6l1-2-2-1-1 1c-1-.5-2-1.5-2.5-2.5l1-1-1-2z',
  pulse: 'M2 12h5l3-8 4 16 3-8h5', contact: 'M5 4h14v16H5zM9 10a2 2 0 104 0 2 2 0 00-4 0zM8 16c0-1.5 1.5-2.5 3-2.5s3 1 3 2.5',
  check: 'M5 12l5 5 9-10', trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  sun: 'M12 16a4 4 0 100-8 4 4 0 000 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z',
  money: 'M12 3v18M16 7.5C15.4 6.4 14 6 12.5 6h-1C9.6 6 8 7 8 8.8s1.4 2.6 3.5 3.2l1 .3c2.1.6 3.5 1.4 3.5 3.2S14.4 18 12.5 18h-1c-1.6 0-3-.5-3.6-1.6',
  tasks: 'M10 6h10M10 12h10M10 18h10M3.5 6l1.2 1.2L7 4.8M3.5 12l1.2 1.2L7 10.8M3.5 18l1.2 1.2L7 16.8',
  chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2', edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14', image: 'M4 5h16v14H4zM8.5 10a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM4 17l5-5 4 4 3-3 4 4',
  back: 'M15 6l-6 6 6 6',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 16v4M17 18h4'
};
export const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[n] || icons.doc}"/></svg>`;

const GREEN = ['Aprovado', 'Concluído', 'Concluída', 'Pago', 'Recebido', 'Realizado'];
const RED = ['Recusado', 'Vencido', 'Cancelado', 'Atrasada'];
const AMBER = ['Enviado', 'Pendente', 'A pagar', 'A receber', 'Pausado'];
export const badge = s => `<span class="tag ${GREEN.includes(s) ? 'g' : RED.includes(s) ? 'r' : AMBER.includes(s) ? 'a' : ''}">${esc(s)}</span>`;
export const empty = (msg, ic = 'doc') => `<div class="empty">${icon(ic)}<div>${esc(msg)}</div></div>`;
export const matches = s => !store.state.query || String(s).toLowerCase().includes(store.state.query.toLowerCase());
export const clientLink = c => `<a class="client-link" href="#cliente-${c.id}">${esc(c.name)}</a>`;
export const clientName = id => store.data.clients.find(c => c.id === Number(id))?.name || '';

/* ---------- campos de formulário (mesmas classes do projeto: .fg, .in, label) ---------- */
export const field = (label, id, { value = '', type = 'text', required = false, placeholder = '', attrs = '', list = '', wide = false } = {}) =>
  `<div${wide ? ' class="w"' : ''}><label for="${id}">${label}</label><input class="in" id="${id}" type="${type}" ${required ? 'required' : ''} value="${esc(value)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}${list ? ` list="${list}"` : ''} ${attrs}></div>`;
export const selectField = (label, id, options, value, { required = false, wide = false, attrs = '' } = {}) =>
  `<div${wide ? ' class="w"' : ''}><label for="${id}">${label}</label><select class="in" id="${id}" ${required ? 'required' : ''} ${attrs}>${options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select></div>`;
export const areaField = (label, id, value = '', { rows = 3, wide = true, attrs = '' } = {}) =>
  `<div${wide ? ' class="w"' : ''}><label for="${id}">${label}</label><textarea class="in" id="${id}" rows="${rows}" ${attrs}>${esc(value)}</textarea></div>`;
export const datalist = (id, values) => `<datalist id="${id}">${[...new Set(values.filter(Boolean))].map(v => `<option value="${esc(v)}"></option>`).join('')}</datalist>`;

// Preenchimento automático que o usuário pode sobrescrever: só escreve se o campo estiver vazio
// ou se o valor atual também veio de um preenchimento automático.
export function autoFill(el, value) {
  if (!el) return;
  if (el.value === '' || el.dataset.auto === '1') { el.value = value ?? ''; el.dataset.auto = '1'; }
}
export function watchManual(...els) { els.forEach(el => el && el.addEventListener('input', () => { delete el.dataset.auto; })); }

/* ---------- modal (mesma estrutura do modal de acompanhamento original) ---------- */
export function openModal({ title, body, submitLabel = 'Salvar', onSubmit, extraActions = '' }) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `<form class="modal card"><div class="head"><h2>${esc(title)}</h2><button type="button" class="btn sm" data-close aria-label="Fechar">×</button></div>${body}<p class="auth-feedback" data-error role="alert"></p><div class="actions" style="margin-top:8px"><button class="btn p" type="submit">${esc(submitLabel)}</button>${extraActions}</div></form>`;
  document.body.append(modal);
  const close = () => { modal.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  modal.querySelector('[data-close]').onclick = close;
  modal.addEventListener('mousedown', e => { if (e.target === modal) close(); });
  const form = modal.querySelector('form');
  const fail = msg => { modal.querySelector('[data-error]').textContent = msg || ''; return false; };
  form.onsubmit = async e => {
    e.preventDefault(); fail('');
    const result = await onSubmit?.(modal, fail);
    if (result !== false) close();
  };
  setTimeout(() => modal.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 0);
  return { modal, close, fail };
}

export const confirmAction = msg => window.confirm(msg);
