// Confirmação de recarga. Contrato genérico assinado (HMAC-SHA256 do corpo, cabeçalho x-signature: sha256=...).
// O projeto não tem gateway: o adaptador do gateway escolhido deve validar a assinatura dele e produzir este formato.
import { validSignature } from './whatsapp.js';

export async function paymentHandler(req, { env, admin }) {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const raw = await req.text();
  if (!await validSignature(env('PAYMENT_WEBHOOK_SECRET'), raw, req.headers.get('x-signature'))) return new Response('forbidden', { status: 401 });
  let e;
  try { e = JSON.parse(raw); } catch { return new Response('bad request', { status: 400 }); }
  if (e?.type !== 'payment.confirmed') return new Response('ignored');
  if (!/^[0-9a-f-]{36}$/i.test(e.order_id || '') || !e.payment_id || !e.provider || !/^\d+(\.\d{1,2})?$/.test(String(e.amount)) || e.currency !== 'BRL')
    return new Response('bad request', { status: 400 });
  const { data, error } = await admin().rpc('vi_confirm_topup', { p_order: e.order_id, p_provider: String(e.provider), p_payment_id: String(e.payment_id), p_amount: String(e.amount), p_currency: e.currency });
  if (error) { console.error('recarga', error.message); return new Response('not processed', { status: 409 }); }
  return new Response(String(data));
}
