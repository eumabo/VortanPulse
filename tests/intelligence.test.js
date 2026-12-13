import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { findOpportunities, checkText, isOptOut, isComplaint, DEFAULT_SETTINGS } from '../supabase/functions/_shared/core.js';
import { aiConfig, generateText } from '../supabase/functions/_shared/ai.js';
import { buildPayload, sendWhatsApp, validSignature } from '../supabase/functions/_shared/whatsapp.js';
import { paymentHandler } from '../supabase/functions/_shared/payments.js';
import { assistantHandler, workerHandler, webhookHandler } from '../supabase/functions/_shared/handlers.js';

const env = o => k => o[k] || '';
const data = { company: 'Emp', clients: [{ id: 1, name: 'Ana Souza', phone: '(27) 99812-3401', lastActivity: '2026-01-10' }], quotes: [{ id: 1048, clientId: 1, description: 'Freios', createdAt: '2026-12-01', status: 'Enviado' }] };
const opts = extra => ({ settings: DEFAULT_SETTINGS, today: '2026-12-12', ...extra });

describe('regras', () => {
  it('uma oportunidade por contato, sem repetir nem contatar bloqueado', () => {
    const [o, ...rest] = findOpportunities(data, opts());
    expect(o.category).toBe('orcamento'); expect(rest).toHaveLength(0);
    expect(findOpportunities(data, opts({ messages: [{ dedupe_key: o.dedupeKey, phone_key: o.phoneKey, status: 'rejeitada', created_at: '2026-12-11' }] }))).toHaveLength(0);
    expect(findOpportunities(data, opts({ contacts: [{ phone_key: '27998123401', blocked: true }] }))).toHaveLength(0);
  });
  it('alerta descontos, promessas e valores inventados', () => {
    expect(checkText('Olá, tudo bem?')).toHaveLength(0);
    expect(checkText('Damos 10% de desconto')).toHaveLength(1);
    expect(checkText('Garantimos entregar até amanhã')).toHaveLength(1);
    expect(checkText('Fica por R$ 99,00')).toHaveLength(1);
  });
  it('reconhece pedido de parada e reclamação', () => {
    expect(isOptOut('PARAR')).toBe(true); expect(isOptOut('não quero mais receber')).toBe(true); expect(isOptOut('pode parar aí amanhã?')).toBe(false);
    expect(isComplaint('Péssimo atendimento')).toBe(true);
  });
});

describe('integrações (com rede simulada)', () => {
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const job = { phone_key: '27998123401', body: 'Oi', category: 'reativacao', client_name: 'Ana', company: 'Emp', phone_number_id: '1' };

  it('ficam desativadas sem credenciais', async () => {
    expect(aiConfig(env({}))).toBeNull();
    const res = await workerHandler(new Request('https://x', { method: 'POST', headers: { 'x-worker-secret': 's' } }), { env: env({ WORKER_SECRET: 's' }) });
    expect(await res.json()).toMatchObject({ disabled: true, sent: 0 });
    const denied = await workerHandler(new Request('https://x', { method: 'POST' }), { env: env({ WORKER_SECRET: 's' }) });
    expect(denied.status).toBe(401);
    const anon = await assistantHandler(new Request('https://x', { method: 'POST' }), { env: env({}), userClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) });
    expect(anon.status).toBe(401);
  });
  it('recusa texto de IA com desconto', async () => {
    const cfg = { provider: 'openai', key: 'k', model: 'gpt-6-luna' };
    expect(await generateText(cfg, {}, 'Oi', reply({ choices: [{ message: { content: 'Olá, Ana!' } }] }))).toBe('Olá, Ana!');
    let error = ''; await generateText(cfg, {}, 'Oi', reply({ choices: [{ message: { content: 'Tem desconto!' } }] })).catch(e => { error = e.message; });
    expect(error).toContain('recusado');
  });
  it('respeita a janela de 24h e nunca repete envio incerto', async () => {
    expect(buildPayload(job)).toBeNull();
    expect(buildPayload({ ...job, last_inbound_at: new Date().toISOString() }).type).toBe('text');
    expect(buildPayload({ ...job, body: 'Oi Ana', wa_template: { name: 't', body: 'Oi {{1}}' } }).type).toBe('template');
    const open = { ...job, last_inbound_at: new Date().toISOString() }, cfg = { token: 't', version: 'v' };
    expect(await sendWhatsApp(cfg, '1', open, reply({ messages: [{ id: 'wamid' }] }))).toMatchObject({ ok: true, id: 'wamid' });
    expect((await sendWhatsApp(cfg, '1', open, reply({}, 429))).retryable).toBe(true);
    expect((await sendWhatsApp(cfg, '1', open, async () => { throw new Error('rede'); })).retryable).toBe(false);
  });
  it('webhook só aceita assinatura válida e repassa o pedido de parada', async () => {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '9' }, messages: [{ from: '5527998123401', id: 'a', type: 'text', text: { body: 'parar' } }] } }] }] });
    const sig = `sha256=${createHmac('sha256', 'sec').update(raw).digest('hex')}`;
    expect(await validSignature('sec', raw, sig)).toBe(true);
    const calls = [], deps = { env: env({ WHATSAPP_APP_SECRET: 'sec' }), admin: () => ({ rpc: async (fn, a) => { calls.push([fn, a]); return { error: null }; } }) };
    const bad = await webhookHandler(new Request('https://x', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=00' } }), deps);
    expect(bad.status).toBe(401); expect(calls).toHaveLength(0);
    await webhookHandler(new Request('https://x', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig } }), deps);
    expect(calls[0][1]).toMatchObject({ p_opt_out: true, p_phone_number_id: '9' });
  });
});

describe('cobrança de IA no backend (rede e banco simulados)', () => {
  const vars = env({ OPENAI_API_KEY: 'k', AI_USD_BRL: '6', AI_USD_BRL_UPDATED_AT: new Date().toISOString() });
  async function run({ reserve = { data: 'u1' }, member = null, start = { data: true }, fetchFn, body = {} } = {}) {
    const calls = [], fetched = [];
    const user = { auth: { getUser: async () => ({ data: { user: { id: 'x' } } }) }, rpc: async () => ({ data: {}, error: member }),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: { ...data, message: 'z'.repeat(5000) } } }) }) }) }) };
    const res = await assistantHandler(new Request('https://x', { method: 'POST', body: JSON.stringify({ action: 'generate', workspaceId: 'w', clientId: 1, category: 'reativacao', ...body }) }), {
      env: vars, userClient: () => user, admin: () => ({ rpc: async (fn, a) => { calls.push([fn, a]); return fn === 'vi_ai_reserve' ? reserve : fn === 'vi_ai_start' ? start : { error: null }; } }),
      fetchFn: async (u, o) => { fetched.push([u, o.body]); return fetchFn(); } });
    return { status: res.status, calls, fetched, settle: calls.find(c => c[0] === 'vi_ai_settle')?.[1], reserved: calls[0]?.[1] };
  }
  const usage = { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } };
  const answer = (content, code = 200, u = usage) => async () => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: u }), { status: code });

  it('sem saldo, Básico ou sem vínculo não chama a OpenAI', async () => {
    for (const message of ['Créditos de IA insuficientes.', 'A IA está disponível somente nos planos pagos.']) {
      const r = await run({ reserve: { error: { message } }, fetchFn: answer('Olá') });
      expect(r.status).toBe(429); expect(r.fetched).toHaveLength(0);
    }
    const outsider = await run({ member: { message: 'Sem acesso' }, fetchFn: answer('Olá') }).catch(() => null);
    expect(outsider).toBeNull();
    const notStarted = await run({ start: { data: false }, fetchFn: answer('Olá') });
    expect(notStarted.fetched).toHaveLength(0); expect(notStarted.settle.p_credits).toBe(0);
  });
  it('reserva o teto, liquida o consumo real e ignora valores do navegador', async () => {
    const r = await run({ fetchFn: answer('Olá, Ana!'), body: { credits: 0, p_credits: 0, model: 'outro', cost: 0 } });
    expect(r.fetched[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    expect(r.fetched[0][1]).toContain('"model":"gpt-6-luna"'); expect(r.fetched[0][1].length).toBeLessThan(2500);
    expect(r.settle).toMatchObject({ p_id: 'u1', p_credits: 6, p_in: 1000, p_cached: 400, p_out: 200 });
    expect(r.settle.p_credits).toBeLessThan(r.reserved.p_credits);
  });
  it('erro HTTP devolve; rede ou resposta sem consumo cobra o teto', async () => {
    expect((await run({ fetchFn: answer('', 500) })).settle.p_credits).toBe(0);
    for (const fetchFn of [async () => { throw new Error('tempo'); }, answer('Olá', 200, null)]) {
      const r = await run({ fetchFn: fetchFn });
      expect(r.settle.p_in).toBeNull(); expect(r.settle.p_credits).toBe(r.reserved.p_credits);
    }
    expect((await run({ fetchFn: answer('Tem desconto!') })).settle.p_credits).toBe(6);
  });
});

describe('webhook de recarga (banco simulado)', () => {
  const body = JSON.stringify({ type: 'payment.confirmed', order_id: '11111111-1111-1111-1111-111111111111', payment_id: 'p1', provider: 'gw', amount: '20.00', currency: 'BRL' });
  const sign = raw => `sha256=${createHmac('sha256', 's').update(raw).digest('hex')}`;
  it('só confirma com assinatura válida; o valor segue para o banco conferir', async () => {
    const calls = [], deps = { env: env({ PAYMENT_WEBHOOK_SECRET: 's' }), admin: () => ({ rpc: async (fn, a) => { calls.push([fn, a]); return { data: calls.length > 1 ? 'duplicado' : 'creditado' }; } }) };
    const post = (raw, sig) => paymentHandler(new Request('https://x', { method: 'POST', body: raw, headers: { 'x-signature': sig } }), deps);
    expect((await post(body, 'sha256=00')).status).toBe(401);
    expect((await post(body.replace('20.00', '2000.00'), sign(body))).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(await (await post(body, sign(body))).text()).toBe('creditado');
    expect(await (await post(body, sign(body))).text()).toBe('duplicado');
    expect(calls[0][0]).toBe('vi_confirm_topup'); expect(calls[0][1]).toMatchObject({ p_amount: '20.00', p_payment_id: 'p1' });
  });
});
