import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createFake } from './fakeSupabase.js';

let fake;
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fake.client }));

const html = readFileSync(process.cwd() + '/index.html', 'utf8');
const bodyHtml = html.match(/<body>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '');
const $ = s => document.querySelector(s);
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
const flush = async () => { await tick(450); await tick(); };      // espera o debounce de 350 ms do save
const go = async hash => { location.hash = hash; await tick(); };
const type = (sel, v) => { const el = typeof sel === 'string' ? $(sel) : sel; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
const submit = form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
const saved = () => fake.db.workspace_data[0].data;

async function start(seed) {
  fake = createFake(seed);
  document.body.innerHTML = bodyHtml; location.hash = '';
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co'); vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.resetModules(); window.confirm = () => true; window.scrollTo = () => {}; globalThis.scrollTo = () => {};
  await import('../src/main.js'); await tick(30);
}
async function newClient(name, phone, extra = {}) {
  await go('#clientes-novo'); type('#cn', name); type('#ct', phone); if (extra.email) type('#ce', extra.email); if (extra.doc) type('#cd', extra.doc);
  submit($('#client-form')); await tick();
}

describe('app integrado (Supabase simulado)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('carrega dados antigos sem perder nada e mostra todas as seções do menu', async () => {
    await start({ data: { company: 'Oficina do Zé', message: 'Oi {nome}', clients: [{ id: 1, name: 'Carlos <b>X</b>', phone: '27998123401', lastDays: 12 }], quotes: [{ id: 1048, clientId: 1, description: 'Freios', date: '08/12/2026', validity: '2026-12-18', items: [{ name: 'Serviço', qty: 1, price: 1240 }], discount: 0, total: 1240, status: 'Enviado', notes: '' }], followups: [{ id: 1, clientId: 1, quoteId: 1048, reason: 'Aguardando', date: '12/12/2026', status: 'Pendente' }] } });
    expect($('.app').hidden).toBe(false); expect($('#co').textContent).toBe('Oficina do Zé');
    expect([...document.querySelectorAll('#nav a')].map(a => a.textContent)).toEqual(['Visão geral', 'Orçamentos', 'Clientes', 'Financeiro', 'Tarefas', 'Agenda', 'Recuperação', 'Acompanhamentos', 'Intelligence', 'Relatórios', 'Configurações']);
    expect($('#v').innerHTML).not.toContain('<b>X</b>');           // nome do cliente escapado
    expect($('.av').textContent).toBe('OZ');                       // iniciais da empresa, não "JD" fixo
    for (const p of ['orcamentos', 'clientes', 'financeiro', 'tarefas', 'agenda', 'recuperacao', 'acompanhamentos', 'inteligencia', 'relatorios', 'configuracoes', 'orcamento-1048', 'cliente-1']) { await go('#' + p); expect($('#v').textContent.length, p).toBeGreaterThan(20); }
  });

  it('cliente: valida, bloqueia duplicado e persiste no Supabase', async () => {
    await start();
    await newClient('Ana Souza', '(27) 99812-3401', { email: 'ana@x.com' });
    expect(location.hash).toBe('#clientes'); await flush();
    expect(saved().clients[0]).toMatchObject({ name: 'Ana Souza', email: 'ana@x.com' });
    await newClient('Outra Ana', '+55 27 99812-3401');                       // mesmo telefone com máscara/DDI
    expect($('#form-error').textContent).toContain('Já existe um cliente com este telefone'); expect(location.hash).toBe('#clientes-novo');
    type('#ct', '27 3333-0000'); type('#cd', '111.111.111-11'); submit($('#client-form'));
    expect($('#form-error').textContent).toContain('CPF/CNPJ inválido');
    await flush(); expect(saved().clients).toHaveLength(1);
  });

  it('orçamento: exige cliente, preenche contato e preço automaticamente, calcula total', async () => {
    await start();
    await go('#orcamentos-novo'); expect($('#v').textContent).toContain('Cadastre um cliente antes');
    await newClient('Ana Souza', '27998123401', { email: 'ana@x.com' });
    await go('#orcamentos-novo'); type('#qc', '1');
    expect($('#qphone').value).toBe('27998123401'); expect($('#qemail').value).toBe('ana@x.com');      // autopreenchido
    type('#qd', 'Revisão'); type('.item-name', 'Troca de óleo'); type('.item-price', '150'); type('#discount', '50');
    expect($('#quote-total').textContent.replace(/\s/g, ' ')).toContain('100,00');
    submit($('#quote-form')); await tick(); expect(location.hash).toBe('#orcamento-1049'); await flush();
    expect(saved().quotes[0]).toMatchObject({ id: 1049, clientId: 1, total: 100, contactEmail: 'ana@x.com' });
    // segundo orçamento: item já usado → preço volta preenchido, editável
    await go('#orcamentos-novo'); type('#qc', '1'); type('.item-name', 'troca de ÓLEO'); expect($('.item-price').value).toBe('150');
    type('.item-price', '175'); expect($('.item-price').value).toBe('175');
    type('#discount', '999'); type('#qd', 'x'); submit($('#quote-form')); expect($('#form-error').textContent).toContain('desconto');
  });

  it('financeiro: cria receita a partir do orçamento, recebe, gera recibo e totais batem', async () => {
    await start({ data: { company: 'Emp', clients: [{ id: 1, name: 'Ana', phone: '27998123401', lastDays: 0 }], quotes: [{ id: 1048, clientId: 1, description: 'Freios', date: '08/12/2026', items: [{ name: 's', qty: 1, price: 800 }], total: 800, status: 'Aprovado' }] } });
    await go('#orcamento-1048'); $('#make-receivable').click(); await tick();
    expect(location.hash).toBe('#financeiro'); expect($('#tx-amount').value).toBe('800'); expect($('#tx-client').value).toBe('1');
    type('#tx-cat', 'Serviços'); submit($('.modal')); await tick();
    await flush(); expect(saved().transactions[0]).toMatchObject({ type: 'receita', amount: 800, status: 'Pendente', quoteId: 1048, clientId: 1 });
    expect($('#v').textContent).toContain('A receber'); document.querySelector('[data-pay]').click(); await flush();
    expect(saved().transactions[0].status).toBe('Pago'); expect($('#v').textContent).toContain('R$'); expect(document.querySelector('[data-receipt]')).not.toBeNull();
    // despesa + duplicidade
    $('[data-newtx="despesa"]').click(); type('#tx-desc', 'Aluguel'); type('#tx-amount', '1200'); submit($('.modal')); await tick();
    $('[data-newtx="despesa"]').click(); type('#tx-desc', 'Aluguel'); type('#tx-amount', '1200'); submit($('.modal')); await tick();
    expect($('.modal [data-error]').textContent).toContain('idêntico'); document.querySelector('.modal [data-close]').click();
    await flush(); expect(saved().transactions).toHaveLength(2);
    // orçamento com receita já lançada
    await go('#orcamento-1048'); expect($('#make-receivable')).toBeNull();
  });

  it('tarefas, projetos e agenda gravam e validam', async () => {
    await start({ data: { company: 'Emp', clients: [{ id: 1, name: 'Ana', phone: '27998123401', lastDays: 0 }] } });
    await go('#tarefas'); $('#new-project').click(); type('#pj-name', 'Reforma'); submit($('.modal')); await tick();
    $('#new-project').click(); type('#pj-name', 'reforma'); submit($('.modal')); expect($('.modal [data-error]').textContent).toContain('já existe'.replace('já', 'Já')); document.querySelector('.modal [data-close]').click();
    $('#new-task').click(); type('#tk-title', 'Comprar tinta'); type('#tk-project', '1'); type('#tk-due', '2026-12-10'); submit($('.modal')); await tick();
    await flush(); expect(saved().tasks[0]).toMatchObject({ title: 'Comprar tinta', projectId: 1, status: 'A fazer' });
    expect($('#v').textContent).toContain('Atrasada'); document.querySelector('[data-ttoggle]').click(); await flush(); expect(saved().tasks[0].status).toBe('Concluída'); expect(saved().tasks[0].doneDate).toMatch(/^\d{4}/);
    await go('#agenda'); $('#new-event').click(); type('#ev-title', 'Reunião'); type('#ev-start', '10:00'); type('#ev-end', '09:00'); submit($('.modal')); await tick();
    expect($('.modal [data-error]').textContent).toContain('depois do início'); type('#ev-end', '11:00'); submit($('.modal')); await tick(); await flush();
    expect(saved().events[0]).toMatchObject({ title: 'Reunião', start: '10:00' }); expect($('#v').textContent).toContain('Reunião');
  });

  it('configurações: dados da empresa, validação, modelos e senha', async () => {
    await start();
    await go('#configuracoes'); type('#company', 'Padaria Aurora'); type('#co-email', 'errado'); submit($('#company-form')); expect($('#company-error').textContent).toContain('E-mail');
    type('#co-email', 'oi@aurora.com'); type('#co-doc', '11.222.333/0001-81'); type('#co-terms', 'Pagamento em 3x'); submit($('#company-form')); await flush();
    expect(saved().company).toBe('Padaria Aurora'); expect(saved().profile).toMatchObject({ email: 'oi@aurora.com', quoteTerms: 'Pagamento em 3x' }); expect($('#co').textContent).toBe('Padaria Aurora'); expect($('.av').textContent).toBe('PA');
    $('#new-template').click(); type('#tp-name', 'Promo'); type('#tp-kind', 'geral'); type('#tp-text', 'Oi {nome}, {preco}'); submit($('.modal')); await tick();
    expect($('.modal [data-error]').textContent).toContain('{preco}'); type('#tp-text', 'Oi {nome}, promoção na {empresa}!'); submit($('.modal')); await tick(); await flush();
    expect(saved().templates.map(t => t.name)).toContain('Promo');
    type('#acc-pass', '12345678'); type('#acc-pass2', '1234567x'); submit($('#pass-form')); await tick(); expect($('#account-error').textContent).toContain('não conferem');
    type('#acc-pass2', '12345678'); submit($('#pass-form')); await tick(); expect(fake.log.authUpdates).toEqual([{ password: '12345678' }]);
  });

  it('logotipo: envia à pasta da empresa no Storage, grava só o caminho e remove o antigo', async () => {
    // jsdom não tem canvas/decodificação de imagem: simulamos só essas duas peças do navegador
    globalThis.Image = class { set src(_) { this.naturalWidth = 800; this.naturalHeight = 400; setTimeout(() => this.onload()); } };
    HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
    HTMLCanvasElement.prototype.toBlob = function (cb, type) { cb(new Blob([new Uint8Array(2048)], { type })); };
    URL.createObjectURL = () => 'blob:fake'; URL.revokeObjectURL = () => {};
    await start(); await go('#configuracoes');
    const input = $('#logo-file'); Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(100)], 'logo.png', { type: 'image/png' })], configurable: true });
    input.dispatchEvent(new Event('change')); await tick(60); await flush();
    expect(fake.log.uploads).toHaveLength(1); expect(fake.log.uploads[0].path).toMatch(/^w1\/logo-\d+\.png$/);
    expect(saved().profile.logoPath).toBe(fake.log.uploads[0].path); expect(JSON.stringify(saved())).not.toContain('data:image');
    expect($('#logo-box img')).not.toBeNull();
    // arquivo não suportado é recusado antes de subir
    const bad = $('#logo-file'); Object.defineProperty(bad, 'files', { value: [new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })], configurable: true });
    bad.dispatchEvent(new Event('change')); await tick(30); expect(fake.log.uploads).toHaveLength(1); expect($('#toast').textContent).toContain('PNG, JPG ou WebP');
    // troca: o arquivo antigo é apagado
    const first = fake.log.uploads[0].path; await tick(5);
    const again = $('#logo-file'); Object.defineProperty(again, 'files', { value: [new File([new Uint8Array(100)], 'n.png', { type: 'image/png' })], configurable: true });
    again.dispatchEvent(new Event('change')); await tick(60); await flush(); expect(fake.log.removed).toContain(first);
  });

  it('logotipo sem bucket configurado mostra instrução clara e não grava nada', async () => {
    globalThis.Image = class { set src(_) { this.naturalWidth = 10; this.naturalHeight = 10; setTimeout(() => this.onload()); } };
    HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} }); HTMLCanvasElement.prototype.toBlob = function (cb, type) { cb(new Blob([new Uint8Array(10)], { type })); };
    URL.createObjectURL = () => 'blob:fake'; URL.revokeObjectURL = () => {};
    await start({ noBucket: true }); await go('#configuracoes');
    const input = $('#logo-file'); Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(100)], 'logo.png', { type: 'image/png' })], configurable: true });
    input.dispatchEvent(new Event('change')); await tick(60);
    expect($('#toast').textContent).toContain('migração do Storage'); expect(saved().profile?.logoPath || '').toBe('');
  });

  it('conflito: alteração feita em outro dispositivo não é sobrescrita em silêncio', async () => {
    await start({ data: { company: 'Emp', clients: [], quotes: [], followups: [] } });
    fake.db.workspace_data[0].updated_at = '2026-12-05T00:00:00.000Z';           // "outro dispositivo" salvou
    fake.db.workspace_data[0].data = { ...saved(), company: 'Alterada Fora' };
    await newClient('Ana', '27998123401'); await flush();
    expect($('#conflict').hidden).toBe(false); expect(saved().company).toBe('Alterada Fora'); expect(saved().clients).toEqual([]);
    $('#c-keep').click(); await flush(); expect(saved().clients).toHaveLength(1);
  });

  it('sem permissão de escrita: avisa em vez de fingir que salvou', async () => {
    await start({ denyUpdate: true }); await newClient('Ana', '27998123401'); await flush();
    expect($('#toast').textContent).toContain('Não foi possível salvar');
  });

  it('sair da conta limpa a tela e os dados da empresa', async () => {
    await start({ data: { company: 'Segredo SA', clients: [{ id: 1, name: 'Cliente Secreto', phone: '27998123401', lastDays: 1 }] } });
    await go('#clientes'); expect($('#v').textContent).toContain('Cliente Secreto');
    await go('#configuracoes'); $('#logout').click(); await tick();
    expect(document.body.textContent).not.toContain('Cliente Secreto'); expect($('#auth-screen').hidden).toBe(false);
  });

  it('relatórios: troca de período, CSV e valores', async () => {
    await start({ data: { company: 'Emp', transactions: [{ id: 1, type: 'receita', description: 'Venda', amount: 250, dueDate: '2026-12-05', status: 'Pago', paidDate: '2026-12-05', category: 'Vendas' }] } });
    await go('#relatorios'); expect($('#v').textContent).toContain('250,00'); expect($('#rep-csv')).not.toBeNull();
    document.querySelector('[data-rperiod="custom"]').click(); expect($('#v').textContent).toContain('Informe as datas'); expect($('#rep-pdf').disabled).toBe(true);
  });
});

describe('Vortan Intelligence (tela, com Supabase simulado)', () => {
  const old = { company: 'Emp', message: 'Oi {nome}, aqui é da {empresa}', clients: [{ id: 1, name: 'Ana Souza', phone: '27998123401', lastActivity: '2026-01-10' }] };

  it('sem dados: estados vazios, sem números inventados', async () => {
    await start(); await go('#inteligencia'); await tick(30);
    expect($('#v').textContent).toContain('Nenhuma oportunidade'); expect($('#v').textContent).toContain('Ainda não há envios');
    expect([...document.querySelectorAll('.kpi b')].map(b => b.textContent)).toEqual(['0', '0', '0', '0']);
  });

  it('oportunidade → rascunho → aprovação → envio manual → recuperado', async () => {
    await start({ data: old }); await go('#inteligencia'); await tick(30);
    document.querySelector('[data-prep]').click(); await tick(40);
    expect($('#v').textContent).toContain('Oi Ana, aqui é da Emp');
    document.querySelector('[data-act="approve"]').click(); await tick(40);
    document.querySelector('[data-mf="Aprovadas"]').click(); expect($('#v').innerHTML).toContain('wa.me/5527998123401');
    document.querySelector('[data-act="sent"]').click(); await tick(40);
    document.querySelector('[data-mf="Enviadas"]').click(); document.querySelector('[data-act="won"]').click(); await flush();
    expect(fake.db.intelligence_messages[0]).toMatchObject({ status: 'enviada', outcome: 'recuperado' });
    expect(fake.log.rpc.map(r => r[0])).toEqual(['vi_create_message', 'vi_approve_message', 'vi_confirm_manual_send', 'vi_set_outcome']);
  });

  it('contato bloqueado perde o atalho de WhatsApp na recuperação', async () => {
    await start({ data: old, db: { intelligence_contacts: [{ workspace_id: 'w1', phone_key: '27998123401', blocked: true }] } });
    await go('#recuperacao'); await tick(30); expect($('#v').textContent).toContain('Bloqueado'); expect($('#v').innerHTML).not.toContain('wa.me');
  });
});

describe('créditos e painel Vortan (tela, com Supabase simulado)', () => {
  const b = (used, extra = {}) => ({ plan: 'Básico', suspended: false, month_limit: 10, day_limit: 10, month_used: used, day_used: 0, extra: 0, ...extra });
  const overview = { plans: [{ id: 'basico', name: 'Básico', ai_monthly: 50, wa_monthly: 200, ai_daily: 10, wa_daily: 30 }], rates: { ai: 0, whatsapp: 0 }, companies: [{ id: 'w1', name: '<img src=x>', account: null, ai: b(0), whatsapp: b(0), cost: 0 }] };

  it('mostra alertas em 80% e 100%', async () => {
    await start({ db: { usage: { ai: b(8), whatsapp: b(10) } } }); await go('#inteligencia'); await tick(30);
    expect($('#v').textContent).toContain('IA: 80% do limite mensal');
    expect($('#v').textContent).toContain('WhatsApp (API): limite mensal atingido. Consumo bloqueado.');
  });
  it('créditos de IA: Básico vê o aviso; plano pago vê saldo, barra e recarga', async () => {
    await start({ db: { usage: { ai: b(0, { plan_id: 'basico' }), whatsapp: b(0) } } }); await go('#inteligencia'); await tick(30);
    expect($('#v').textContent).toContain('somente nos planos pagos'); expect($('#ai-buy')).toBeNull();
    await start({ db: { usage: { ai: b(0, { plan: 'Profissional', plan_id: 'profissional', month_limit: 10000, available: 0, received: 10000, used: 10000 }), whatsapp: b(0) } } }); await go('#inteligencia'); await tick(30);
    expect($('#v').textContent).toContain('Créditos de IA esgotados.'); expect($('progress').getAttribute('value')).toBe('10000'); expect($('#ai-buy')).not.toBeNull();
  });
  it('empresa comum não vê o painel administrativo', async () => {
    await start({ db: { overview } }); await go('#admin'); await tick(30);
    expect($('#nav').textContent).not.toContain('Admin Vortan'); expect($('#v').textContent).not.toContain('Empresas');
  });
  it('administrador libera crédito extra com nome de empresa escapado', async () => {
    await start({ db: { isAdmin: true, overview } }); await go('#admin'); await tick(40);
    expect($('#v').innerHTML).not.toContain('<img src=x>');
    document.querySelector('[data-grant]').click(); await tick();
    type('#gr-amount', '25'); type('#gr-reason', 'Pacote pago'); submit(document.querySelector('.modal')); await tick(40);
    const [fn, args] = fake.log.rpc.at(-1);
    expect(fn).toBe('vi_admin_grant'); expect(args).toMatchObject({ p_ws: 'w1', p_resource: 'ai', p_amount: 25, p_reason: 'Pacote pago' });
  });
});

describe('automações por plano, preço e recebimentos (tela, com Supabase simulado)', () => {
  const b = { plan: 'Básico', suspended: false, month_limit: 10, day_limit: 10, month_used: 0, day_used: 0, extra: 0 };
  const plan = { id: 'basico', name: 'Básico', ai_monthly: 50, wa_monthly: 200, ai_daily: 10, wa_daily: 30, automations_max: 1, monthly_price: null };
  const overview = { plans: [plan], rates: { ai: 0, whatsapp: 0 }, companies: [{ id: 'w1', name: 'Emp A', account: { plan_id: 'basico' }, ai: b, whatsapp: b, cost: 0, automations: { active: 2, limit: 1 } }] };
  const finance = { month: '2026-12-01', companies: [
    { id: 'w1', name: 'Emp A', plan_id: 'basico', plan: 'Básico', estimated_revenue: 99.9, estimated_cost: 0.3, estimated_margin: 99.6, received: 40, received_margin: 39.7 },
    { id: 'w2', name: 'Emp B', plan_id: null, plan: null, estimated_revenue: null, estimated_cost: 0, estimated_margin: null, received: 0, received_margin: 0 }],
    totals: { estimated_revenue: 99.9, estimated_cost: 0.3, estimated_margin: 99.6, companies_without_price: 1, received: 40, received_margin: 39.7 } };

  it('administrador salva limite de automações e preço do plano', async () => {
    await start({ db: { isAdmin: true, overview, finance } }); await go('#admin'); await tick(40);
    expect($('#v').textContent).toContain('aut. 2/1');
    type('#basico-automations_max', '3'); type('#basico-price', '149,90'); submit(document.querySelector('[data-plan="basico"]')); await tick(40);
    expect(fake.log.rpc.find(r => r[0] === 'vi_admin_save_plan')[1]).toMatchObject({ p_id: 'basico', p_automations_max: 3, p_monthly_price: 149.9 });
    type('#basico-price', '10,999'); submit(document.querySelector('[data-plan="basico"]')); await tick();
    expect(fake.log.rpc.filter(r => r[0] === 'vi_admin_save_plan')).toHaveLength(1);       // preço com 3 casas não é enviado
  });

  it('receita e margem: estimado separado do recebido, sem inventar preço', async () => {
    await start({ db: { isAdmin: true, overview, finance } }); await go('#admin'); await tick(40);
    const rows = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('Receita e margem')).querySelectorAll('tbody tr');
    const cells = r => [...r.children].map(td => td.textContent.replace(/\s/g, ' '));
    expect(cells(rows[0]).slice(1, 6)).toEqual(['R$ 99,90', 'R$ 0,30', 'R$ 99,60', 'R$ 40,00', 'R$ 39,70']);
    expect(cells(rows[1])[0]).toContain('preço não configurado'); expect(cells(rows[1])[1]).toBe('—'); expect(cells(rows[1])[3]).toBe('—');
    expect($('#v').textContent).toContain('1 empresa(s) sem preço');
    expect($('#v').textContent).toContain('nenhuma cobrança é consultada em sistema externo');
  });

  it('registra recebimento uma vez, com validação e competência', async () => {
    await start({ db: { isAdmin: true, overview, finance } }); await go('#admin'); await tick(40);
    document.querySelector('[data-pay="w1"]').click(); await tick();
    type('#pay-amount', '10,005'); submit(document.querySelector('.modal')); await tick();
    expect(document.querySelector('[data-error]').textContent).toContain('até 2 casas decimais');
    expect((fake.log.rpc || []).some(r => r[0] === 'vi_admin_record_payment')).toBe(false);
    type('#pay-amount', '60,50'); type('#pay-note', 'Pix'); submit(document.querySelector('.modal')); await tick(40);
    const calls = fake.log.rpc.filter(r => r[0] === 'vi_admin_record_payment');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ p_ws: 'w1', p_month: '2026-12-01', p_amount: 60.5, p_note: 'Pix' });
    expect(calls[0][1].p_request).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sem a migração, o painel continua e avisa que receita está indisponível', async () => {
    await start({ db: { isAdmin: true, overview } }); await go('#admin'); await tick(40);
    expect($('#v').textContent).toContain('Indisponível: aplique a migração'); expect($('#v').textContent).toContain('Planos');
  });

  it('empresa vê o uso do limite de automações no plano', async () => {
    await start({ db: { usage: { ai: b, whatsapp: b, automations: { active: 1, limit: 3 } } } }); await go('#inteligencia'); await tick(30);
    document.querySelector('[data-vtab="automacao"]').click(); await tick();
    expect($('#v').textContent).toContain('Automações ativas: 1 de 3');
  });
});
