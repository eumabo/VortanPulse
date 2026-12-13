import { createClient } from 'npm:@supabase/supabase-js@2.102.0';
import { assistantHandler } from '../_shared/handlers.js';

const env = (k: string) => Deno.env.get(k) || '';
const noSession = { auth: { persistSession: false } };
Deno.serve((req: Request) => assistantHandler(req, {
  env,
  admin: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), noSession),
  userClient: (authorization: string) => createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { ...noSession, global: { headers: { Authorization: authorization } } })
}));
