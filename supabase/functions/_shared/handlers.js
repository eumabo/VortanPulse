// Funções de backend. Dependências injetadas (env, admin, userClient, fetchFn) para permitir testes.
import { aiConfig, generateText, buildInput, SYSTEM } from './ai.js';
import { computeCost, maxCost } from './pricing.js';
import { waConfig, sendWhatsApp, validSignature, safeEqual } from './whatsapp.js';
import { DEFAULT_SETTINGS, CATEGORIES, findOpportunities, draftMessage, renderWaTemplate, templateParams, isOptOut, isComplaint } from './core.js';

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

// Usuário logado: estado das integrações (só booleanos) e redação por IA.
export async function assistantHandler(req, { env, admin, userClient, fetchFn }) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const authorization = req.headers.get('authorization') || '';
  const db = userClient(authorization);
  const { data: auth } = await db.auth.getUser(authorization.replace(/^Bearer /i, ''));
  if (!auth?.user) return json({ error: 'Não autenticado.' }, 401);
  const body = await req.json().catch(() => ({}));
  const ai = aiConfig(env);
  if (body.action === 'status') return json({ ai: ai ? ai.provider : null, whatsapp: !!waConfig(env) });
  if (body.action !== 'generate' || !CATEGORIES[body.category]) return json({ error: 'Pedido inválido.' }, 400);
  if (!ai) return json({ error: 'Integração de IA desativada.' }, 409);
  // RLS garante que só o workspace do próprio usuário é lido.
  must(await db.rpc('vi_usage_summary', { p_ws: body.workspaceId }));   // recusa quem não é da empresa
  const rec = must(await db.from('workspace_data').select('data').eq('workspace_id', body.workspaceId).maybeSingle());
  const data = rec?.data, client = data?.clients?.find(c => c.id === Number(body.clientId));
  if (!client) return json({ error: 'Cliente não encontrado.' }, 404);
  const quotes = (data.quotes || []).filter(q => q.clientId === client.id);
  // Textos da empresa são cortados para que 1 crédito não vire um pedido gigante.
  const cut = (v, n) => String(v ?? '').slice(0, n);
  const facts = { empresa: cut(data.company, 80), cliente: cut(client.name.split(' ')[0], 40), situacao: CATEGORIES[body.category], orcamentos: quotes.slice(0, 5).map(q => ({ numero: q.id, descricao: cut(q.description, 200), data: cut(q.date, 10), status: cut(q.status, 30) })) };
  const draft = draftMessage({ category: body.category, client, company: data.company, quote: quotes.find(q => q.id === Number(body.quoteId)), recoveryText: data.message });
  // Reserva o teto de custo antes de chamar o provedor. Valores vindos do navegador (créditos, custo, modelo) são ignorados.
  const service = admin();
  const ref = /^[0-9a-f-]{36}$/i.test(body.requestId || '') ? body.requestId : crypto.randomUUID();
  const short = cut(draft, 600);
  const ceiling = maxCost(ai.model, [SYSTEM, buildInput(facts, short)], ai.usdBrl);
  const reserved = await service.rpc('vi_ai_reserve', { p_ws: body.workspaceId, p_user: auth.user.id, p_ref: ref, p_credits: ceiling.credits, p_max_cost_brl: ceiling.costBrl });
  if (reserved.error || !reserved.data) return json({ error: reserved.error?.code === '23505' ? 'Pedido já processado.' : reserved.error?.message || 'Sem créditos.' }, 429);
  const settle = async (cost, usage) => {
    const r = await service.rpc('vi_ai_settle', { p_id: reserved.data, p_credits: cost.credits, p_model: ai.model,
      p_in: usage?.input ?? null, p_cached: usage?.cached ?? null, p_cache_write: usage?.cacheWrite ?? null, p_out: usage?.output ?? null,
      p_cost_usd: cost.costUsd, p_cost_brl: cost.costBrl, p_usd_brl: cost.usdBrl });
    if (r.error) console.error('cobrança de IA', r.error.message);   // a reserva vence sozinha no banco
  };
  const free = { credits: 0, costUsd: '0', costBrl: '0', usdBrl: ceiling.usdBrl };
  // Marca "enviado": se a função cair depois daqui, a reserva vencida é cobrada; antes daqui, é devolvida.
  const started = await service.rpc('vi_ai_start', { p_id: reserved.data });
  if (started.error || !started.data) { await settle(free); return json({ error: 'Não foi possível iniciar a geração.' }, 503); }
  const meta = {};
  let out;
  try { out = json({ text: await generateText(ai, facts, short, fetchFn, meta) }); }
  catch (e) { out = json({ error: e.message }, 502); }
  let cost = free;
  if (meta.billed !== false) {   // sem consumo informado (rede/tempo esgotado): cobra o teto reservado
    try { cost = meta.usage ? computeCost(ai.model, meta.usage, ai.usdBrl) : ceiling; } catch { cost = ceiling; }
  }
  await settle(cost, meta.usage);
  return out;
}

// Processo agendado: 1) cria envios automáticos autorizados; 2) processa a fila.
export async function workerHandler(req, { env, admin, fetchFn, today = new Date().toISOString().slice(0, 10) }) {
  const secret = env('WORKER_SECRET');
  if (!secret || !safeEqual(req.headers.get('x-worker-secret') || '', secret)) return json({ error: 'Não autorizado.' }, 401);
  const wa = waConfig(env);
  if (!wa) return json({ disabled: true, queued: 0, sent: 0, failed: 0 });
  const db = admin(), result = { queued: 0, sent: 0, failed: 0 };
  const list = must(await db.from('intelligence_settings').select('*').eq('automation_enabled', true)) || [];
  for (const settings of list) {
    const ws = settings.workspace_id;
    try {
      const channel = must(await db.from('intelligence_channels').select('enabled').eq('workspace_id', ws).maybeSingle());
      if (!channel?.enabled) continue;
      const data = must(await db.from('workspace_data').select('data').eq('workspace_id', ws).maybeSingle())?.data;
      if (!data) continue;
      const messages = must(await db.from('intelligence_messages').select('dedupe_key,phone_key,status,sent_at,created_at').eq('workspace_id', ws).order('created_at', { ascending: false }).limit(1000));
      const contacts = must(await db.from('intelligence_contacts').select('*').eq('workspace_id', ws));
      for (const o of findOpportunities(data, { settings: { ...DEFAULT_SETTINGS, ...settings }, messages, contacts, today })) {
        const t = settings.wa_templates?.[o.category];
        if (settings.rules?.[o.category] !== 'automatico' || !t?.name || !t?.body) continue;   // automático só com modelo aprovado
        const text = renderWaTemplate(t.body, templateParams(o.category, { name: o.clientName }, data.company, o.quoteId));
        const { error } = await db.rpc('vi_enqueue_auto', { p_ws: ws, p_client_id: o.clientId, p_client_name: o.clientName, p_phone: o.phone, p_category: o.category, p_body: text, p_dedupe_key: o.dedupeKey, p_quote_id: o.quoteId ?? null });
        if (!error) result.queued++;   // recusas (consentimento, limite, duplicidade) são esperadas
      }
    } catch (e) { console.error('automação', ws, e.message); }
  }
  for (const job of must(await db.rpc('vi_claim_queue', { p_limit: 20 })) || []) {
    const r = await sendWhatsApp(wa, job.phone_number_id, job, fetchFn);
    must(await db.rpc('vi_complete_job', { p_queue_id: job.queue_id, p_ok: r.ok, p_provider_id: r.id ?? null, p_error: r.error ?? null, p_retryable: !!r.retryable, p_rejected: !!r.rejected }));
    result[r.ok ? 'sent' : 'failed']++;
  }
  return json(result);
}

// Webhook da Meta: verificação (GET) e eventos assinados (POST).
export async function webhookHandler(req, { env, admin }) {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const token = env('WHATSAPP_VERIFY_TOKEN');
    return token && url.searchParams.get('hub.verify_token') === token ? new Response(url.searchParams.get('hub.challenge') || '') : new Response('forbidden', { status: 403 });
  }
  const raw = await req.text();
  if (!await validSignature(env('WHATSAPP_APP_SECRET'), raw, req.headers.get('x-hub-signature-256'))) return new Response('forbidden', { status: 401 });
  const db = admin();
  for (const change of JSON.parse(raw).entry?.flatMap(e => e.changes || []) || []) {
    const v = change.value || {}, number = v.metadata?.phone_number_id;
    for (const m of v.messages || []) {
      const text = m.text?.body || m.button?.text || `[${m.type}]`;
      must(await db.rpc('vi_inbound', { p_phone_number_id: number, p_from: m.from, p_body: text.slice(0, 2000), p_provider_id: m.id, p_complaint: isComplaint(text), p_opt_out: isOptOut(text) }));
    }
    for (const s of v.statuses || []) must(await db.rpc('vi_status_update', { p_phone_number_id: number, p_provider_id: s.id, p_status: s.status, p_error: s.errors?.[0]?.title ?? null }));
  }
  return new Response('ok');
}
