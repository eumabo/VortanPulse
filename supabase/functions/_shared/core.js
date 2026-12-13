// Vortan Intelligence — regras puras, usadas pelo app (Vite) e pelas Edge Functions (Deno).
// Sem DOM, sem rede. Só trabalha com dados que existem no workspace.

export const CATEGORIES = { reativacao: 'Cliente inativo', orcamento: 'Orçamento sem resposta', acompanhamento: 'Acompanhamento', reclamacao: 'Reclamação', promocional: 'Promocional' };
export const PROMOTIONAL = ['reativacao', 'promocional'];
export const STATUS = { pendente: 'Aguardando aprovação', aprovada: 'Aprovada', na_fila: 'Na fila', enviando: 'Enviando', enviada: 'Enviada', entregue: 'Entregue', lida: 'Lida', falhou: 'Falhou', rejeitada: 'Rejeitada', cancelada: 'Cancelada' };
export const SENT = ['enviada', 'entregue', 'lida'];
export const DEFAULT_SETTINGS = {
  automation_enabled: false,
  rules: { reativacao: 'aprovacao', orcamento: 'aprovacao', acompanhamento: 'aprovacao', reclamacao: 'aprovacao', promocional: 'aprovacao' },
  inactive_days: 30, quote_wait_days: 3, min_days_between: 7, max_per_contact_30d: 3, daily_limit: 30,
  send_start_hour: 9, send_end_hour: 18, timezone: 'America/Sao_Paulo', wa_templates: {}
};

export const phoneKey = s => { let d = String(s ?? '').replace(/\D/g, ''); if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2); return d; };
const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';
const isoFromBR = s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

// Texto aprovado do WhatsApp: {{1}} nome, {{2}} empresa, {{3}} número do orçamento.
export const templateParams = (category, client, company, quoteId) => [firstName(client.name), company, ...(category === 'orcamento' ? [String(quoteId ?? '')] : [])];
export const renderWaTemplate = (body, params) => String(body || '').replace(/\{\{(\d)\}\}/g, (m, n) => params[n - 1] ?? m);

// Rascunho determinístico. Não cita preço, prazo, desconto nem anotações internas.
export function draftMessage({ category, client, company, quote, recoveryText }) {
  const nome = firstName(client.name);
  if (category === 'reativacao' && recoveryText) return recoveryText.replace(/\{nome\}/g, nome).replace(/\{empresa\}/g, company);
  if (category === 'orcamento' && quote) return `Olá, ${nome}! Aqui é da ${company}. Você conseguiu avaliar o orçamento #${quote.id} (${quote.description})? Se tiver alguma dúvida, é só responder.`;
  if (category === 'reclamacao') return `Olá, ${nome}. Aqui é da ${company}. Recebemos a sua mensagem e queremos entender melhor o que aconteceu. Pode nos contar os detalhes?`;
  return `Olá, ${nome}! Aqui é da ${company}. Estou passando para dar continuidade ao nosso contato. Posso ajudar em algo?`;
}

export function findOpportunities(data, { settings = DEFAULT_SETTINGS, messages = [], contacts = [], today }) {
  const out = [], company = data.company || '';
  const contactOf = k => contacts.find(c => c.phone_key === k);
  const used = new Set(messages.filter(m => m.status !== 'cancelada').map(m => m.dedupe_key));
  const recent = k => messages.some(m => m.phone_key === k && !['rejeitada', 'cancelada', 'falhou'].includes(m.status)
    && daysBetween(String(m.sent_at || m.created_at).slice(0, 10), today) < settings.min_days_between);
  const add = (category, client, extra) => {
    const key = phoneKey(client.phone);
    if (key.length < 10 || contactOf(key)?.blocked || used.has(extra.dedupeKey) || recent(key) || out.some(o => o.phoneKey === key)) return;
    out.push({ category, clientId: client.id, clientName: client.name, phone: client.phone, phoneKey: key, ...extra,
      body: draftMessage({ category, client, company, quote: extra.quote, recoveryText: data.message }) });
  };
  const clients = data.clients || [], quotes = data.quotes || [], byId = id => clients.find(c => c.id === Number(id));
  const waiting = quotes.filter(q => ['Enviado', 'Aguardando resposta'].includes(q.status));
  for (const q of waiting) {
    const c = byId(q.clientId), since = q.createdAt || isoFromBR(q.date);
    if (!c || !since) continue;
    const days = daysBetween(since, today);
    if (days >= settings.quote_wait_days) add('orcamento', c, { quoteId: q.id, quote: q, days, reason: `Orçamento #${q.id} sem resposta, criado há ${days} dias`, dedupeKey: `orc:${q.id}:${phoneKey(c.phone)}:${since}` });
  }
  for (const f of data.followups || []) {
    const c = byId(f.clientId), due = isoFromBR(f.date);
    if (c && f.status === 'Pendente' && due && due <= today) add('acompanhamento', c, { followupId: f.id, days: daysBetween(due, today), reason: `Acompanhamento vencido: ${f.reason}`, dedupeKey: `acomp:${f.id}:${phoneKey(c.phone)}:${due}` });
  }
  for (const c of clients) {
    if (!c.lastActivity || waiting.some(q => q.clientId === c.id)) continue;
    const days = daysBetween(c.lastActivity, today);
    if (days >= settings.inactive_days) add('reativacao', c, { days, reason: `Sem interação há ${days} dias`, dedupeKey: `reativ:${phoneKey(c.phone)}:${c.lastActivity}` });
  }
  return out;
}

// Alertas sobre texto escrito por IA (bloqueiam o uso) ou por pessoas (só avisam).
export function checkText(text, context = '') {
  const t = String(text || ''), c = String(context), issues = [];
  if (!t.trim()) issues.push('Mensagem vazia.');
  if (t.length > 1000) issues.push('Mensagem com mais de 1000 caracteres.');
  if (/descont|promo[çc]|gr[aá]tis|brinde|cortesia|cupom|\boferta|\d\s?%/i.test(t)) issues.push('Menciona desconto, brinde ou promoção.');
  if (/garant|promet|sem custo|reembols|estorn|at[ée] (amanh|hoje|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)/i.test(t)) issues.push('Contém promessa ou compromisso.');
  const facts = t.match(/R\$\s?[\d.,]+|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g) || [];
  if (facts.some(f => !c.includes(f))) issues.push('Cita valor ou data que não está no histórico.');
  return issues;
}

const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export const isOptOut = s => { const t = plain(s); return /^(parar|pare|sair|stop|cancelar|descadastrar)[.!]*$/.test(t) || /nao quero (mais )?receber|nao (me )?(envie|mande)m? mais|pare(m)? de (me )?(enviar|mandar)|me (tire|remova)m? da lista|descadastr/.test(t); };
export const isComplaint = s => /reclam|insatisfeit|pessim|horrivel|decepcion|procon|defeito|nao funcion|problema|estorno|reembolso/.test(plain(s));
