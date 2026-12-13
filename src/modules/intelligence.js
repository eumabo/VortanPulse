import { store } from '../lib/store.js';
import { esc, money, todayISO, fmtDate, nextId, isoOf } from '../lib/util.js';
import { icon, badge, empty, matches, field, selectField, areaField, openModal, confirmAction, clientLink } from '../lib/ui.js';
import { whatsappUrl } from '../lib/message.js';
import { touchClient } from '../lib/model.js';
import { intel, loadIntel, call, generateWithAI } from '../intelligence/api.js';
import { findOpportunities, draftMessage, checkText, phoneKey, templateParams, renderWaTemplate, CATEGORIES, STATUS, SENT } from '../../supabase/functions/_shared/core.js';

const $ = s => document.querySelector(s);
const client = id => store.data.clients.find(c => c.id === Number(id));
const ready = () => intel.status === 'ready';
const contact = key => intel.contacts.find(c => c.phone_key === key) || {};
const when = v => v ? fmtDate(isoOf(new Date(v))) : '';
const who = id => !id ? 'automação' : id === store.user?.id ? 'você' : `usuário ${String(id).slice(0, 8)}`;
const opportunities = () => findOpportunities(store.data, { settings: intel.settings, messages: intel.messages, contacts: intel.contacts, today: todayISO() });
const statusTag = s => `<span class="tag ${SENT.includes(s) ? 'g' : ['falhou', 'rejeitada', 'cancelada'].includes(s) ? 'r' : 'a'}">${STATUS[s]}</span>`;
const FILTERS = { Pendentes: ['pendente'], Aprovadas: ['aprovada', 'na_fila', 'enviando'], Enviadas: SENT, Falhas: ['falhou', 'rejeitada', 'cancelada'], Todas: Object.keys(STATUS) };

function stats() {
  const m = intel.messages, sent = m.filter(x => SENT.includes(x.status));
  return { pending: m.filter(x => x.status === 'pendente').length, sent: sent.length, replied: sent.filter(x => x.replied_at || x.outcome === 'respondeu').length, recovered: new Set(sent.filter(x => x.outcome === 'recuperado').map(x => x.phone_key)).size };
}
const kpi = (ic, label, value) => `<div class="card kpi"><div class="ico">${icon(ic)}</div><div><small>${label}</small><b>${value}</b></div></div>`;
const notice = () => intel.status === 'missing' ? '<div class="note">Banco ainda não preparado: aplique a migração <b>vortan_intelligence</b> no Supabase. As oportunidades abaixo já são calculadas; mensagens ficam indisponíveis.</div>'
  : intel.status === 'error' ? '<div class="note">Não foi possível carregar as mensagens. Confira a conexão e reabra esta página.</div>' : '';

const RES = { ai: 'IA', whatsapp: 'WhatsApp (API)' };
// Avisos em 80% e 100% dos limites diário e mensal.
export function creditAlerts() {
  return Object.entries(RES).flatMap(([k, name]) => {
    const b = intel.usage?.[k]; if (!b?.plan) return [];
    return [['diário', b.day_used, b.day_limit], ['mensal', b.month_used, b.month_limit]].flatMap(([scope, used, limit]) => {
      if (!limit || used < limit * 0.8) return [];
      if (used < limit) return [`${name}: ${Math.floor(used / limit * 100)}% do limite ${scope} usado.`];
      return [`${name}: limite ${scope} atingido${scope === 'mensal' && b.extra > 0 ? ' (usando créditos extras).' : '. Consumo bloqueado.'}`];
    });
  });
}
const alertNotes = () => creditAlerts().map(a => `<div class="note">${esc(a)}</div>`).join('');
const n = v => Number(v || 0).toLocaleString('pt-BR');
const paidAI = b => !!b?.plan && b.plan_id !== 'basico';
function aiCredits(b) {
  if (b.plan_id === 'basico' || !b.plan) return '<p><b>IA:</b> disponível somente nos planos pagos (Profissional e Empresarial).</p>';
  const received = b.received ?? Number(b.month_limit) + Math.max(b.extra, 0), used = b.used ?? b.month_used;
  const available = b.suspended ? 0 : b.available ?? Math.max(b.month_limit - b.month_used, 0) + Math.max(b.extra, 0);
  const warn = b.suspended ? 'Consumo de IA suspenso.' : available <= 0 ? 'Créditos de IA esgotados.' : available <= received * 0.2 ? 'Saldo de créditos de IA baixo.' : '';
  return `<p><b>IA:</b> saldo de ${n(available)} créditos · plano ${esc(b.plan)}<br><small class="mu">Recebidos: ${n(received)} · consumidos: ${n(used)}${b.cycle_end ? ` · renova em ${fmtDate(b.cycle_end)}` : ''}</small></p>
<progress max="${Math.max(Number(received), 1)}" value="${Number(used)}" aria-label="Utilização dos créditos de IA" style="width:100%"></progress>
${warn ? `<div class="note">${warn}</div>` : ''}<div class="actions" style="margin:8px 0"><button class="btn sm p" type="button" id="ai-buy">Comprar 20.000 créditos (R$ 20)</button><button class="btn sm" type="button" id="ai-history">Histórico de consumo</button></div>`;
}
function credits() {
  if (!intel.usage) return '';
  const b = intel.usage.whatsapp;
  return `<section class="card" style="margin-bottom:14px"><h2>Créditos</h2>${aiCredits(intel.usage.ai)}<p><b>${RES.whatsapp}:</b> ${b.suspended ? 'consumo suspenso' : b.plan ? `${b.month_used}/${b.month_limit} no mês · ${b.day_used}/${b.day_limit} hoje · ${b.extra} extra(s) · plano ${esc(b.plan)}` : 'sem plano ativo'}</p><small class="mu">O envio manual pelo WhatsApp não consome créditos.</small></section>`;
}
async function aiHistory() {
  const { data: h, error } = await store.supabase.rpc('vi_ai_history', { p_ws: store.workspaceId });
  if (error || !h) { store.toast(error?.message || 'Sem histórico.'); return; }
  const state = { confirmado: 'consumido', reservado: 'em processamento', estornado: 'devolvido' };
  const row = t => `<div class="row"><small>${t}</small></div>`;
  openModal({ title: 'Histórico de créditos de IA', submitLabel: 'Fechar',
    body: `<h2>Consumo</h2>${h.usage.map(x => row(`${when(x.created_at)} · ${n(x.credits)} créditos · ${state[x.state] || ''}`)).join('') || empty('Sem consumo.')}<h2>Créditos extras recebidos</h2>${h.received.map(x => row(`${when(x.created_at)} · ${n(x.credits)} créditos`)).join('') || empty('Nenhum.')}` });
}
async function buyCredits(button) {
  button.disabled = true;
  button.dataset.request ||= crypto.randomUUID();   // repetir o clique não cria outro pedido
  const { data: o, error } = await store.supabase.rpc('vi_create_topup_order', { p_ws: store.workspaceId, p_request: button.dataset.request });
  button.disabled = false;
  store.toast(error || !o ? error?.message || 'Não foi possível registrar o pedido.' : `Pedido ${String(o.id).slice(0, 8)} registrado. O pagamento online ainda não está disponível: fale com a Vortan.`);
}

export function homeCard() {
  const s = stats(), n = opportunities().length, v = x => ready() ? x : '—';
  return `<section class="card" style="margin-top:14px"><div class="ph"><h2>Vortan Intelligence</h2><a href="#inteligencia">Abrir →</a></div><p class="mu">${n || s.pending ? `${n} oportunidade(s) identificada(s) · ${v(s.pending)} aguardando aprovação · ${v(s.sent)} enviada(s) · ${v(s.recovered)} cliente(s) recuperado(s)` : 'Nenhuma oportunidade ou aprovação pendente no momento.'}</p>${alertNotes()}</section>`;
}

function panel() {
  const ops = opportunities(), s = stats(), v = x => ready() ? x : '—';
  const attention = new Set([...ops.map(o => o.phoneKey), ...intel.contacts.filter(c => c.complaint_open).map(c => c.phone_key)]).size;
  const list = ops.filter(o => matches(`${o.clientName} ${o.reason}`));
  return `${credits()}<div class="kpis">${kpi('spark', 'Oportunidades', ops.length)}${kpi('users', 'Precisam de atenção', attention)}${kpi('doc', 'Aguardando aprovação', v(s.pending))}${kpi('wa', 'Mensagens enviadas', v(s.sent))}</div>
<section class="card" style="margin-bottom:14px"><h2>Resultados</h2><p class="mu">${ready() && s.sent ? `${s.replied} de ${s.sent} mensagens com resposta registrada · ${s.recovered} cliente(s) recuperado(s)` : 'Ainda não há envios para medir resultados.'}</p></section>
<section class="card"><h2>Oportunidades identificadas</h2>${list.length ? list.map((o, i) => `<div class="row" style="flex-wrap:wrap"><div><b>${esc(o.clientName)}</b> <span class="tag">${CATEGORIES[o.category]}</span><br><small>${esc(o.reason)}</small></div><button class="btn sm" data-hist="${o.clientId}">Histórico</button><button class="btn sm" data-fu="${o.clientId}">Acompanhar</button><button class="btn sm p" data-prep="${i}" ${ready() ? '' : 'disabled'}>Preparar mensagem</button></div>`).join('') : empty('Nenhuma oportunidade identificada com os dados atuais.', 'spark')}</section>`;
}

function actions(m) {
  const b = (a, l, cls = '') => `<button class="btn sm ${cls}" data-act="${a}" data-id="${m.id}">${l}</button>`;
  if (m.status === 'pendente') return b('approve', 'Aprovar', 'p') + b('edit', 'Editar') + b('reject', 'Rejeitar');
  if (m.status === 'aprovada') return `<a class="btn wa sm" target="_blank" rel="noopener" href="${esc(whatsappUrl(m.phone_key, m.body))}">${icon('wa')}Abrir WhatsApp</a>` + b('sent', 'Confirmar envio', 'p') + b('edit', 'Editar') + b('reject', 'Cancelar');
  if (m.status === 'na_fila') return b('reject', 'Cancelar');
  if (m.status === 'falhou') return b('approve', 'Tentar novamente') + b('edit', 'Editar') + b('reject', 'Descartar');
  if (SENT.includes(m.status)) return b('reply', 'Registrar resposta') + (m.outcome === 'recuperado' ? '' : b('won', 'Cliente recuperado')) + (m.outcome === 'sem_interesse' ? '' : b('lost', 'Sem interesse'));
  return '';
}

function center() {
  const f = store.state.msgFilter || 'Pendentes';
  const list = intel.messages.filter(m => FILTERS[f].includes(m.status) && matches(`${m.client_name} ${m.body}`));
  return `<div class="head"><div class="chips" style="margin:0">${Object.keys(FILTERS).map(k => `<button class="chip ${k === f ? 'on' : ''}" data-mf="${k}">${k}</button>`).join('')}</div><button class="btn" id="vi-new" ${ready() ? '' : 'disabled'}>${icon('plus')}Nova mensagem</button></div>
<section class="card">${list.length ? list.map(m => {
    const replies = intel.interactions.filter(r => r.message_id === m.id);
    const issues = m.status === 'pendente' ? checkText(m.body, JSON.stringify(store.data.quotes.filter(q => q.clientId === Number(m.client_id)))) : [];
    const trail = [`Criada em ${when(m.created_at)} por ${who(m.created_by)}`, m.approved_at && `aprovada por ${who(m.approved_by)}`, m.rejected_at && `rejeitada por ${who(m.rejected_by)}`, m.sent_at && `enviada em ${when(m.sent_at)} por ${who(m.sent_by)} (${m.channel === 'api' ? 'API' : 'manual'})`, m.outcome && `resultado: ${m.outcome.replace('_', ' ')}`].filter(Boolean).join(' · ');
    return `<div class="row" style="display:block"><b>${esc(m.client_name)}</b> <span class="tag">${CATEGORIES[m.category]}</span> ${statusTag(m.status)}<p style="white-space:pre-wrap">${esc(m.body)}</p>${issues.length ? `<div class="note">Revise antes de aprovar: ${esc(issues.join(' '))}</div>` : ''}${m.error ? `<div class="note">${esc(m.error)}</div>` : ''}${replies.map(r => `<p><small class="mu">Resposta (${when(r.created_at)}):</small> ${esc(r.body)}</p>`).join('')}<small>${esc(trail)}</small><div class="actions" style="margin-top:8px">${actions(m)}</div></div>`;
  }).join('') : empty(ready() ? 'Nenhuma mensagem neste filtro.' : 'Sem mensagens para exibir.', 'wa')}</section>`;
}

function automation() {
  const s = intel.settings, i = intel.integrations;
  const num = (label, id, key) => field(label, id, { type: 'number', value: s[key], required: true });
  const tpl = k => `<div class="w"><b>Modelo aprovado no WhatsApp: ${CATEGORIES[k]}</b></div>${field('Nome do modelo', `tn-${k}`, { value: s.wa_templates?.[k]?.name })}${areaField('Texto aprovado ({{1}} nome, {{2}} empresa' + (k === 'orcamento' ? ', {{3}} número' : '') + ')', `tb-${k}`, s.wa_templates?.[k]?.body || '', { rows: 2 })}`;
  return `<section class="card settings-card"><h2>Integrações</h2><p>IA para redação: <b>${i.ai ? `configurada (${esc(i.ai)})` : 'desativada'}</b><br>WhatsApp Business: <b>${i.whatsapp && intel.apiChannel ? 'configurado' : 'desativado — envio manual'}</b></p></section>
<form class="card settings-card" id="vi-settings"><h2>Automação</h2><p class="mu">O modo automático só envia quando o WhatsApp Business estiver configurado, houver modelo aprovado e consentimento do contato.</p>
${intel.usage?.automations ? `<p class="mu">Automações ativas: <b>${intel.usage.automations.active} de ${intel.usage.automations.limit}</b> liberadas no seu plano. O banco recusa o que passar disso.</p>` : ''}
<label><input type="checkbox" id="vi-auto" ${s.automation_enabled ? 'checked' : ''}> Permitir envios automáticos nas situações marcadas abaixo</label>
<div class="fg">${Object.entries(CATEGORIES).map(([k, l]) => k === 'reclamacao' ? selectField(l, `r-${k}`, [['aprovacao', 'Aprovação obrigatória']], 'aprovacao') : selectField(l, `r-${k}`, [['aprovacao', 'Com aprovação'], ['automatico', 'Automático'], ['desligado', 'Não enviar automaticamente']], s.rules[k])).join('')}
${num('Cliente inativo após (dias)', 'vi-inactive', 'inactive_days')}${num('Orçamento sem resposta após (dias)', 'vi-wait', 'quote_wait_days')}${num('Intervalo mínimo por contato (dias)', 'vi-gap', 'min_days_between')}${num('Máximo por contato em 30 dias', 'vi-max', 'max_per_contact_30d')}${num('Limite diário da empresa', 'vi-daily', 'daily_limit')}${num('Enviar a partir de (hora)', 'vi-start', 'send_start_hour')}${num('Enviar até (hora)', 'vi-end', 'send_end_hour')}${['reativacao', 'orcamento', 'acompanhamento'].map(tpl).join('')}</div>
<button class="btn p" type="submit" ${ready() ? '' : 'disabled'}>Salvar automação</button></form>`;
}

export function renderIntelligence() {
  const tab = store.state.viTab || 'painel';
  return `<div class="head"><div><h1>Vortan Intelligence</h1><p class="mu">Oportunidades e mensagens a partir dos seus próprios dados.${intel.integrations.ai ? '' : ' Sugestões por regras e modelos; IA desativada.'}</p></div></div>${notice()}${alertNotes()}<div class="chips">${[['painel', 'Painel'], ['mensagens', 'Mensagens'], ['automacao', 'Automação']].map(([k, l]) => `<button class="chip ${tab === k ? 'on' : ''}" data-vtab="${k}">${l}</button>`).join('')}</div>${tab === 'mensagens' ? center() : tab === 'automacao' ? automation() : panel()}`;
}

const reload = async () => { await loadIntel(); store.render(); };

async function prepare(o) {
  const t = intel.settings.wa_templates?.[o.category];
  const body = intel.apiChannel && t?.body ? renderWaTemplate(t.body, templateParams(o.category, { name: o.clientName }, store.data.company, o.quoteId)) : o.body;
  if (await call('vi_create_message', { p_ws: store.workspaceId, p_client_id: o.clientId, p_client_name: o.clientName, p_phone: o.phone, p_category: o.category, p_body: body, p_dedupe_key: o.dedupeKey, p_quote_id: o.quoteId ?? null })) {
    store.toast('Mensagem preparada para aprovação.'); store.state.viTab = 'mensagens'; store.state.msgFilter = 'Pendentes'; await reload();
  }
}

function newMessage() {
  if (!store.data.clients.length) { store.toast('Cadastre um cliente primeiro.'); return; }
  openModal({
    title: 'Nova mensagem', submitLabel: 'Preparar',
    body: `<div class="fg">${selectField('Cliente', 'nm-client', store.data.clients.map(c => [c.id, c.name]), store.data.clients[0].id, { wide: true })}${selectField('Situação', 'nm-cat', Object.entries(CATEGORIES), 'acompanhamento', { wide: true })}${areaField('Mensagem (deixe vazio para usar o texto sugerido)', 'nm-body', '', { rows: 4, attrs: 'maxlength="1000"' })}</div>`,
    onSubmit: async (m, fail) => {
      const c = client(m.querySelector('#nm-client').value), category = m.querySelector('#nm-cat').value, typed = m.querySelector('#nm-body').value.trim();
      if (phoneKey(c.phone).length < 10) return fail('Este cliente não tem telefone válido.');
      const ok = await call('vi_create_message', { p_ws: store.workspaceId, p_client_id: c.id, p_client_name: c.name, p_phone: c.phone, p_category: category, p_body: typed || draftMessage({ category, client: c, company: store.data.company, recoveryText: store.data.message }), p_dedupe_key: `manual:${crypto.randomUUID()}`, p_quote_id: null, p_generator: typed ? 'manual' : 'modelo' });
      if (!ok) return false;
      store.state.viTab = 'mensagens'; store.state.msgFilter = 'Pendentes'; await reload();
    }
  });
}

function history(id) {
  const c = client(id); if (!c) return;
  const key = phoneKey(c.phone), k = contact(key), d = store.data;
  const quotes = d.quotes.filter(q => q.clientId === c.id), msgs = intel.messages.filter(m => m.phone_key === key), replies = intel.interactions.filter(r => r.phone_key === key);
  const lines = [...quotes.map(q => `Orçamento #${q.id} (${q.date}): ${q.description}, ${money(q.total)}, ${q.status}`), ...d.followups.filter(f => f.clientId === c.id).map(f => `Acompanhamento (${f.date}): ${f.reason}, ${f.status}`), ...msgs.map(m => `Mensagem (${when(m.created_at)}): ${STATUS[m.status]} — ${m.body}`), ...replies.map(r => `Resposta (${when(r.created_at)}): ${r.body}`)];
  const consent = k.marketing_consent || 'desconhecido';
  const ui = openModal({
    title: c.name, submitLabel: 'Fechar',
    body: `<p>${clientLink(c)} · sem interação há ${c.lastDays} dias</p><p>Consentimento: ${badge(consent)} ${k.blocked ? badge('Bloqueado') : ''} ${k.complaint_open ? badge('Reclamação aberta') : ''}${k.consent_source ? `<br><small class="mu">${esc(k.consent_source)}</small>` : ''}</p>
${ready() ? `${field('Como o consentimento foi obtido', 'vi-source', { placeholder: 'Ex.: pediu novidades no balcão em 10/12' })}<div class="actions" style="margin:8px 0"><button type="button" class="btn sm" data-c="grant">Registrar consentimento</button><button type="button" class="btn sm" data-c="revoke">Revogar</button><button type="button" class="btn sm" data-c="${k.blocked ? 'unblock' : 'block'}">${k.blocked ? 'Desbloquear' : 'Bloquear contato'}</button>${k.complaint_open ? '<button type="button" class="btn sm" data-c="solved">Reclamação resolvida</button>' : ''}</div>` : ''}
<h2>Histórico</h2>${lines.length ? lines.map(l => `<div class="row"><small>${esc(l)}</small></div>`).join('') : empty('Sem registros para este cliente.')}`
  });
  ui.modal.querySelectorAll('[data-c]').forEach(b => b.onclick = async () => {
    const a = b.dataset.c, source = ui.modal.querySelector('#vi-source').value.trim();
    if (a === 'grant' && !source) return ui.fail('Informe como o consentimento foi obtido.');
    if (a === 'unblock' && !confirmAction('Desbloquear? Faça isso apenas se o próprio cliente pediu.')) return;
    const args = { grant: { p_consent: 'concedido', p_source: source }, revoke: { p_consent: 'revogado', p_source: source }, block: { p_blocked: true, p_source: source }, unblock: { p_blocked: false }, solved: { p_complaint: false } }[a];
    if (await call('vi_set_contact', { p_ws: store.workspaceId, p_phone: c.phone, p_client_id: c.id, ...args })) { ui.close(); store.toast('Contato atualizado.'); await reload(); history(id); }
  });
}

async function act(action, m) {
  if (action === 'approve') { if (await call('vi_approve_message', { p_id: m.id })) await reload(); }
  else if (action === 'reject') { if (confirmAction('Rejeitar esta mensagem?') && await call('vi_reject_message', { p_id: m.id })) await reload(); }
  else if (action === 'sent') { if (confirmAction('Confirma que você enviou a mensagem pelo WhatsApp?') && await call('vi_confirm_manual_send', { p_id: m.id })) await reload(); }
  else if (action === 'won' || action === 'lost') {
    if (await call('vi_set_outcome', { p_id: m.id, p_outcome: action === 'won' ? 'recuperado' : 'sem_interesse' })) { if (action === 'won') { touchClient(store.data, m.client_id); store.save(); } await reload(); }
  } else if (action === 'edit') {
    const ui = openModal({
      title: 'Editar mensagem', body: `${areaField('Mensagem', 'ed-body', m.body, { rows: 6, attrs: 'maxlength="1000" required' })}${intel.integrations.ai && (!intel.usage || paidAI(intel.usage.ai)) ? '<button type="button" class="btn sm" id="ed-ai">Sugerir texto com IA</button>' : ''}`,
      onSubmit: async el => { if (!await call('vi_edit_message', { p_id: m.id, p_body: el.querySelector('#ed-body').value })) return false; await reload(); }
    });
    const ai = ui.modal.querySelector('#ed-ai');
    if (ai) ai.onclick = async () => { ai.disabled = true; const r = await generateWithAI({ clientId: Number(m.client_id), category: m.category, quoteId: m.quote_id }); ai.disabled = false; if (r.text) ui.modal.querySelector('#ed-body').value = r.text; else ui.fail(`${r.error} Mantido o texto atual.`); await loadIntel(); };
  } else if (action === 'reply') {
    openModal({
      title: 'Registrar resposta', body: `${areaField('O que o cliente respondeu', 'rp-body', '', { rows: 4, attrs: 'maxlength="2000" required' })}<label><input type="checkbox" id="rp-complaint"> É uma reclamação</label><label><input type="checkbox" id="rp-out"> Pediu para não receber mensagens</label>`,
      onSubmit: async (el, fail) => {
        const body = el.querySelector('#rp-body').value.trim(); if (!body) return fail('Escreva a resposta.');
        if (!await call('vi_record_reply', { p_id: m.id, p_body: body, p_complaint: el.querySelector('#rp-complaint').checked, p_opt_out: el.querySelector('#rp-out').checked })) return false;
        touchClient(store.data, m.client_id); store.save(); await reload();
      }
    });
  }
}

export function bindIntelligence(onFollowup) {
  document.querySelectorAll('[data-vtab]').forEach(b => b.onclick = () => { store.state.viTab = b.dataset.vtab; store.render(); });
  document.querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { store.state.msgFilter = b.dataset.mf; store.render(); });
  const list = opportunities().filter(o => matches(`${o.clientName} ${o.reason}`));
  document.querySelectorAll('[data-prep]').forEach(b => b.onclick = () => { b.disabled = true; prepare(list[Number(b.dataset.prep)]); });
  document.querySelectorAll('[data-hist]').forEach(b => b.onclick = () => history(b.dataset.hist));
  document.querySelectorAll('[data-fu]').forEach(b => b.onclick = () => onFollowup({ clientId: Number(b.dataset.fu) }));
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act, intel.messages.find(m => m.id === b.dataset.id)));
  if ($('#vi-new')) $('#vi-new').onclick = newMessage;
  if ($('#ai-buy')) $('#ai-buy').onclick = e => buyCredits(e.currentTarget);
  if ($('#ai-history')) $('#ai-history').onclick = aiHistory;
  const form = $('#vi-settings');
  if (form) form.onsubmit = async e => {
    e.preventDefault();
    const n = id => Number($(id).value);
    const wa = {};
    ['reativacao', 'orcamento', 'acompanhamento'].forEach(k => { const name = $(`#tn-${k}`).value.trim(), body = $(`#tb-${k}`).value.trim(); if (name && body) wa[k] = { name, body, language: 'pt_BR' }; });
    const p = { automation_enabled: $('#vi-auto').checked, rules: Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, $(`#r-${k}`).value])), inactive_days: n('#vi-inactive'), quote_wait_days: n('#vi-wait'), min_days_between: n('#vi-gap'), max_per_contact_30d: n('#vi-max'), daily_limit: n('#vi-daily'), send_start_hour: n('#vi-start'), send_end_hour: n('#vi-end'), wa_templates: wa };
    if (await call('vi_save_settings', { p_ws: store.workspaceId, p })) { store.toast('Automação salva.'); await reload(); }
  };
}
