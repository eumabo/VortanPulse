// Camada WhatsApp Business Platform (Cloud API). Desativada sem token e versão da API.
import { renderWaTemplate, templateParams } from './core.js';

export function waConfig(env) {
  const token = env('WHATSAPP_ACCESS_TOKEN'), version = env('WHATSAPP_API_VERSION');
  return token && version ? { token, version } : null;
}
const e164 = key => (key.length === 10 || key.length === 11 ? `55${key}` : key);

// Fora da janela de 24h desde a última mensagem do cliente, a Meta só aceita modelo aprovado.
export function buildPayload(job, now = Date.now()) {
  const base = { messaging_product: 'whatsapp', to: e164(job.phone_key) };
  if (job.last_inbound_at && now - Date.parse(job.last_inbound_at) < 24 * 36e5) return { ...base, type: 'text', text: { body: job.body } };
  const t = job.wa_template;
  if (!t?.name || !t?.body) return null;
  const params = templateParams(job.category, { name: job.client_name }, job.company, job.quote_id);
  if (renderWaTemplate(t.body, params) !== job.body) return null;
  const used = [...new Set(t.body.match(/\{\{\d\}\}/g) || [])].length;
  return { ...base, type: 'template', template: { name: t.name, language: { code: t.language || 'pt_BR' }, components: used ? [{ type: 'body', parameters: params.slice(0, used).map(text => ({ type: 'text', text })) }] : [] } };
}

// retryable só quando é certo que a mensagem NÃO saiu, para nunca duplicar envios.
export async function sendWhatsApp(cfg, phoneNumberId, job, fetchFn = fetch) {
  const payload = buildPayload(job);
  if (!payload) return { ok: false, retryable: false, rejected: true, error: 'Fora da janela de 24h e sem modelo aprovado correspondente.' };
  try {
    const res = await fetchFn(`https://graph.facebook.com/${cfg.version}/${encodeURIComponent(phoneNumberId)}/messages`, { method: 'POST', headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.messages?.[0]?.id) return { ok: true, id: j.messages[0].id };
    return { ok: false, retryable: res.status === 429, rejected: res.status >= 400 && res.status < 500, error: `WhatsApp ${res.status}: ${j.error?.message || 'resposta inesperada'}`.slice(0, 300) };
  } catch {
    return { ok: false, retryable: false, error: 'Resultado desconhecido (falha de rede). Confira no WhatsApp antes de reenviar.' };
  }
}

export async function validSignature(secret, rawBody, header) {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hex = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return safeEqual(header.slice(7), hex);
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
