import { store } from '../lib/store.js';
import { esc, money, round2, todayISO, addDays, validISO, fmtDate, nextId, validEmail, validPhone, findDuplicateClient, normText } from '../lib/util.js';
import { icon, badge, empty, matches, datalist, openModal, confirmAction } from '../lib/ui.js';
import { openMessage } from '../lib/message.js';
import { downloadQuotePdf } from '../lib/docs.js';
import { touchClient } from '../lib/model.js';

const $ = s => document.querySelector(s);
const client = id => store.data.clients.find(c => c.id === Number(id));
export const quote = id => store.data.quotes.find(q => q.id === Number(id));
export const QUOTE_STATUS = ['Aberto', 'Enviado', 'Aguardando resposta', 'Aprovado', 'Recusado'];
const brToday = () => new Date().toLocaleDateString('pt-BR');

export function renderQuotes() {
  const { state, data } = store;
  const list = data.quotes.filter(q => (state.quoteFilter === 'Todos' || q.status === state.quoteFilter) && matches(`${q.id} ${q.description} ${client(q.clientId)?.name || ''}`));
  return `<div class="head"><div><h1>Orçamentos</h1><p class="mu">Crie propostas e acompanhe cada negociação.</p></div><a class="btn p" href="#orcamentos-novo">${icon('plus')}Novo orçamento</a></div><div class="chips">${['Todos', ...QUOTE_STATUS].map(s => `<button class="chip ${state.quoteFilter === s ? 'on' : ''}" data-qfilter="${s}">${s}</button>`).join('')}</div><div class="card">${list.length ? `<div class="tw"><table><thead><tr><th>Número</th><th>Cliente</th><th>Descrição</th><th>Data</th><th>Valor</th><th>Status</th><th></th></tr></thead><tbody>${list.map(q => `<tr><td>#${q.id}</td><td>${esc(client(q.clientId)?.name || '—')}</td><td>${esc(q.description)}</td><td>${esc(q.date)}</td><td>${money(q.total)}</td><td>${badge(q.status)}</td><td><a class="btn sm" href="#orcamento-${q.id}">Abrir</a></td></tr>`).join('')}</tbody></table></div>` : empty('Nenhum orçamento encontrado.')}</div>`;
}

export function itemRow(i = {}) {
  return `<div class="items quote-item"><input class="in item-name" aria-label="Nome do item" placeholder="Serviço ou produto" list="item-catalog" maxlength="150" value="${esc(i.name || '')}" required><input class="in item-qty" aria-label="Quantidade" type="number" min="0.01" step="any" value="${i.qty || 1}" required><input class="in item-price" aria-label="Valor unitário" type="number" min="0" step=".01" value="${i.price ?? ''}" placeholder="R$" required><button type="button" class="btn sm remove-item" aria-label="Remover item">×</button></div>`;
}

// Itens já usados em orçamentos anteriores (o mais recente vale): alimentam a lista de sugestões e o preço automático.
function itemCatalog() {
  const map = new Map();
  store.data.quotes.forEach(q => (q.items || []).forEach(i => { const k = normText(i.name); if (k && !map.has(k)) map.set(k, { name: i.name, price: i.price }); }));
  return map;
}

export function quoteForm(q = null) {
  const d = store.data, editing = !!q;
  if (!d.clients.length) {
    return `<div class="head"><div><h1>Novo orçamento</h1><p class="mu">Preencha os dados da proposta.</p></div><a class="btn" href="#orcamentos">← Voltar</a></div><section class="card">${empty('Cadastre um cliente antes de criar o orçamento.', 'users')}<div style="text-align:center"><button class="btn p" id="go-new-client">${icon('plus')}Cadastrar cliente</button></div></section>`;
  }
  const draft = !editing && store.state.quoteDraftClient ? client(store.state.quoteDraftClient) : null;
  if (!editing) store.state.quoteDraftClient = null;
  const cur = q ? client(q.clientId) : draft;
  const validity = q?.validity || addDays(todayISO(), Number(d.profile.quoteValidityDays) || 7);
  return `<div class="head"><div><h1>${editing ? 'Editar orçamento' : 'Novo orçamento'}</h1><p class="mu">Preencha os dados da proposta.</p></div><a class="btn" href="#orcamentos">← Voltar</a></div><form class="card" id="quote-form"><div class="fg"><div><label for="qc">Cliente</label><select class="in" id="qc" required><option value="">Selecione um cliente</option>${d.clients.map(c => `<option value="${c.id}" ${cur?.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div><div><label for="qv">Validade</label><input class="in" id="qv" type="date" value="${validity}" required></div><div><label for="qphone">Telefone para contato</label><input class="in" id="qphone" type="tel" maxlength="30" value="${esc(q?.contactPhone ?? cur?.phone ?? '')}"></div><div><label for="qemail">E-mail para contato</label><input class="in" id="qemail" type="email" maxlength="120" value="${esc(q?.contactEmail ?? cur?.email ?? '')}"></div><div class="w"><small class="mu"><label style="display:inline-flex;gap:6px;align-items:center;font-weight:400;margin:0"><input type="checkbox" id="qupdate"> Atualizar também o cadastro do cliente com estes dados</label></small></div><div class="w"><label for="qd">Descrição</label><input class="in" id="qd" required maxlength="200" value="${esc(q?.description || '')}" placeholder="Ex.: Revisão completa"></div></div>${datalist('item-catalog', [...itemCatalog().values()].map(i => i.name))}<label>Itens e serviços</label><div id="quote-items">${(q?.items || [{ name: '', qty: 1, price: '' }]).map(itemRow).join('')}</div><button type="button" class="btn sm" id="add-item">${icon('plus')}Adicionar item</button><div class="fg" style="margin-top:16px"><div><label for="discount">Desconto (R$)</label><input class="in" id="discount" type="number" min="0" step=".01" value="${q?.discount || 0}"></div><div><label for="qstatus">Status</label><select class="in" id="qstatus">${QUOTE_STATUS.map(s => `<option ${q?.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div><div class="w"><label for="qnotes">Observações</label><textarea class="in" id="qnotes" rows="3" maxlength="1000">${esc(q?.notes || '')}</textarea></div></div><div class="tot">Total: <span id="quote-total">${money(q?.total || 0)}</span></div><p class="auth-feedback" id="form-error" role="alert"></p><button class="btn p" type="submit">${editing ? 'Salvar alterações' : 'Salvar orçamento'}</button></form>`;
}

export function bindQuoteForm(p) {
  if ($('#go-new-client')) { $('#go-new-client').onclick = () => { store.state.afterClient = '#orcamentos-novo'; location.hash = '#clientes-novo'; }; return; }
  const d = store.data, id = p.startsWith('orcamento-editar-') ? Number(p.split('-').at(-1)) : null, q = id ? quote(id) : null;
  const err = $('#form-error'), catalog = itemCatalog();
  const total = () => {
    let sum = 0;
    document.querySelectorAll('.quote-item').forEach(r => sum += (Number(r.querySelector('.item-qty').value) || 0) * (Number(r.querySelector('.item-price').value) || 0));
    sum = Math.max(0, round2(sum - (Number($('#discount').value) || 0)));
    $('#quote-total').textContent = money(sum); return sum;
  };
  const attach = () => document.querySelectorAll('.quote-item').forEach(r => {
    r.querySelectorAll('input').forEach(i => i.oninput = total);
    // Preço automático: nome já usado antes → preenche o último valor, editável.
    const name = r.querySelector('.item-name'), price = r.querySelector('.item-price');
    name.onchange = () => { const hit = catalog.get(normText(name.value)); if (hit && (price.value === '' || price.dataset.auto === '1')) { price.value = hit.price; price.dataset.auto = '1'; total(); } };
    price.addEventListener('input', () => { delete price.dataset.auto; });
    r.querySelector('.remove-item').onclick = () => { if (document.querySelectorAll('.quote-item').length > 1) { r.remove(); total(); } };
  });
  attach();
  $('#add-item').onclick = () => { $('#quote-items').insertAdjacentHTML('beforeend', itemRow()); attach(); total(); };
  $('#discount').oninput = total; total();

  // Cliente escolhido → telefone/e-mail preenchidos (só troca se o usuário não os tiver alterado).
  let prev = client($('#qc').value);
  $('#qc').onchange = () => {
    const next = client($('#qc').value);
    [['#qphone', 'phone'], ['#qemail', 'email']].forEach(([sel, key]) => { const el = $(sel); if (el.value === '' || el.value === (prev?.[key] || '')) el.value = next?.[key] || ''; });
    prev = next;
  };

  $('#quote-form').onsubmit = e => {
    e.preventDefault();
    const c = client($('#qc').value);
    if (!c) { err.textContent = 'Selecione o cliente.'; return; }
    if (!validISO($('#qv').value)) { err.textContent = 'Informe uma data de validade válida.'; return; }
    const phone = $('#qphone').value.trim(), email = $('#qemail').value.trim();
    if (phone && !validPhone(phone)) { err.textContent = 'Telefone de contato inválido.'; return; }
    if (email && !validEmail(email)) { err.textContent = 'E-mail de contato inválido.'; return; }
    const items = [...document.querySelectorAll('.quote-item')].map(r => ({ name: r.querySelector('.item-name').value.trim(), qty: Number(r.querySelector('.item-qty').value), price: Number(r.querySelector('.item-price').value) }));
    if (!items.length || items.some(i => !i.name || !(i.qty > 0) || !(i.price >= 0) || !Number.isFinite(i.price))) { err.textContent = 'Confira os itens do orçamento.'; return; }
    const subtotal = items.reduce((s, i) => s + i.qty * i.price, 0), discount = Number($('#discount').value) || 0;
    if (discount < 0 || discount > subtotal) { err.textContent = 'O desconto não pode ser maior que o valor dos itens.'; return; }
    if ($('#qupdate').checked) {
      const dup = findDuplicateClient(d.clients, { phone, email }, c.id);
      if (dup) { err.textContent = `Não foi possível atualizar o cliente: ${dup.field} já cadastrado em "${dup.client.name}".`; return; }
      if (phone) c.phone = phone; if (email) c.email = email;
    }
    const record = {
      id: id || Math.max(1048, ...d.quotes.map(x => x.id)) + 1, clientId: c.id, description: $('#qd').value.trim(), date: q?.date || brToday(), createdAt: q?.createdAt || todayISO(),
      validity: $('#qv').value, items, discount, total: total(), status: $('#qstatus').value, notes: $('#qnotes').value.trim(), contactPhone: phone, contactEmail: email
    };
    if (q) Object.assign(q, record); else d.quotes.unshift(record);
    touchClient(d, c.id); store.save(); store.toast('Orçamento salvo.'); location.hash = `#orcamento-${record.id}`;
  };
}

export function quoteDetails(id) {
  const q = quote(id); if (!q) return empty('Orçamento não encontrado.');
  const c = client(q.clientId), linked = store.data.transactions.find(t => t.quoteId === q.id);
  return `<div class="head"><div><h1>Orçamento #${q.id}</h1><p class="mu">${esc(c?.name || 'Cliente')} · ${esc(q.date)}</p></div><div class="actions"><a class="btn" href="#orcamento-editar-${q.id}">Editar</a><button class="btn p" id="pdf-quote">${icon('download')}Baixar PDF</button><button class="btn" id="print-quote">Imprimir</button></div></div><section class="card"><div class="ph"><h2>${esc(q.description)}</h2>${badge(q.status)}</div><p>Cliente: <b>${esc(c?.name || '—')}</b></p>${q.contactPhone || q.contactEmail ? `<p class="mu">${[q.contactPhone, q.contactEmail].filter(Boolean).map(esc).join(' · ')}</p>` : ''}<p>Validade: ${esc(fmtDate(q.validity) === '—' ? 'Não informada' : fmtDate(q.validity))}</p><div class="tw"><table><thead><tr><th>Item</th><th>Qtd.</th><th>Unitário</th><th>Total</th></tr></thead><tbody>${q.items.map(i => `<tr><td>${esc(i.name)}</td><td>${esc(i.qty)}</td><td>${money(i.price)}</td><td>${money(i.qty * i.price)}</td></tr>`).join('')}</tbody></table></div><div class="tot">Desconto: ${money(q.discount)}<br>Total: ${money(q.total)}</div><p>${esc(q.notes || '')}</p><div class="actions"><button class="btn wa" id="wa-quote" ${c ? '' : 'disabled'}>${icon('wa')}Compartilhar no WhatsApp</button><button class="btn" id="add-followup">Criar acompanhamento</button>${linked ? '<a class="btn" href="#financeiro">Ver lançamento financeiro</a>' : '<button class="btn" id="make-receivable">Lançar receita</button>'}<button class="btn" id="del-quote" aria-label="Excluir orçamento">${icon('trash')}Excluir</button></div></section>`;
}

// `onFollowup` vem do main.js (o modal de acompanhamento já existia lá).
export function bindQuoteDetails(p, onFollowup) {
  const q = quote(p.split('-').at(-1)); if (!q) return;
  const c = client(q.clientId);
  $('#print-quote').onclick = () => window.print();
  $('#add-followup').onclick = () => onFollowup(q);
  $('#pdf-quote').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await downloadQuotePdf(q); store.toast('PDF gerado.'); }
    catch (err) { console.error(err); store.toast('Não foi possível gerar o PDF.'); }
    finally { b.disabled = false; }
  };
  if (c) $('#wa-quote').onclick = () => openMessage({ client: { ...c, phone: q.contactPhone || c.phone }, kind: 'orcamento', title: `Enviar orçamento #${q.id}`, vars: { numero: q.id, descricao: q.description, valor: money(q.total), validade: fmtDate(q.validity) } });
  const mk = $('#make-receivable');
  if (mk) mk.onclick = () => { store.state.txDraft = { type: 'receita', quoteId: q.id, clientId: q.clientId, amount: q.total, description: `Orçamento #${q.id} - ${q.description}` }; location.hash = '#financeiro'; };
  $('#del-quote').onclick = () => {
    if (!confirmAction(`Excluir o orçamento #${q.id}? Os acompanhamentos ligados a ele também serão removidos.`)) return;
    const d = store.data;
    d.quotes = d.quotes.filter(x => x !== q); d.followups = d.followups.filter(f => f.quoteId !== q.id);
    d.transactions.forEach(t => { if (t.quoteId === q.id) t.quoteId = null; });
    store.save(); store.toast('Orçamento excluído.'); location.hash = '#orcamentos';
  };
}
