import { store } from '../lib/store.js';
import { esc, money, validEmail, validPhone, validDoc, findDuplicateClient, nextId, todayISO, phoneKey, round2 } from '../lib/util.js';
import { icon, badge, empty, matches, clientLink, field, areaField, openModal, confirmAction } from '../lib/ui.js';
import { openMessage } from '../lib/message.js';

const $ = s => document.querySelector(s);
const byId = id => store.data.clients.find(c => c.id === Number(id));

export function renderClients() {
  const list = store.data.clients.filter(c => matches(`${c.name} ${c.phone} ${c.email || ''} ${c.document || ''}`));
  return `<div class="head"><div><h1>Clientes</h1><p class="mu">Centralize os dados e o histórico de cada cliente.</p></div><a class="btn p" href="#clientes-novo">${icon('plus')}Novo cliente</a></div><div class="card">${list.length ? `<div class="tw"><table><thead><tr><th>Cliente</th><th>Telefone</th><th>Última movimentação</th><th>Orçamentos</th><th></th></tr></thead><tbody>${list.map(c => `<tr><td><b>${clientLink(c)}</b></td><td>${esc(c.phone)}${c.email ? `<br><small class="mu">${esc(c.email)}</small>` : ''}</td><td>${c.lastDays === 0 ? 'Hoje' : `há ${c.lastDays} dias`}</td><td>${store.data.quotes.filter(q => q.clientId === c.id).length}</td><td><a class="btn sm" href="#cliente-${c.id}">Detalhes</a></td></tr>`).join('')}</tbody></table></div>` : empty('Nenhum cliente encontrado.', 'users')}</div>`;
}

export function clientForm(c = null) {
  return `<div class="head"><div><h1>${c ? 'Editar cliente' : 'Novo cliente'}</h1><p class="mu">Adicione os dados manualmente ou selecione um contato.</p></div><a class="btn" href="#clientes">← Voltar</a></div><form class="card" id="client-form"><p class="mu">A agenda só será consultada quando você tocar no botão. Nenhum contato será importado automaticamente.</p><button type="button" class="btn" id="pick-contact" style="margin-bottom:16px">${icon('contact')}Selecionar dos contatos</button><div class="fg">${field('Nome', 'cn', { value: c?.name, required: true, attrs: 'maxlength="120"' })}${field('Telefone / WhatsApp', 'ct', { value: c?.phone, type: 'tel', required: true, placeholder: '(27) 99999-9999', attrs: 'maxlength="30"' })}${field('E-mail', 'ce', { value: c?.email, type: 'email', placeholder: 'cliente@email.com', attrs: 'maxlength="120"' })}${field('CPF / CNPJ', 'cd', { value: c?.document, attrs: 'maxlength="20" inputmode="numeric"' })}${field('Endereço', 'ca', { value: c?.address, wide: true, attrs: 'maxlength="200"' })}${areaField('Observações', 'notes', c?.notes || '')}</div><p class="auth-feedback" id="form-error" role="alert"></p><button class="btn p" type="submit">Confirmar cadastro</button></form>`;
}

const readClient = () => ({ name: $('#cn').value.trim(), phone: $('#ct').value.trim(), email: $('#ce').value.trim(), document: $('#cd').value.trim(), address: $('#ca').value.trim(), notes: $('#notes').value.trim() });

// Retorna mensagem de erro ou ''. Duplicidade: mesmo telefone, e-mail ou documento.
function checkClient(values, ignoreId) {
  if (!values.name) return 'Informe o nome do cliente.';
  if (!validPhone(values.phone)) return 'Informe um telefone válido com DDD.';
  if (values.email && !validEmail(values.email)) return 'E-mail inválido.';
  if (values.document && !validDoc(values.document)) return 'CPF/CNPJ inválido. Confira os números.';
  return '';
}
function dupHtml(values, ignoreId) {
  const dup = findDuplicateClient(store.data.clients, values, ignoreId);
  return dup ? `Já existe um cliente com este ${dup.field}: <a href="#cliente-${dup.client.id}">${esc(dup.client.name)}</a>.` : '';
}

export function bindClientForm(p) {
  const id = p.startsWith('cliente-editar-') ? Number(p.split('-').at(-1)) : null;
  const err = $('#form-error');
  $('#pick-contact').onclick = pickContact;
  // Aviso imediato (sem bloquear) quando o dado digitado já pertence a outro cliente.
  ['#ct', '#ce', '#cd'].forEach(sel => $(sel).addEventListener('change', () => { err.innerHTML = dupHtml(readClient(), id); }));
  $('#client-form').onsubmit = e => {
    e.preventDefault();
    const values = readClient(), msg = checkClient(values, id) || '';
    if (msg) { err.textContent = msg; return; }
    const dup = dupHtml(values, id);
    if (dup) { err.innerHTML = dup; return; }
    let saved;
    if (id) { saved = byId(id); Object.assign(saved, values); }
    else { saved = { id: nextId(store.data.clients), ...values, contacts: [], lastDays: 0, lastActivity: todayISO(), createdAt: todayISO() }; store.data.clients.unshift(saved); }
    store.save(); store.toast('Cliente salvo.');
    const back = store.state.afterClient; store.state.afterClient = null;
    if (back) { store.state.quoteDraftClient = saved.id; location.hash = back; } else location.hash = '#clientes';
  };
}

export async function pickContact() {
  if (!('contacts' in navigator) || !('ContactsManager' in window)) { store.toast('Este navegador não oferece seleção de contatos. Preencha manualmente.'); return; }
  try {
    let results;
    try { results = await navigator.contacts.select(['name', 'tel', 'email'], { multiple: false }); }
    catch (e) { if (e?.name === 'TypeError') results = await navigator.contacts.select(['name', 'tel'], { multiple: false }); else throw e; }
    if (!results.length) return;
    $('#cn').value = results[0].name?.[0] || ''; $('#ct').value = results[0].tel?.[0] || '';
    if (results[0].email?.[0] && $('#ce')) $('#ce').value = results[0].email[0];
    $('#ct').dispatchEvent(new Event('change'));
    store.toast('Contato preenchido. Confira antes de salvar.');
  } catch (e) { store.toast('Não foi possível acessar os contatos. Você pode preencher manualmente.'); }
}

export function clientDetails(id) {
  const c = byId(id); if (!c) return empty('Cliente não encontrado.', 'users');
  const d = store.data, qs = d.quotes.filter(q => q.clientId === c.id), fs = d.followups.filter(f => f.clientId === c.id);
  const tx = d.transactions.filter(t => t.clientId === c.id && t.type === 'receita');
  const received = round2(tx.filter(t => t.status === 'Pago').reduce((s, t) => s + t.amount, 0)), open = round2(tx.filter(t => t.status !== 'Pago').reduce((s, t) => s + t.amount, 0));
  const info = [c.email && `E-mail: ${esc(c.email)}`, c.document && `CPF/CNPJ: ${esc(c.document)}`, c.address && `Endereço: ${esc(c.address)}`].filter(Boolean).map(l => `<p>${l}</p>`).join('');
  return `<div class="head"><div><h1>${esc(c.name)}</h1><p class="mu">${esc(c.phone)}</p></div><div class="actions"><a class="btn" href="#cliente-editar-${c.id}">Editar</a><button class="btn" id="new-quote-for">Novo orçamento</button><button class="btn p" id="msg-client">${icon('wa')}WhatsApp</button><button class="btn" id="del-client" aria-label="Excluir cliente">${icon('trash')}Excluir</button></div></div><div class="cols"><section class="card"><h2>Informações</h2><p>Última movimentação: ${c.lastDays === 0 ? 'Hoje' : `${c.lastDays} dias atrás`}</p>${info}<p class="mu">${esc(c.notes || 'Sem observações.')}</p></section><section class="card"><h2>Orçamentos</h2><b>${qs.length}</b><p class="mu">Propostas registradas</p></section><section class="card"><h2>Acompanhamentos</h2><b>${fs.length}</b><p class="mu">Registros vinculados</p></section></div>
<div class="cols" style="margin-top:14px"><section class="card span2"><div class="ph"><h2>Contatos</h2><button class="btn sm" id="add-contact">${icon('plus')}Adicionar contato</button></div>${c.contacts.length ? c.contacts.map(k => `<div class="row"><div><b>${esc(k.name)}</b>${k.role ? ` <span class="mu">· ${esc(k.role)}</span>` : ''}<br><small>${[k.phone, k.email].filter(Boolean).map(esc).join(' · ')}</small></div>${k.phone ? `<button class="btn wa sm" data-kwa="${k.id}" aria-label="WhatsApp">${icon('wa')}</button>` : ''}<button class="btn sm" data-kedit="${k.id}">Editar</button><button class="btn sm" data-kdel="${k.id}" aria-label="Excluir contato">×</button></div>`).join('') : empty('Nenhum contato adicional cadastrado.', 'contact')}</section><section class="card"><h2>Financeiro</h2><p>Recebido: <b>${money(received)}</b></p><p>A receber: <b>${money(open)}</b></p></section></div>
<section class="card" style="margin-top:14px"><h2>Histórico de orçamentos</h2>${qs.length ? qs.map(q => `<div class="row"><div><b>#${q.id} · ${esc(q.description)}</b><br><small>${esc(q.date)} · ${money(q.total)}</small></div>${badge(q.status)}<a class="btn sm" href="#orcamento-${q.id}">Abrir</a></div>`).join('') : empty('Este cliente ainda não possui orçamentos.')}</section>`;
}

export function bindClientDetails(p) {
  const c = byId(p.split('-').at(-1)); if (!c) return;
  $('#msg-client').onclick = () => openMessage({ client: c, kind: 'geral', title: `Mensagem para ${c.name}` });
  $('#new-quote-for').onclick = () => { store.state.quoteDraftClient = c.id; location.hash = '#orcamentos-novo'; };
  $('#add-contact').onclick = () => contactModal(c);
  document.querySelectorAll('[data-kedit]').forEach(b => b.onclick = () => contactModal(c, c.contacts.find(k => k.id === Number(b.dataset.kedit))));
  document.querySelectorAll('[data-kwa]').forEach(b => b.onclick = () => { const k = c.contacts.find(x => x.id === Number(b.dataset.kwa)); openMessage({ client: { ...c, name: k.name, phone: k.phone }, kind: 'geral', title: `Mensagem para ${k.name}` }); });
  document.querySelectorAll('[data-kdel]').forEach(b => b.onclick = () => {
    const k = c.contacts.find(x => x.id === Number(b.dataset.kdel));
    if (!confirmAction(`Excluir o contato "${k.name}"?`)) return;
    c.contacts = c.contacts.filter(x => x !== k); store.save(); store.toast('Contato excluído.'); store.render();
  });
  $('#del-client').onclick = () => deleteClient(c);
}

function contactModal(client, k = null) {
  openModal({
    title: k ? 'Editar contato' : 'Novo contato',
    body: `<div class="fg">${field('Nome', 'k-name', { value: k?.name, required: true, attrs: 'maxlength="120"', wide: true })}${field('Cargo / função', 'k-role', { value: k?.role, attrs: 'maxlength="80"' })}${field('Telefone / WhatsApp', 'k-phone', { value: k?.phone, type: 'tel', attrs: 'maxlength="30"' })}${field('E-mail', 'k-email', { value: k?.email, type: 'email', wide: true, attrs: 'maxlength="120"' })}</div>`,
    onSubmit: (m, fail) => {
      const v = { name: m.querySelector('#k-name').value.trim(), role: m.querySelector('#k-role').value.trim(), phone: m.querySelector('#k-phone').value.trim(), email: m.querySelector('#k-email').value.trim() };
      if (!v.name) return fail('Informe o nome do contato.');
      if (!v.phone && !v.email) return fail('Informe telefone ou e-mail.');
      if (v.phone && !validPhone(v.phone)) return fail('Telefone inválido. Use DDD + número.');
      if (v.email && !validEmail(v.email)) return fail('E-mail inválido.');
      const same = client.contacts.find(x => x !== k && ((v.phone && phoneKey(x.phone) === phoneKey(v.phone)) || (v.email && String(x.email || '').toLowerCase() === v.email.toLowerCase())));
      if (same) return fail(`O contato "${same.name}" já usa este telefone ou e-mail.`);
      if (k) Object.assign(k, v); else client.contacts.push({ id: nextId(client.contacts), ...v });
      store.save(); store.toast('Contato salvo.'); store.render();
    }
  });
}

function deleteClient(c) {
  const d = store.data, links = [
    [d.quotes.filter(q => q.clientId === c.id).length, 'orçamento(s)'], [d.transactions.filter(t => t.clientId === c.id).length, 'lançamento(s) financeiro(s)'],
    [d.followups.filter(f => f.clientId === c.id).length, 'acompanhamento(s)'], [d.tasks.filter(t => t.clientId === c.id).length, 'tarefa(s)'],
    [d.projects.filter(t => t.clientId === c.id).length, 'projeto(s)'], [d.events.filter(t => t.clientId === c.id).length, 'compromisso(s)']
  ].filter(x => x[0]);
  if (links.length) { store.toast(`Não é possível excluir: há ${links.map(x => `${x[0]} ${x[1]}`).join(', ')} vinculado(s). Remova-os antes.`); return; }
  if (!confirmAction(`Excluir o cliente "${c.name}"? Esta ação não pode ser desfeita.`)) return;
  d.clients = d.clients.filter(x => x !== c); store.save(); store.toast('Cliente excluído.'); location.hash = '#clientes';
}
