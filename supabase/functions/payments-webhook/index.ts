import { createClient } from 'npm:@supabase/supabase-js@2.102.0';
import { paymentHandler } from '../_shared/payments.js';

const env = (k: string) => Deno.env.get(k) || '';
Deno.serve((req: Request) => paymentHandler(req, {
  env,
  admin: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
}));
