import { addDays, todayISO, diffDays, validISO, nextId } from './util.js';

export const DEFAULT_MESSAGE = 'Olá, {nome}! Faz um tempo que não nos vemos aqui na {empresa}. Posso ajudar com algum serviço?';

export const TEMPLATE_KINDS = { recuperacao: 'Recuperação', orcamento: 'Orçamento', cobranca: 'Cobrança', agenda: 'Agenda', geral: 'Geral' };

// Variáveis aceitas em cada tipo de modelo.
export const TEMPLATE_VARS = {
  recuperacao: ['nome', 'empresa'],
  orcamento: ['nome', 'empresa', 'numero', 'descricao', 'valor', 'validade'],
  cobranca: ['nome', 'empresa', 'descricao', 'valor', 'vencimento'],
  agenda: ['nome', 'empresa', 'titulo', 'data', 'hora'],
  geral: ['nome', 'empresa']
};

export const defaultTemplates = (recoveryText = DEFAULT_MESSAGE) => [
  { id: 1, name: 'Recuperação de cliente', kind: 'recuperacao', text: recoveryText },
  { id: 2, name: 'Envio de orçamento', kind: 'orcamento', text: 'Olá, {nome}! Segue o orçamento #{numero} ({descricao}), no valor de {valor}, válido até {validade}. Qualquer dúvida é só responder esta mensagem. — {empresa}' },
  { id: 3, name: 'Lembrete de cobrança', kind: 'cobranca', text: 'Olá, {nome}! Passando para lembrar do pagamento de {descricao}, no valor de {valor}, com vencimento em {vencimento}. Se já pagou, desconsidere esta mensagem. — {empresa}' },
  { id: 4, name: 'Confirmação de agendamento', kind: 'agenda', text: 'Olá, {nome}! Confirmando nosso compromisso "{titulo}" em {data} às {hora}. — {empresa}' },
  { id: 5, name: 'Agradecimento', kind: 'geral', text: 'Olá, {nome}! Obrigado pela confiança. Foi um prazer atender você. — {empresa}' }
];

// Substitui {variavel}; variáveis desconhecidas ficam como estão para o usuário perceber.
export function renderTemplate(text, vars = {}) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (k in vars && vars[k] != null && vars[k] !== '') ? String(vars[k]) : m);
}

export const emptyProfile = () => ({ email: '', phone: '', document: '', address: '', website: '', logoPath: '', quoteTerms: '', quoteValidityDays: 7 });
const arr = v => Array.isArray(v) ? v : [];

// Aceita o formato antigo ({company, message, clients, quotes, followups}) e completa o que faltar,
// sem apagar nada do que já existe.
export function normalize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const message = typeof r.message === 'string' && r.message.trim() ? r.message : DEFAULT_MESSAGE;
  const today = todayISO();
  const data = {
    ...r,
    company: typeof r.company === 'string' && r.company.trim() ? r.company : 'Minha empresa',
    message,
    profile: { ...emptyProfile(), ...(r.profile && typeof r.profile === 'object' ? r.profile : {}) },
    clients: arr(r.clients).map(c => {
      // "lastDays" era um número fixo que nunca avançava; passa a derivar de uma data real.
      const last = validISO(c.lastActivity) ? c.lastActivity : addDays(today, -Math.max(0, Number(c.lastDays) || 0));
      return { email: '', document: '', address: '', contacts: [], ...c, contacts: arr(c.contacts), lastActivity: last };
    }),
    quotes: arr(r.quotes).map(q => ({ items: [], discount: 0, notes: '', ...q, items: arr(q.items) })),
    followups: arr(r.followups),
    transactions: arr(r.transactions),
    projects: arr(r.projects),
    tasks: arr(r.tasks),
    events: arr(r.events),
    templates: arr(r.templates).filter(t => t && t.name && t.text)
  };
  if (!data.templates.length) data.templates = defaultTemplates(message);
  data.templates.forEach(t => { if (!TEMPLATE_KINDS[t.kind]) t.kind = 'geral'; if (!t.id) t.id = nextId(data.templates); });
  refreshDays(data);
  return data;
}

// Recalcula os dias sem movimentação a partir da última atividade.
export function refreshDays(data, today = todayISO()) {
  data.clients.forEach(c => { c.lastDays = Math.max(0, diffDays(c.lastActivity || today, today)); });
}

export function touchClient(data, clientId, date = todayISO()) {
  const c = data.clients.find(x => x.id === Number(clientId));
  if (c) { c.lastActivity = date; c.lastDays = 0; }
}
