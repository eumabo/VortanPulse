import { store } from '../lib/store.js';
import { esc, todayISO, validISO, fmtDate, nextId, normText } from '../lib/util.js';
import { icon, badge, empty, matches, field, selectField, areaField, openModal, confirmAction, autoFill, watchManual } from '../lib/ui.js';

const $ = s => document.querySelector(s);
export const TASK_STATUS = ['A fazer', 'Em andamento', 'Concluída'];
export const PRIORITIES = ['Baixa', 'Média', 'Alta'];
export const PROJECT_STATUS = ['Em andamento', 'Pausado', 'Concluído'];
export const TASK_FILTERS = ['Abertas', 'Hoje', 'Atrasadas', 'Concluídas', 'Todas'];
const client = id => store.data.clients.find(c => c.id === Number(id));
const project = id => store.data.projects.find(p => p.id === Number(id));

export const isOverdue = (t, today = todayISO()) => t.status !== 'Concluída' && !!t.dueDate && t.dueDate < today;
export const projectProgress = (p, tasks = store.data.tasks) => {
  const own = tasks.filter(t => t.projectId === p.id), done = own.filter(t => t.status === 'Concluída').length;
  return { total: own.length, done, pct: own.length ? Math.round(done / own.length * 100) : 0 };
};

function visibleTasks() {
  const { taskFilter, taskProject } = store.state, today = todayISO();
  return store.data.tasks.filter(t => {
    if (taskProject && t.projectId !== Number(taskProject)) return false;
    if (taskFilter === 'Abertas' && t.status === 'Concluída') return false;
    if (taskFilter === 'Hoje' && !(t.status !== 'Concluída' && t.dueDate === today)) return false;
    if (taskFilter === 'Atrasadas' && !isOverdue(t, today)) return false;
    if (taskFilter === 'Concluídas' && t.status !== 'Concluída') return false;
    return matches(`${t.title} ${t.description || ''} ${project(t.projectId)?.name || ''} ${client(t.clientId)?.name || ''}`);
  }).sort((a, b) => (a.status === 'Concluída') - (b.status === 'Concluída') || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.id - a.id);
}

export function renderTasks() {
  const { state, data } = store, today = todayISO(), view = state.taskView;
  const head = `<div class="head"><div><h1>Tarefas e projetos</h1><p class="mu">Organize o que precisa ser feito e acompanhe o andamento.</p></div><div class="actions"><button class="btn p" id="new-task">${icon('plus')}Nova tarefa</button><button class="btn" id="new-project">${icon('plus')}Novo projeto</button></div></div><div class="chips">${[['tarefas', 'Tarefas'], ['projetos', 'Projetos']].map(([k, l]) => `<button class="chip ${view === k ? 'on' : ''}" data-tview="${k}">${l}</button>`).join('')}</div>`;
  if (view === 'projetos') {
    const list = data.projects.filter(p => matches(`${p.name} ${p.description || ''} ${client(p.clientId)?.name || ''}`));
    return head + (list.length ? `<div class="cols">${list.map(p => {
      const pr = projectProgress(p), c = client(p.clientId), late = p.status !== 'Concluído' && p.dueDate && p.dueDate < today;
      return `<section class="card"><div class="ph"><h2>${esc(p.name)}</h2>${badge(late ? 'Atrasada' : p.status)}</div>${c ? `<p class="mu">Cliente: ${esc(c.name)}</p>` : ''}${p.description ? `<p>${esc(p.description)}</p>` : ''}<p class="mu">${p.dueDate ? `Prazo: ${fmtDate(p.dueDate)} · ` : ''}${pr.done}/${pr.total} tarefas concluídas</p><div class="bar" role="progressbar" aria-valuenow="${pr.pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pr.pct}%"></span></div><div class="actions" style="margin-top:12px"><button class="btn sm" data-ptasks="${p.id}">Ver tarefas</button><button class="btn sm" data-ptask-new="${p.id}">Nova tarefa</button><button class="btn sm" data-pedit="${p.id}">Editar</button><button class="btn sm" data-pdel="${p.id}" aria-label="Excluir projeto">×</button></div></section>`;
    }).join('')}</div>` : `<div class="card">${empty('Nenhum projeto cadastrado.', 'tasks')}</div>`);
  }
  const list = visibleTasks();
  return head + `<div class="actions" style="margin-bottom:14px"><div class="chips" style="margin:0">${TASK_FILTERS.map(f => `<button class="chip ${state.taskFilter === f ? 'on' : ''}" data-tfilter="${f}">${f}</button>`).join('')}</div><select class="in" id="task-project" aria-label="Filtrar por projeto" style="width:auto"><option value="">Todos os projetos</option>${data.projects.map(p => `<option value="${p.id}" ${String(p.id) === String(state.taskProject) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div><div class="card">${list.length ? `<div class="tw"><table><thead><tr><th></th><th>Tarefa</th><th>Prazo</th><th>Prioridade</th><th>Status</th><th>Ações</th></tr></thead><tbody>${list.map(t => {
    const over = isOverdue(t, today), ctx = [project(t.projectId)?.name, client(t.clientId)?.name].filter(Boolean).map(esc).join(' · ');
    return `<tr><td><button class="btn sm" data-ttoggle="${t.id}" aria-label="${t.status === 'Concluída' ? 'Reabrir tarefa' : 'Concluir tarefa'}">${t.status === 'Concluída' ? '↺' : icon('check')}</button></td><td><b${t.status === 'Concluída' ? ' style="text-decoration:line-through;opacity:.7"' : ''}>${esc(t.title)}</b>${ctx ? `<br><small class="mu">${ctx}</small>` : ''}</td><td${over ? ' style="color:var(--rd)"' : ''}>${fmtDate(t.dueDate)}</td><td><span class="tag ${t.priority === 'Alta' ? 'r' : t.priority === 'Média' ? 'a' : ''}">${esc(t.priority)}</span></td><td>${badge(over ? 'Atrasada' : t.status)}</td><td class="actions"><button class="btn sm" data-tedit="${t.id}">Editar</button><button class="btn sm" data-tdel="${t.id}" aria-label="Excluir tarefa">×</button></td></tr>`;
  }).join('')}</tbody></table></div>` : empty('Nenhuma tarefa encontrada.', 'tasks')}</div>`;
}

export function bindTasks() {
  const d = store.data, st = store.state, task = id => d.tasks.find(t => t.id === Number(id));
  document.querySelectorAll('[data-tview]').forEach(b => b.onclick = () => { st.taskView = b.dataset.tview; store.render(); });
  $('#new-task').onclick = () => taskModal(null, { projectId: st.taskProject || '' });
  $('#new-project').onclick = () => projectModal();
  document.querySelectorAll('[data-tfilter]').forEach(b => b.onclick = () => { st.taskFilter = b.dataset.tfilter; store.render(); });
  if ($('#task-project')) $('#task-project').onchange = e => { st.taskProject = e.target.value; store.render(); };
  document.querySelectorAll('[data-ttoggle]').forEach(b => b.onclick = () => { const t = task(b.dataset.ttoggle); const done = t.status === 'Concluída'; t.status = done ? 'A fazer' : 'Concluída'; t.doneDate = done ? '' : todayISO(); store.save(); store.render(); });
  document.querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => taskModal(task(b.dataset.tedit)));
  document.querySelectorAll('[data-tdel]').forEach(b => b.onclick = () => { const t = task(b.dataset.tdel); if (!confirmAction(`Excluir a tarefa "${t.title}"?`)) return; d.tasks = d.tasks.filter(x => x !== t); store.save(); store.toast('Tarefa excluída.'); store.render(); });
  document.querySelectorAll('[data-ptasks]').forEach(b => b.onclick = () => { st.taskProject = b.dataset.ptasks; st.taskFilter = 'Todas'; st.taskView = 'tarefas'; store.render(); });
  document.querySelectorAll('[data-ptask-new]').forEach(b => b.onclick = () => taskModal(null, { projectId: b.dataset.ptaskNew }));
  document.querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => projectModal(project(b.dataset.pedit)));
  document.querySelectorAll('[data-pdel]').forEach(b => b.onclick = () => {
    const p = project(b.dataset.pdel), n = d.tasks.filter(t => t.projectId === p.id).length;
    if (!confirmAction(`Excluir o projeto "${p.name}"?${n ? ` As ${n} tarefa(s) continuam existindo, sem projeto.` : ''}`)) return;
    d.tasks.forEach(t => { if (t.projectId === p.id) t.projectId = null; }); d.projects = d.projects.filter(x => x !== p);
    if (String(st.taskProject) === String(p.id)) st.taskProject = '';
    store.save(); store.toast('Projeto excluído.'); store.render();
  });
}

function taskModal(t = null, preset = {}) {
  const d = store.data, today = todayISO();
  const v = { title: t?.title ?? '', description: t?.description ?? '', projectId: t?.projectId ?? preset.projectId ?? '', clientId: t?.clientId ?? '', priority: t?.priority || 'Média', dueDate: t?.dueDate ?? '', status: t?.status || 'A fazer' };
  const preProject = project(v.projectId); if (!t && preProject?.clientId && !v.clientId) v.clientId = preProject.clientId;
  const ui = openModal({
    title: t ? 'Editar tarefa' : 'Nova tarefa', submitLabel: 'Salvar tarefa',
    body: `<div class="fg">${field('Título', 'tk-title', { value: v.title, required: true, wide: true, attrs: 'maxlength="150"' })}${areaField('Descrição', 'tk-desc', v.description, { attrs: 'maxlength="1000"' })}${selectField('Projeto', 'tk-project', [['', 'Sem projeto'], ...d.projects.map(p => [p.id, p.name])], v.projectId)}${selectField('Cliente', 'tk-client', [['', 'Sem cliente'], ...d.clients.map(c => [c.id, c.name])], v.clientId)}${selectField('Prioridade', 'tk-priority', PRIORITIES, v.priority)}${field('Prazo', 'tk-due', { value: v.dueDate, type: 'date' })}${selectField('Status', 'tk-status', TASK_STATUS, v.status)}</div>`,
    onSubmit: (m, fail) => {
      const g = s => m.querySelector(s).value;
      const rec = { title: g('#tk-title').trim(), description: g('#tk-desc').trim(), projectId: Number(g('#tk-project')) || null, clientId: Number(g('#tk-client')) || null, priority: g('#tk-priority'), dueDate: g('#tk-due'), status: g('#tk-status') };
      if (!rec.title) return fail('Informe o título da tarefa.');
      if (rec.dueDate && !validISO(rec.dueDate)) return fail('Prazo inválido.');
      const dup = d.tasks.find(x => x !== t && x.status !== 'Concluída' && normText(x.title) === normText(rec.title) && x.projectId === rec.projectId);
      if (dup) return fail('Já existe uma tarefa aberta com este título neste projeto.');
      rec.doneDate = rec.status === 'Concluída' ? (t?.doneDate || today) : '';
      if (t) Object.assign(t, rec); else d.tasks.unshift({ id: nextId(d.tasks), ...rec, createdAt: today });
      store.save(); store.toast('Tarefa salva.'); store.render();
    }
  });
  // Projeto escolhido → cliente do projeto preenchido (editável).
  const cl = ui.modal.querySelector('#tk-client'); watchManual(cl);
  ui.modal.querySelector('#tk-project').onchange = e => { const p = project(e.target.value); if (p?.clientId && (!cl.value || cl.dataset.auto === '1')) { cl.value = p.clientId; cl.dataset.auto = '1'; } };
}

function projectModal(p = null) {
  const d = store.data, today = todayISO();
  openModal({
    title: p ? 'Editar projeto' : 'Novo projeto', submitLabel: 'Salvar projeto',
    body: `<div class="fg">${field('Nome do projeto', 'pj-name', { value: p?.name, required: true, wide: true, attrs: 'maxlength="120"' })}${selectField('Cliente', 'pj-client', [['', 'Sem cliente'], ...d.clients.map(c => [c.id, c.name])], p?.clientId ?? '')}${selectField('Status', 'pj-status', PROJECT_STATUS, p?.status || 'Em andamento')}${field('Início', 'pj-start', { value: p?.startDate ?? today, type: 'date' })}${field('Prazo', 'pj-due', { value: p?.dueDate, type: 'date' })}${areaField('Descrição', 'pj-desc', p?.description || '', { attrs: 'maxlength="1000"' })}</div>`,
    onSubmit: (m, fail) => {
      const g = s => m.querySelector(s).value;
      const rec = { name: g('#pj-name').trim(), clientId: Number(g('#pj-client')) || null, status: g('#pj-status'), startDate: g('#pj-start'), dueDate: g('#pj-due'), description: g('#pj-desc').trim() };
      if (!rec.name) return fail('Informe o nome do projeto.');
      if ((rec.startDate && !validISO(rec.startDate)) || (rec.dueDate && !validISO(rec.dueDate))) return fail('Confira as datas.');
      if (rec.startDate && rec.dueDate && rec.dueDate < rec.startDate) return fail('O prazo não pode ser anterior ao início.');
      if (d.projects.some(x => x !== p && normText(x.name) === normText(rec.name))) return fail('Já existe um projeto com este nome.');
      if (p) Object.assign(p, rec); else d.projects.unshift({ id: nextId(d.projects), ...rec, createdAt: today });
      store.save(); store.toast('Projeto salvo.'); store.render();
    }
  });
}
