import './style.css';
import { createClient } from '@supabase/supabase-js';
import { store } from './lib/store.js';
import { esc, money, todayISO, addDays, fmtDate, brToISO } from './lib/util.js';
import { icon, badge, empty, matches, clientLink } from './lib/ui.js';
import { normalize, refreshDays } from './lib/model.js';
import { recoveryUrl } from './lib/message.js';
import { loadLogo, clearLogo } from './lib/logo.js';
import { renderClients, clientForm, bindClientForm, clientDetails, bindClientDetails } from './modules/clients.js';
import { renderQuotes, quoteForm, bindQuoteForm, quoteDetails, bindQuoteDetails, quote } from './modules/quotes.js';
import { renderFinance, bindFinance, summarize } from './modules/finance.js';
import { renderTasks, bindTasks } from './modules/tasks.js';
import { renderAgenda, bindAgenda, itemsOn } from './modules/agenda.js';
import { renderReports, bindReports } from './modules/reports.js';
import { renderSettings, bindSettings, paintBrand } from './modules/settings.js';
import { renderIntelligence, bindIntelligence, homeCard } from './modules/intelligence.js';
import { isAdmin, checkAdmin, resetAdmin, renderAdmin, bindAdmin, loadAdmin } from './modules/admin.js';
import { intel, loadIntel, resetIntel, isBlocked } from './intelligence/api.js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const supabase = SUPABASE_URL && SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let currentUser = null;
let workspaceId = null;
let saveTimer = null;
let saveQueue = Promise.resolve();
let remoteVersion = null;   // updated_at da última leitura/gravação: detecta alterações feitas em outro dispositivo
let saveBlocked = false;    // true enquanto houver conflito não resolvido

const today = () => new Date().toLocaleDateString('pt-BR');
const daysAgo = d => new Date(Date.now() - d * 864e5).toLocaleDateString('pt-BR');
// Dados reais vêm sempre do workspace autenticado no Supabase. Não importar
// automaticamente dados antigos do localStorage para evitar misturar empresas.
let data = normalize({});
store.data = data; store.supabase = supabase;

// Grava o JSON da empresa somente se ninguém o alterou desde a última leitura (evita sobrescrever outro dispositivo).
async function persist(snapshot, force = false) {
  if (!currentUser || !workspaceId || saveBlocked) return;
  let q = supabase.from('workspace_data').update({ data: snapshot, updated_at: new Date().toISOString() }).eq('workspace_id', workspaceId);
  if (!force) q = remoteVersion ? q.eq('updated_at', remoteVersion) : q.is('updated_at', null);
  const { data: rows, error } = await q.select('updated_at');
  if (error) { console.error('Falha ao salvar no Supabase:', error); toast('Não foi possível sincronizar. Confira sua conexão.'); return; }
  if (rows?.length) { remoteVersion = rows[0].updated_at; return; }
  // Nenhuma linha atualizada: conflito de versão ou falta de permissão.
  const { data: cur } = await supabase.from('workspace_data').select('updated_at').eq('workspace_id', workspaceId).maybeSingle();
  if (cur && cur.updated_at !== remoteVersion) showConflict();
  else toast('Não foi possível salvar. Saia e entre novamente na conta.');
}
function showConflict() {
  saveBlocked = true;
  const el = $('#conflict'); el.hidden = false;
  el.innerHTML = 'Estes dados foram alterados em outro dispositivo ou aba. <button class="btn sm" id="c-reload" type="button">Recarregar (descarta minhas alterações)</button> <button class="btn sm" id="c-keep" type="button">Manter minhas alterações</button>';
  $('#c-reload').onclick = () => { el.hidden = true; boot(); };
  $('#c-keep').onclick = async () => { el.hidden = true; saveBlocked = false; await persist(structuredClone(data), true); toast('Suas alterações foram salvas.'); };
}
const save = () => {
  if (!currentUser || !workspaceId || !supabase || saveBlocked) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const snapshot = structuredClone(data);
    saveQueue = saveQueue.then(() => persist(snapshot));
  }, 350);
};
const state = store.state;
const $ = s => document.querySelector(s);
const toast = m => { const el = $('#toast'); el.textContent = m; el.classList.add('s'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('s'), 2800) };
store.save = save; store.toast = toast; store.render = () => render();
const pages = [['visao-geral', 'Visão geral', 'home'], ['orcamentos', 'Orçamentos', 'doc'], ['clientes', 'Clientes', 'users'], ['financeiro', 'Financeiro', 'money'], ['tarefas', 'Tarefas', 'tasks'], ['agenda', 'Agenda', 'cal'], ['recuperacao', 'Recuperação', 'rec'], ['acompanhamentos', 'Acompanhamentos', 'pulse'], ['inteligencia', 'Intelligence', 'spark'], ['relatorios', 'Relatórios', 'chart'], ['configuracoes', 'Configurações', 'cog']];
const current = () => location.hash.slice(1) || 'visao-geral';
const client = id => data.clients.find(c => c.id === Number(id));
// Contatos na lista de bloqueio não recebem atalho de mensagem de recuperação.
const waButton = (c, label = '') => isBlocked(c.phone) ? badge('Bloqueado') : `<a class="btn wa sm" target="_blank" rel="noopener" href="${recoveryUrl(c)}">${icon('wa')}${label}</a>`;
function theme(t) { if (t) document.documentElement.dataset.theme = t; const dark = document.documentElement.dataset.theme === 'dark'; $('#th').innerHTML = icon(dark ? 'sun' : 'moon'); localStorage.setItem('vp-theme', dark ? 'dark' : 'light') }
const savedTheme = localStorage.getItem('vp-theme'); if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('#lg').innerHTML = icon('pulse') + '<span>Vortan Pulse</span>'; $('#si').innerHTML = icon('search'); theme();
$('#th').onclick = () => theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// Cartões extras da Visão geral (mesmas classes dos cartões originais).
function homeExtra() {
  const t = todayISO(), soon = addDays(t, 7);
  const due = data.transactions.filter(x => x.status !== 'Pago' && x.dueDate <= soon).sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 4);
  const tasks = data.tasks.filter(x => x.status !== 'Concluída' && x.dueDate && x.dueDate <= t).sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 4);
  const agenda = itemsOn(t, data).filter(i => i.kind === 'evento').slice(0, 4);
  return `<div class="cols" style="margin-top:14px"><section class="card"><div class="ph"><h2>Contas a vencer</h2><a href="#financeiro">Ver todas →</a></div>${due.length ? due.map(x => `<div class="row"><div><b>${esc(x.description)}</b><br><small>${x.type === 'receita' ? 'A receber' : 'A pagar'} · ${money(x.amount)} · ${fmtDate(x.dueDate)}</small></div>${badge(x.dueDate < t ? 'Vencido' : x.type === 'receita' ? 'A receber' : 'A pagar')}</div>`).join('') : empty('Nenhuma conta vencendo nos próximos 7 dias.', 'check')}</section>
<section class="card"><div class="ph"><h2>Tarefas para hoje</h2><a href="#tarefas">Ver todas →</a></div>${tasks.length ? tasks.map(x => `<div class="row"><div><b>${esc(x.title)}</b><br><small>Prazo ${fmtDate(x.dueDate)}</small></div>${badge(x.dueDate < t ? 'Atrasada' : x.status)}</div>`).join('') : empty('Nenhuma tarefa para hoje.', 'check')}</section>
<section class="card"><div class="ph"><h2>Agenda de hoje</h2><a href="#agenda">Abrir →</a></div>${agenda.length ? agenda.map(i => `<div class="row"><div><b>${esc(i.ref.title)}</b><br><small>${esc(i.ref.start || 'Dia todo')}${client(i.ref.clientId) ? ' · ' + esc(client(i.ref.clientId).name) : ''}</small></div>${badge(i.ref.status)}</div>`).join('') : empty('Nada agendado para hoje.', 'cal')}</section></div>`;
}
function renderHome(){const open=data.quotes.filter(q=>['Aberto','Enviado','Aguardando resposta'].includes(q.status)).length, waiting=data.quotes.filter(q=>q.status==='Enviado'||q.status==='Aguardando resposta').length, recover=data.clients.filter(c=>c.lastDays>=30).length,sales=data.quotes.filter(q=>q.status==='Aprovado').reduce((a,q)=>a+q.total,0);
const pending=data.followups.filter(f=>f.status==='Pendente').slice(0,4),recent=data.quotes.slice(0,5),inactive=[...data.clients].filter(c=>c.lastDays>=30).sort((a,b)=>b.lastDays-a.lastDays).slice(0,4);
return `<div class="head"><div><h1>Visão geral</h1><p class="mu">Acompanhe suas oportunidades e próximos contatos.</p></div><a class="btn p" href="#orcamentos-novo">${icon('plus')}Novo orçamento</a></div>
<div class="kpis">${[['doc','Orçamentos em aberto',open],['pulse','Aguardando resposta',waiting],['users','Clientes para recuperar',recover],['doc','Vendas aprovadas',money(sales)]].map(x=>`<div class="card kpi"><div class="ico">${icon(x[0])}</div><div><small>${x[1]}</small><b>${x[2]}</b></div></div>`).join('')}</div>
<div class="cols"><section class="card"><div class="ph"><h2>Acompanhar</h2><a href="#acompanhamentos">Ver todos →</a></div>${pending.length?pending.map(f=>`<div class="row"><div><b>${esc(client(f.clientId)?.name||'Cliente')}</b><br><small>${esc(f.reason)}</small></div>${badge(f.status)}</div>`).join(''):empty('Nenhum retorno pendente.','check')}</section>
<section class="card"><div class="ph"><h2>Orçamentos recentes</h2><a href="#orcamentos">Ver todos →</a></div>${recent.map(q=>`<div class="row"><div><b>#${q.id} · ${esc(q.description)}</b><br><small>${esc(client(q.clientId)?.name||'Cliente')} · ${money(q.total)}</small></div>${badge(q.status)}</div>`).join('')}</section>
<section class="card"><div class="ph"><h2>Clientes para recuperar</h2><a href="#recuperacao">Ver todos →</a></div>${inactive.map(c=>`<div class="row"><div>${clientLink(c)}<br><small>Sem movimentação há ${c.lastDays} dias</small></div>${waButton(c)}</div>`).join('')||empty('Nenhum cliente inativo.','users')}</section></div>${homeExtra()}${homeCard()}`}

function renderRecovery(){const threshold=state.recoveryFilter==='Todos'?30:Number(state.recoveryFilter);const list=data.clients.filter(c=>c.lastDays>=threshold&&matches(`${c.name} ${c.phone}`)).sort((a,b)=>b.lastDays-a.lastDays);return `<div class="head"><div><h1>Recuperação</h1><p class="mu">Encontre clientes que podem voltar a comprar.</p></div></div><div class="chips">${['30','60','90','Todos'].map(v=>`<button class="chip ${state.recoveryFilter===v?'on':''}" data-rfilter="${v}">${v==='Todos'?'Todos':`${v} dias`}</button>`).join('')}</div><section class="card" style="margin-bottom:14px"><label for="rec-tpl">Usar um modelo</label><select class="in" id="rec-tpl" style="margin-bottom:12px"><option value="">Escolher modelo…</option>${data.templates.filter(t=>t.kind==='recuperacao').map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><label for="message">Mensagem sugerida</label><textarea class="in" id="message" rows="3">${esc(data.message)}</textarea><small class="mu">Use {nome} e {empresa}. O envio é manual; o WhatsApp abrirá com o texto preenchido.</small><button class="btn sm" id="save-message" style="margin-top:8px">Salvar mensagem</button></section><section class="card">${list.length?`<div class="tw"><table><thead><tr><th>Cliente</th><th>Último atendimento</th><th>Inatividade</th><th>Prioridade</th><th></th></tr></thead><tbody>${list.map(c=>`<tr><td>${clientLink(c)}<br><small>${esc(c.phone)}</small></td><td>${daysAgo(c.lastDays)}</td><td>${c.lastDays} dias</td><td>${badge(c.lastDays>=90?'Alta':c.lastDays>=60?'Média':'Atenção')}</td><td>${waButton(c, 'WhatsApp')}</td></tr>`).join('')}</tbody></table></div>`:empty('Nenhum cliente neste período.','rec')}</section>`}
function renderFollowups(){return `<div class="head"><div><h1>Acompanhamentos</h1><p class="mu">Organize os retornos e não perca oportunidades.</p></div><button class="btn p" id="new-followup">${icon('plus')}Novo acompanhamento</button></div><section class="card">${data.followups.length?`<div class="tw"><table><thead><tr><th>Cliente</th><th>Orçamento</th><th>Motivo</th><th>Data</th><th>Status</th><th>Ações</th></tr></thead><tbody>${data.followups.map(f=>`<tr><td>${esc(client(f.clientId)?.name||'—')}</td><td>${f.quoteId?`#${f.quoteId}`:'—'}</td><td>${esc(f.reason)}</td><td>${esc(f.date)}</td><td>${badge(f.status)}</td><td class="actions">${f.status==='Pendente'?`<button class="btn sm" data-done="${f.id}">Concluir</button><button class="btn sm" data-snooze="${f.id}">Adiar 2 dias</button>`:''}<button class="btn sm" data-fdel="${f.id}" aria-label="Excluir acompanhamento">×</button></td></tr>`).join('')}</tbody></table></div>`:empty('Nenhum acompanhamento cadastrado.','cal')}</section>`}

function showAuth(message=''){
  $('#auth-screen').hidden=false;$('.app').hidden=true;
  const feedback=$('#auth-feedback');if(feedback)feedback.textContent=message;
}
function showApp(){ $('#auth-screen').hidden=true;$('.app').hidden=false; }
function renderAuth(mode='login'){
  const signup=mode==='signup';
  showAuth('');
  $('#auth-screen').innerHTML=`<form class="auth-card" id="auth-form"><div class="auth-brand">${icon('pulse')}<strong>Vortan Pulse</strong></div><h1>${signup?'Criar sua conta':'Entrar na sua conta'}</h1><p class="mu">${signup?'Crie o espaço de trabalho da sua empresa.':'Acesse os dados da sua empresa.'}</p>${signup?'<label for="auth-company">Nome da empresa</label><input class="in" id="auth-company" autocomplete="organization" required maxlength="120" placeholder="Minha empresa">':''}<label for="auth-email">E-mail</label><input class="in" id="auth-email" type="email" autocomplete="email" required placeholder="voce@empresa.com"><label for="auth-password">Senha</label><input class="in" id="auth-password" type="password" autocomplete="${signup?'new-password':'current-password'}" minlength="8" required placeholder="Mínimo de 8 caracteres"><button class="btn p auth-submit" type="submit">${signup?'Criar conta':'Entrar'}</button><p id="auth-feedback" class="auth-feedback" role="status"></p><p class="auth-switch">${signup?'Já tem conta? <a href="#" id="auth-toggle">Entrar</a>':'Ainda não tem conta? <a href="#" id="auth-toggle">Criar conta</a>'}</p></form>`;
  $('#auth-toggle').onclick=e=>{e.preventDefault();renderAuth(signup?'login':'signup')};
  $('#auth-form').onsubmit=async e=>{
    e.preventDefault();
    const button=$('.auth-submit');button.disabled=true;button.textContent='Aguarde...';
    const email=$('#auth-email').value.trim();const password=$('#auth-password').value;
    let result;
    if(signup){const company=$('#auth-company').value.trim();result=await supabase.auth.signUp({email,password,options:{data:{company_name:company}}});}
    else result=await supabase.auth.signInWithPassword({email,password});
    button.disabled=false;button.textContent=signup?'Criar conta':'Entrar';
    if(result.error){$('#auth-feedback').textContent=result.error.message;return;}
    if(signup&&!result.data.session){$('#auth-feedback').textContent='Conta criada. Confira seu e-mail para confirmar o cadastro e depois entre.';return;}
    await boot();
  };
}

function newFollowup(q=null){if(!data.clients.length){toast('Cadastre um cliente antes de criar um acompanhamento.');return}const opts=data.clients.map(c=>`<option value="${c.id}" ${q?.clientId===c.id?'selected':''}>${esc(c.name)}</option>`).join('');const modal=document.createElement('div');modal.className='modal-backdrop';modal.innerHTML=`<form class="modal card" id="followup-form"><div class="head"><h2>Novo acompanhamento</h2><button type="button" class="btn sm" id="close-modal">×</button></div><label>Cliente</label><select class="in" id="fu-client">${opts}</select><label style="margin-top:12px">Orçamento (opcional)</label><select class="in" id="fu-quote"><option value="">Sem orçamento</option>${data.quotes.map(x=>`<option value="${x.id}" ${q?.id===x.id?'selected':''}>#${x.id} · ${esc(x.description)}</option>`).join('')}</select><label style="margin-top:12px">Motivo</label><input class="in" id="fu-reason" required placeholder="Ex.: Retornar sobre proposta"><label style="margin-top:12px">Data</label><input class="in" id="fu-date" type="date" value="${todayISO()}" required><button class="btn p" style="margin-top:16px">Salvar acompanhamento</button></form>`;document.body.append(modal);$('#close-modal').onclick=()=>modal.remove();modal.onclick=e=>{if(e.target===modal)modal.remove()};$('#followup-form').onsubmit=e=>{e.preventDefault();data.followups.unshift({id:Math.max(0,...data.followups.map(f=>f.id))+1,clientId:Number($('#fu-client').value),quoteId:Number($('#fu-quote').value)||null,reason:$('#fu-reason').value.trim(),date:new Date($('#fu-date').value+'T12:00:00').toLocaleDateString('pt-BR'),status:'Pendente'});save();modal.remove();toast('Acompanhamento criado.');render()}}

async function boot() {
  if (!supabase) { showAuth(); $('#auth-screen').innerHTML = '<div class="auth-card"><h1>Configuração necessária</h1><p class="mu">Defina VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY nas variáveis de ambiente do projeto e publique novamente.</p></div>'; return; }
  showAuth('Verificando sessão...');
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) { showAuth('Não foi possível verificar sua sessão. Tente novamente.'); return; }
  currentUser = sessionData.session?.user || null;
  if (!currentUser) { renderAuth('login'); return; }
  const { data: membership, error: memberError } = await supabase.from('workspace_members').select('workspace_id').eq('user_id', currentUser.id).limit(1).maybeSingle();
  if (memberError || !membership) { await supabase.auth.signOut(); currentUser = null; showAuth('Não foi possível localizar o espaço de trabalho desta conta.'); return; }
  workspaceId = membership.workspace_id;
  const { data: record, error: loadError } = await supabase.from('workspace_data').select('data,updated_at').eq('workspace_id', workspaceId).single();
  if (loadError || !record) { showAuth('Não foi possível carregar os dados da empresa. Tente atualizar a página.'); return; }
  data = normalize(record.data);
  remoteVersion = record.updated_at ?? null; saveBlocked = false;
  Object.assign(store, { data, supabase, workspaceId, user: currentUser });
  await loadLogo(data.profile.logoPath).catch(() => {});
  paintBrand();
  showApp(); render();
  checkAdmin().then(yes => { if (yes) { render(); if (current() === 'admin') loadAdmin(); } });
  loadIntel().then(() => { if (['visao-geral', 'inteligencia'].includes(current()) || (current() === 'recuperacao' && intel.contacts.some(c => c.blocked))) render(); });
}
function resetSession() {
  currentUser = null; workspaceId = null; remoteVersion = null; saveBlocked = false; clearTimeout(saveTimer);
  data = normalize({}); resetIntel(); resetAdmin(); Object.assign(store, { data, workspaceId: null, user: null }); clearLogo();
  $('#v').innerHTML = ''; $('#nav').innerHTML = ''; $('#conflict').hidden = true;
}
function render() {
  refreshDays(data);
  let p = current(), html = '';
  if (p === 'visao-geral') html = renderHome(); else if (p === 'orcamentos') html = renderQuotes(); else if (p === 'orcamentos-novo') html = quoteForm(); else if (p.startsWith('orcamento-editar-')) html = quoteForm(quote(p.split('-').at(-1))); else if (p.startsWith('orcamento-')) html = quoteDetails(p.split('-').at(-1));
  else if (p === 'clientes') html = renderClients(); else if (p === 'clientes-novo') html = clientForm(); else if (p.startsWith('cliente-editar-')) html = clientForm(client(p.split('-').at(-1))); else if (p.startsWith('cliente-')) html = clientDetails(p.split('-').at(-1));
  else if (p === 'financeiro') html = renderFinance(); else if (p === 'tarefas') html = renderTasks(); else if (p === 'agenda') html = renderAgenda(); else if (p === 'relatorios') html = renderReports();
  else if (p === 'recuperacao') html = renderRecovery(); else if (p === 'acompanhamentos') html = renderFollowups(); else if (p === 'configuracoes') html = renderSettings(); else if (p === 'admin' && isAdmin()) html = renderAdmin(); else if (p === 'inteligencia') html = renderIntelligence(); else html = renderHome();
  const group = p.startsWith('orcamento') ? 'orcamentos' : p.startsWith('cliente') ? 'clientes' : p;
  $('#nav').innerHTML = [...pages, ...(isAdmin() ? [['admin', 'Admin Vortan', 'cog']] : [])].map(x => `<a href="#${x[0]}" class="${x[0] === group ? 'on' : ''}">${icon(x[2])}<span>${x[1]}</span></a>`).join(''); $('#v').innerHTML = html; $('#q').value = state.query; bind(p); scrollTo(0, 0);
}
function bind(p) {
  document.querySelectorAll('[data-qfilter]').forEach(b => b.onclick = () => { state.quoteFilter = b.dataset.qfilter; render() }); document.querySelectorAll('[data-rfilter]').forEach(b => b.onclick = () => { state.recoveryFilter = b.dataset.rfilter; render() });
  if (p === 'orcamentos-novo' || p.startsWith('orcamento-editar-')) bindQuoteForm(p);
  if (p === 'clientes-novo' || p.startsWith('cliente-editar-')) bindClientForm(p);
  if (p.startsWith('cliente-') && !p.startsWith('cliente-editar-')) bindClientDetails(p);
  if (p === 'financeiro') bindFinance(); if (p === 'tarefas') bindTasks(); if (p === 'agenda') bindAgenda(); if (p === 'relatorios') bindReports();
  if (p === 'recuperacao') {
    $('#rec-tpl').onchange = e => { const t = data.templates.find(x => x.id === Number(e.target.value)); if (t) $('#message').value = t.text; };
    $('#save-message').onclick = () => { const v = $('#message').value.trim(); if (!v) { toast('Escreva a mensagem antes de salvar.'); return; } data.message = v; save(); toast('Mensagem salva.') };
  }
  if (p === 'acompanhamentos') {
    document.querySelectorAll('[data-done]').forEach(b => b.onclick = () => { data.followups.find(f => f.id === Number(b.dataset.done)).status = 'Concluído'; save(); render() });
    document.querySelectorAll('[data-snooze]').forEach(b => b.onclick = () => { const f = data.followups.find(x => x.id === Number(b.dataset.snooze)); f.date = new Date(Date.now() + 2 * 864e5).toLocaleDateString('pt-BR'); save(); toast('Acompanhamento adiado.'); render() });
    document.querySelectorAll('[data-fdel]').forEach(b => b.onclick = () => { if (!confirm('Excluir este acompanhamento?')) return; data.followups = data.followups.filter(f => f.id !== Number(b.dataset.fdel)); save(); toast('Acompanhamento excluído.'); render() });
    $('#new-followup').onclick = () => newFollowup();
  }
  if (p.startsWith('orcamento-') && !p.startsWith('orcamento-editar-')) bindQuoteDetails(p, newFollowup);
  if (p === 'inteligencia') bindIntelligence(newFollowup);
  if (p === 'admin' && isAdmin()) bindAdmin();
  if (p === 'configuracoes') bindSettings({ theme, onLogout: async () => { await supabase.auth.signOut(); resetSession(); renderAuth('login'); } });
}

$('#q').oninput = e => { state.query = e.target.value; const p = current(); if (!['orcamentos', 'clientes', 'recuperacao', 'financeiro', 'tarefas', 'inteligencia'].includes(p)) location.hash = '#clientes'; else render() };
addEventListener('hashchange', () => {
  if (!currentUser) return;
  render();
  if (current() === 'admin' && isAdmin()) loadAdmin();
  if (current() === 'inteligencia') loadIntel().then(() => { if (current() === 'inteligencia' && !document.querySelector('.modal')) render(); });
});
supabase?.auth.onAuthStateChange((_event, session) => { if (!session) { resetSession(); showAuth(''); renderAuth('login') } });
boot();
