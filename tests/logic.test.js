import { describe, it, expect } from 'vitest';
import { validCPF, validCNPJ, phoneKey, waNumber, findDuplicateClient, toCSV, addDays, monthRange, brToISO, validISO, initials, esc } from '../src/lib/util.js';
import { normalize, renderTemplate, defaultTemplates, refreshDays } from '../src/lib/model.js';
import { summarize, txStatus } from '../src/modules/finance.js';
import { buildReport, periodRange } from '../src/modules/reports.js';
import { findConflict, itemsOn } from '../src/modules/agenda.js';

describe('validações', () => {
  it('CPF/CNPJ com dígito verificador', () => {
    expect(validCPF('529.982.247-25')).toBe(true); expect(validCPF('529.982.247-24')).toBe(false); expect(validCPF('111.111.111-11')).toBe(false);
    expect(validCNPJ('11.222.333/0001-81')).toBe(true); expect(validCNPJ('11.222.333/0001-82')).toBe(false);
  });
  it('telefone: chave de comparação e número do wa.me com DDI 55', () => {
    expect(phoneKey('+55 (27) 99812-3401')).toBe('27998123401'); expect(phoneKey('27998123401')).toBe('27998123401');
    expect(waNumber('(27) 99812-3401')).toBe('5527998123401'); expect(waNumber('+55 27 99812-3401')).toBe('5527998123401');
  });
  it('datas', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02'); expect(monthRange('2028-02')).toEqual(['2028-02-01', '2028-02-29']);
    expect(brToISO('08/12/2026')).toBe('2026-12-08'); expect(validISO('2026-02-30')).toBe(false);
  });
  it('escape de HTML e iniciais', () => { expect(esc('<img onerror="x">')).not.toContain('<'); expect(initials('Vortan Systems')).toBe('VS'); });
});

describe('duplicidade de clientes', () => {
  const clients = [{ id: 1, name: 'Ana', phone: '(27) 99812-3401', email: 'ana@x.com', document: '529.982.247-25' }];
  it('detecta telefone (com/sem máscara e DDI), e-mail e documento', () => {
    expect(findDuplicateClient(clients, { phone: '+5527998123401' })?.field).toBe('telefone');
    expect(findDuplicateClient(clients, { phone: '2733330000', email: 'ANA@x.com' })?.field).toBe('e-mail');
    expect(findDuplicateClient(clients, { phone: '2733330000', document: '52998224725' })?.field).toBe('CPF/CNPJ');
  });
  it('ignora o próprio cliente na edição e aceita dados novos', () => {
    expect(findDuplicateClient(clients, { phone: '27998123401' }, 1)).toBeNull(); expect(findDuplicateClient(clients, { phone: '27999999999' })).toBeNull();
  });
});

describe('normalização de dados antigos', () => {
  it('mantém tudo que existia e converte lastDays em data real', () => {
    const old = { company: 'Oficina X', message: 'Oi {nome}', clients: [{ id: 1, name: 'A', phone: '27999990000', lastDays: 60 }], quotes: [{ id: 1048, clientId: 1, description: 'x', date: '08/12/2026', items: [{ name: 'a', qty: 1, price: 10 }], total: 10, status: 'Aberto' }], followups: [{ id: 1, clientId: 1, status: 'Pendente' }] };
    const d = normalize(old);
    expect(d.company).toBe('Oficina X'); expect(d.quotes[0].total).toBe(10); expect(d.followups).toHaveLength(1);
    expect(d.clients[0].lastDays).toBe(60); expect(d.clients[0].lastActivity).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(d.transactions).toEqual([]); expect(d.templates[0].text).toBe('Oi {nome}');
  });
  it('aceita registro vazio e lixo', () => { expect(normalize(null).company).toBe('Minha empresa'); expect(normalize({ clients: 'x', quotes: 5 }).clients).toEqual([]); });
  it('inatividade avança com o tempo (antes ficava parada)', () => {
    const d = normalize({ clients: [{ id: 1, name: 'A', phone: '1', lastActivity: '2026-01-01' }] }); refreshDays(d, '2026-01-31'); expect(d.clients[0].lastDays).toBe(30);
  });
});

describe('modelos de mensagem', () => {
  it('substitui todas as ocorrências e mantém variáveis desconhecidas visíveis', () => {
    expect(renderTemplate('{nome} {nome} {x}', { nome: 'Ana' })).toBe('Ana Ana {x}');
    expect(defaultTemplates().map(t => t.kind)).toEqual(['recuperacao', 'orcamento', 'cobranca', 'agenda', 'geral']);
  });
});

describe('financeiro e relatórios', () => {
  const tx = [
    { id: 1, type: 'receita', description: 'a', amount: 1000, dueDate: '2026-12-05', status: 'Pago', paidDate: '2026-12-06', category: 'Serviços', clientId: 1 },
    { id: 2, type: 'receita', description: 'b', amount: 500.5, dueDate: '2026-12-01', status: 'Pendente', category: 'Vendas' },
    { id: 3, type: 'despesa', description: 'c', amount: 300, dueDate: '2026-12-10', status: 'Pago', paidDate: '2026-12-10', category: 'Aluguel' },
    { id: 4, type: 'despesa', description: 'd', amount: 200, dueDate: '2026-12-20', status: 'Pendente' },
    { id: 5, type: 'receita', description: 'e', amount: 999, dueDate: '2026-11-05', status: 'Pago', paidDate: '2026-11-05' }
  ];
  it('resumo respeita o período e contas em aberto/vencidas', () => {
    const s = summarize(tx, '2026-12-01', '2026-12-31', '2026-12-12');
    expect(s).toMatchObject({ received: 1000, paid: 300, balance: 700, toReceive: 500.5, toPay: 200, overdueReceive: 500.5, overduePay: 0 });
  });
  it('status exibido', () => { expect(txStatus(tx[1], '2026-12-12')).toBe('Vencido'); expect(txStatus(tx[3], '2026-12-12')).toBe('A pagar'); expect(txStatus(tx[0])).toBe('Recebido'); });
  it('relatório agrega categorias, orçamentos e tarefas', () => {
    const d = normalize({ clients: [{ id: 1, name: 'Ana', phone: '1', lastActivity: '2026-12-01' }], transactions: tx, quotes: [{ id: 1, clientId: 1, total: 100, status: 'Aprovado', createdAt: '2026-12-02', date: '02/12/2026' }, { id: 2, clientId: 1, total: 50, status: 'Recusado', createdAt: '2026-12-03', date: '03/12/2026' }, { id: 3, clientId: 1, total: 70, status: 'Aberto', createdAt: '2026-10-03', date: '03/10/2026' }], tasks: [{ id: 1, title: 't', status: 'A fazer', dueDate: '2026-12-01' }, { id: 2, title: 'u', status: 'Concluída', doneDate: '2026-12-05' }] });
    const r = buildReport(d, '2026-12-01', '2026-12-31', '2026-12-12');
    expect(r.incomeByCategory).toEqual([['Serviços', 1000]]); expect(r.quotes).toMatchObject({ created: 2, approvedCount: 1, rate: 50, approvedValue: 100 });
    expect(r.tasks).toEqual({ open: 1, overdue: 1, done: 1 }); expect(r.clients.top).toEqual([['Ana', 1000]]); expect(r.monthly).toHaveLength(6);
  });
  it('períodos', () => { expect(periodRange('mes-anterior', '', '', '2026-12-12')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' }); expect(periodRange('3meses', '', '', '2026-12-12').from).toBe('2026-10-01'); });
});

describe('agenda', () => {
  const d = normalize({ events: [{ id: 1, title: 'A', date: '2026-12-12', start: '10:00', end: '11:00', status: 'Agendado' }, { id: 2, title: 'B', date: '2026-12-12', start: '15:00', status: 'Cancelado' }], followups: [{ id: 1, clientId: 1, reason: 'r', date: '12/12/2026', status: 'Pendente' }], tasks: [{ id: 1, title: 't', dueDate: '2026-12-12', status: 'A fazer' }], transactions: [{ id: 1, type: 'receita', description: 'x', amount: 1, dueDate: '2026-12-12', status: 'Pendente' }] });
  it('detecta choque de horário e ignora cancelados', () => {
    expect(findConflict(d, { date: '2026-12-12', start: '10:30', end: '12:00' })?.title).toBe('A');
    expect(findConflict(d, { date: '2026-12-12', start: '11:00', end: '12:00' })).toBeNull(); expect(findConflict(d, { date: '2026-12-12', start: '15:00' })).toBeNull();
  });
  it('reúne eventos, tarefas, contas e retornos do dia', () => { expect(itemsOn('2026-12-12', d).map(i => i.kind).sort()).toEqual(['conta', 'evento', 'evento', 'retorno', 'tarefa']); });
});

describe('CSV', () => {
  it('escapa e neutraliza fórmulas', () => {
    const csv = toCSV([['a;b', '=1+1', 10.5, 'x"y']]); expect(csv).toContain('"a;b"'); expect(csv).toContain("'=1+1"); expect(csv).toContain('10,50'); expect(csv).toContain('"x""y"');
  });
});
