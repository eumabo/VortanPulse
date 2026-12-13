import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { findOpportunities, checkText, isOptOut, isComplaint, DEFAULT_SETTINGS } from '../supabase/functions/_shared/core.js';
import { aiConfig, generateText } from '../supabase/functions/_shared/ai.js';
import { buildPayload, sendWhatsApp, validSignature } from '../supabase/functions/_shared/whatsapp.js';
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
    const cfg = { provider: 'openai', key: 'k', model: 'm' };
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
  const vars = env({ AI_PROVIDER: 'openai', AI_API_KEY: 'k', AI_MODEL: 'm' });
  async function run({ reserve = { data: 'u1' }, member = null, fetchFn } = {}) {
    const calls = [], fetched = [];
    const user = { auth: { getUser: async () => ({ data: { user: { id: 'x' } } }) }, rpc: async () => ({ data: {}, error: member }),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: { ...data, message: 'z'.repeat(5000) } } }) }) }) }) };
    let status = 0;
    try {
      const res = await assistantHandler(new Request('https://x', { method: 'POST', body: JSON.stringify({ action: 'generate', workspaceId: 'w', clientId: 1, category: 'reativacao' }) }), {
        env: vars, userClient: () => user, admin: () => ({ rpc: async (fn, a) => { calls.push([fn, a]); return fn === 'vi_reserve_ai' ? reserve : { error: null }; } }),
        fetchFn: async (u, o) => { fetched.push(o.body); return fetchFn(); } });
      status = res.status;
    } catch { status = 500; }
    return { status, calls, fetched };
  }
  const answer = (content, code = 200) => async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: code });

  it('sem crédito ou sem vínculo não chama o provedor', async () => {
    const none = await run({ reserve: { error: { message: 'Limite' } }, fetchFn: answer('Olá') });
    expect(none.status).toBe(429); expect(none.fetched).toHaveLength(0);
    const outsider = await run({ member: { message: 'Sem acesso' }, fetchFn: answer('Olá') });
    expect(outsider.calls).toHaveLength(0); expect(outsider.fetched).toHaveLength(0);
  });
  it('confirma ou estorna conforme o resultado e limita o tamanho do pedido', async () => {
    const ok = await run({ fetchFn: answer('Olá, Ana!') });
    expect(ok.calls[1][1]).toMatchObject({ p_id: 'u1', p_charge: true });
    expect(ok.fetched[0].length).toBeLessThan(2500);
    expect((await run({ fetchFn: answer('', 500) })).calls[1][1]).toMatchObject({ p_charge: false });
    expect((await run({ fetchFn: answer('Tem desconto!') })).calls[1][1]).toMatchObject({ p_charge: true });
    expect((await run({ fetchFn: async () => { throw new Error('tempo'); } })).calls[1][1]).toMatchObject({ p_charge: true });
  });
});
