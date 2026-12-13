import { store } from '../lib/store.js';
import { esc, validEmail, validDoc, validPhone, initials, normText, nextId } from '../lib/util.js';
import { icon, field, selectField, areaField, openModal, confirmAction } from '../lib/ui.js';
import { TEMPLATE_KINDS, TEMPLATE_VARS } from '../lib/model.js';
import { uploadLogo, loadLogo, removeLogoFile, clearLogo } from '../lib/logo.js';

const $ = s => document.querySelector(s);

// Avatar do topo: logo da empresa quando existe; senão, iniciais do nome.
export function paintBrand() {
  const d = store.data, av = document.querySelector('.av'); if (!av) return;
  $('#co').textContent = d.company;
  if (store.logo.url) { av.style.backgroundImage = `url("${store.logo.url}")`; av.style.backgroundSize = 'cover'; av.style.backgroundPosition = 'center'; av.textContent = ''; av.setAttribute('aria-label', d.company); }
  else { av.style.backgroundImage = ''; av.textContent = initials(d.company); }
}

export function renderSettings() {
  const { data: d, user } = store, p = d.profile;
  const logo = store.logo.url ? `<img src="${esc(store.logo.url)}" alt="Logotipo da empresa" style="max-width:100%;max-height:100%;object-fit:contain">` : `<span class="mu">${icon('image')}</span>`;
  return `<div class="head"><div><h1>Configurações</h1><p class="mu">Dados da empresa, mensagens e conta.</p></div></div>
<section class="card settings-card"><h2>Empresa</h2><p class="mu">Estes dados e o logotipo aparecem automaticamente nos próximos PDFs.</p>
<div class="logo-row"><div class="logo-box" id="logo-box">${logo}</div><div class="actions"><button class="btn" type="button" id="logo-pick">${icon('image')}${store.logo.url || p.logoPath ? 'Trocar logotipo' : 'Enviar logotipo'}</button>${p.logoPath ? '<button class="btn" type="button" id="logo-remove">Remover</button>' : ''}<input type="file" id="logo-file" accept="image/png,image/jpeg,image/webp" hidden><small class="mu">PNG, JPG ou WebP, até 5 MB.</small></div></div>
<form id="company-form" novalidate><div class="fg">${field('Nome da empresa', 'company', { value: d.company, required: true, attrs: 'maxlength="120"', wide: true })}${field('E-mail da empresa', 'co-email', { value: p.email, type: 'email', attrs: 'maxlength="120"' })}${field('Telefone', 'co-phone', { value: p.phone, type: 'tel', attrs: 'maxlength="30"' })}${field('CPF / CNPJ', 'co-doc', { value: p.document, attrs: 'maxlength="20"' })}${field('Site', 'co-site', { value: p.website, attrs: 'maxlength="120"' })}${field('Endereço', 'co-addr', { value: p.address, wide: true, attrs: 'maxlength="200"' })}${field('Validade padrão dos orçamentos (dias)', 'co-validity', { value: p.quoteValidityDays, type: 'number', attrs: 'min="1" max="365"' })}${areaField('Condições padrão do orçamento (aparecem no PDF)', 'co-terms', p.quoteTerms, { rows: 4, attrs: 'maxlength="1500" placeholder="Ex.: Pagamento em até 3x no cartão. Prazo de entrega a combinar."' })}</div><p class="auth-feedback" id="company-error" role="alert"></p><button class="btn p" id="save-settings" type="submit">Salvar configurações</button></form></section>
<section class="card settings-card"><div class="ph"><h2>Mensagens e modelos</h2><button class="btn sm" id="new-template">${icon('plus')}Novo modelo</button></div><p class="mu">Edite os modelos prontos ou crie os seus. Eles aparecem ao enviar mensagens por WhatsApp.</p>${d.templates.map(t => `<div class="row"><div><b>${esc(t.name)}</b> <span class="tag">${esc(TEMPLATE_KINDS[t.kind])}</span><br><small class="mu">${esc(t.text.length > 110 ? t.text.slice(0, 110) + '…' : t.text)}</small></div><button class="btn sm" data-tpl-edit="${t.id}">Editar</button><button class="btn sm" data-tpl-del="${t.id}" aria-label="Excluir modelo">×</button></div>`).join('')}</section>
<section class="card settings-card"><h2>Conta</h2><p class="mu">Conectado como <b>${esc(user?.email || '')}</b></p>
<form id="email-form" class="fg" style="margin-top:12px">${field('Novo e-mail de acesso', 'acc-email', { type: 'email', required: true, attrs: 'autocomplete="email" maxlength="120"' })}<div style="align-self:end"><button class="btn" type="submit">Alterar e-mail</button></div></form>
<form id="pass-form" class="fg">${field('Nova senha', 'acc-pass', { type: 'password', required: true, attrs: 'autocomplete="new-password" minlength="8"' })}${field('Confirmar nova senha', 'acc-pass2', { type: 'password', required: true, attrs: 'autocomplete="new-password" minlength="8"' })}<div class="w"><button class="btn" type="submit">Alterar senha</button></div></form><p class="auth-feedback" id="account-error" role="alert"></p>
<label style="margin-top:8px">Aparência</label><div class="chips"><button class="chip" data-theme="light">Claro</button><button class="chip" data-theme="dark">Escuro</button></div>
<p class="mu">Os dados desta empresa ficam sincronizados na nuvem e protegidos por acesso individual.</p><button class="btn" id="logout" type="button">Sair da conta</button></section>`;
}

export function bindSettings({ onLogout, theme }) {
  const d = store.data, p = d.profile, err = $('#company-error');
  document.querySelectorAll('[data-theme]').forEach(b => b.onclick = () => theme(b.dataset.theme));
  $('#logout').onclick = onLogout;

  $('#company-form').onsubmit = e => {
    e.preventDefault();
    const v = { company: $('#company').value.trim(), email: $('#co-email').value.trim(), phone: $('#co-phone').value.trim(), document: $('#co-doc').value.trim(), website: $('#co-site').value.trim(), address: $('#co-addr').value.trim(), days: Number($('#co-validity').value), terms: $('#co-terms').value.trim() };
    if (!v.company) { err.textContent = 'Informe o nome da empresa.'; return; }
    if (v.email && !validEmail(v.email)) { err.textContent = 'E-mail da empresa inválido.'; return; }
    if (v.phone && !validPhone(v.phone)) { err.textContent = 'Telefone inválido. Use DDD + número.'; return; }
    if (v.document && !validDoc(v.document)) { err.textContent = 'CPF/CNPJ inválido. Confira os números.'; return; }
    if (!Number.isInteger(v.days) || v.days < 1 || v.days > 365) { err.textContent = 'A validade padrão deve estar entre 1 e 365 dias.'; return; }
    err.textContent = '';
    d.company = v.company; Object.assign(p, { email: v.email, phone: v.phone, document: v.document, website: v.website, address: v.address, quoteValidityDays: v.days, quoteTerms: v.terms });
    paintBrand(); store.save(); store.toast('Configurações salvas.');
  };

  // logotipo: envia ao Storage na hora, grava só o caminho nos dados
  $('#logo-pick').onclick = () => $('#logo-file').click();
  $('#logo-file').onchange = async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    const btn = $('#logo-pick'); btn.disabled = true;
    try {
      const old = p.logoPath, path = await uploadLogo(file);
      p.logoPath = path; await loadLogo(path); store.save(); await removeLogoFile(old);
      store.toast('Logotipo atualizado. Os próximos PDFs já usam esta imagem.'); paintBrand(); store.render();
    } catch (ex) { store.toast(ex.message || 'Não foi possível enviar o logotipo.'); btn.disabled = false; }
  };
  const rm = $('#logo-remove');
  if (rm) rm.onclick = async () => {
    if (!confirmAction('Remover o logotipo? Os próximos PDFs sairão sem imagem.')) return;
    const old = p.logoPath; p.logoPath = ''; clearLogo(); store.save(); await removeLogoFile(old); paintBrand(); store.toast('Logotipo removido.'); store.render();
  };

  // modelos de mensagem
  $('#new-template').onclick = () => templateModal();
  document.querySelectorAll('[data-tpl-edit]').forEach(b => b.onclick = () => templateModal(d.templates.find(t => t.id === Number(b.dataset.tplEdit))));
  document.querySelectorAll('[data-tpl-del]').forEach(b => b.onclick = () => {
    const t = d.templates.find(x => x.id === Number(b.dataset.tplDel));
    if (d.templates.length <= 1) { store.toast('Mantenha ao menos um modelo.'); return; }
    if (!confirmAction(`Excluir o modelo "${t.name}"?`)) return;
    d.templates = d.templates.filter(x => x !== t); store.save(); store.toast('Modelo excluído.'); store.render();
  });

  // conta (Supabase Auth)
  const accErr = $('#account-error'), sb = store.supabase;
  $('#email-form').onsubmit = async e => {
    e.preventDefault(); accErr.textContent = '';
    const email = $('#acc-email').value.trim();
    if (!validEmail(email)) { accErr.textContent = 'Informe um e-mail válido.'; return; }
    if (email.toLowerCase() === String(store.user?.email || '').toLowerCase()) { accErr.textContent = 'Este já é o e-mail da conta.'; return; }
    const { error } = await sb.auth.updateUser({ email });
    if (error) { accErr.textContent = 'Não foi possível alterar o e-mail. Tente novamente.'; return; }
    $('#acc-email').value = ''; store.toast('Enviamos um link de confirmação para o novo e-mail. A troca vale após confirmar.');
  };
  $('#pass-form').onsubmit = async e => {
    e.preventDefault(); accErr.textContent = '';
    const a = $('#acc-pass').value, b = $('#acc-pass2').value;
    if (a.length < 8) { accErr.textContent = 'A senha deve ter pelo menos 8 caracteres.'; return; }
    if (a !== b) { accErr.textContent = 'As senhas não conferem.'; return; }
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) { accErr.textContent = error.code === 'same_password' ? 'A nova senha deve ser diferente da atual.' : 'Não foi possível alterar a senha. Saia, entre novamente e tente de novo.'; return; }
    $('#acc-pass').value = $('#acc-pass2').value = ''; store.toast('Senha alterada.');
  };
}

function templateModal(t = null) {
  const d = store.data, kind0 = t?.kind || 'geral';
  const hint = k => TEMPLATE_VARS[k].map(v => `<button type="button" class="chip" data-var="${v}">{${v}}</button>`).join('');
  const ui = openModal({
    title: t ? 'Editar modelo' : 'Novo modelo', submitLabel: 'Salvar modelo',
    body: `<div class="fg">${field('Nome do modelo', 'tp-name', { value: t?.name, required: true, wide: true, attrs: 'maxlength="80"' })}${selectField('Tipo', 'tp-kind', Object.entries(TEMPLATE_KINDS), kind0, { wide: true })}${areaField('Mensagem', 'tp-text', t?.text || '', { rows: 5, attrs: 'maxlength="1000" required' })}</div><label>Variáveis disponíveis (clique para inserir)</label><div class="chips" id="tp-vars">${hint(kind0)}</div>`,
    onSubmit: (m, fail) => {
      const rec = { name: m.querySelector('#tp-name').value.trim(), kind: m.querySelector('#tp-kind').value, text: m.querySelector('#tp-text').value.trim() };
      if (!rec.name) return fail('Informe o nome do modelo.');
      if (!rec.text) return fail('Escreva a mensagem.');
      const unknown = [...rec.text.matchAll(/\{(\w+)\}/g)].map(x => x[1]).find(v => !TEMPLATE_VARS[rec.kind].includes(v));
      if (unknown) return fail(`A variável {${unknown}} não existe para o tipo "${TEMPLATE_KINDS[rec.kind]}".`);
      if (d.templates.some(x => x !== t && normText(x.name) === normText(rec.name))) return fail('Já existe um modelo com este nome.');
      if (t) Object.assign(t, rec); else d.templates.push({ id: nextId(d.templates), ...rec });
      store.save(); store.toast('Modelo salvo.'); store.render();
    }
  });
  const m = ui.modal, ta = m.querySelector('#tp-text'), box = m.querySelector('#tp-vars');
  const wire = () => box.querySelectorAll('[data-var]').forEach(b => b.onclick = () => { const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s, ins = `{${b.dataset.var}}`; ta.value = ta.value.slice(0, s) + ins + ta.value.slice(e); ta.focus(); ta.selectionStart = ta.selectionEnd = s + ins.length; });
  wire(); m.querySelector('#tp-kind').onchange = e => { box.innerHTML = hint(e.target.value); wire(); };
}
