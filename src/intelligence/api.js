import { store } from '../lib/store.js';
import { DEFAULT_SETTINGS } from '../../supabase/functions/_shared/core.js';

const blank = () => ({ status: 'idle', messages: [], contacts: [], interactions: [], settings: { ...DEFAULT_SETTINGS }, apiChannel: false, usage: null, integrations: { ai: null, whatsapp: false } });
export let intel = blank();
let generation = 0;
export function resetIntel() { generation++; intel = blank(); }

const q = t => store.supabase.from(`intelligence_${t}`).select('*').eq('workspace_id', store.workspaceId);
export async function loadIntel() {
  const mine = ++generation, ws = store.workspaceId;
  if (!ws) return;
  if (intel.status === 'idle') intel.status = 'loading';
  let res;
  try {
    res = await Promise.all([q('messages').order('created_at', { ascending: false }).limit(500), q('contacts'), q('interactions').order('created_at', { ascending: false }).limit(500), q('settings').maybeSingle(), q('channels').maybeSingle()]);
  } catch (e) { res = [{ error: e }]; }
  if (mine !== generation || ws !== store.workspaceId) return;   // resposta de uma sessão anterior: descarta
  const error = res.find(r => r.error)?.error;
  if (error) { intel.status = ['42P01', 'PGRST205'].includes(error.code) ? 'missing' : 'error'; return; }
  const [messages, contacts, interactions, settings, channel] = res.map(r => r.data);
  Object.assign(intel, { status: 'ready', messages: messages || [], contacts: contacts || [], interactions: interactions || [], settings: { ...DEFAULT_SETTINGS, ...(settings || {}) }, apiChannel: !!channel?.enabled });
  try {
    const { data, error: e } = await store.supabase.rpc('vi_usage_summary', { p_ws: ws });
    if (mine === generation) intel.usage = !e && data ? data : null;
  } catch { /* migração de créditos não aplicada */ }
  try {
    const { data, error: e } = await store.supabase.functions.invoke('intelligence-assistant', { body: { action: 'status' } });
    if (mine === generation && !e && data) intel.integrations = data;
  } catch { /* função não publicada: integrações seguem desativadas */ }
}

// Toda escrita passa por funções do banco, que validam empresa, consentimento e limites.
export async function call(fn, args) {
  const { error } = await store.supabase.rpc(fn, args);
  if (!error) return true;
  store.toast(error.code === '23505' ? 'Já existe uma mensagem para esta oportunidade.' : error.message || 'Não foi possível concluir.');
  return false;
}
export async function generateWithAI(body) {
  const { data, error } = await store.supabase.functions.invoke('intelligence-assistant', { body: { action: 'generate', workspaceId: store.workspaceId, requestId: crypto.randomUUID(), ...body } });
  if (!error && data?.text) return { text: data.text };
  const detail = await error?.context?.json?.().catch(() => null);
  return { error: detail?.error || 'A IA não gerou um texto utilizável.' };
}
export const isBlocked = phone => intel.contacts.some(c => c.blocked && c.phone_key === String(phone || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''));
