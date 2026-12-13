// Supabase simulado em memória: auth, tabelas com filtros eq/is, update com select e Storage.
export function createFake(seed = {}) {
  const db = {
    workspace_members: [{ workspace_id: 'w1', user_id: 'u1' }],
    workspace_data: [{ workspace_id: 'w1', data: seed.data ?? { company: 'Empresa Teste', clients: [], quotes: [], followups: [] }, updated_at: '2026-12-01T10:00:00.000Z' }],
    ...seed.db
  };
  const files = new Map(), log = { updates: 0, uploads: [], removed: [], authUpdates: [] };
  const user = { id: 'u1', email: 'dono@empresa.com' };
  let tick = 0;
  function builder(table) {
    const q = { op: 'select', filters: [], payload: null, ret: false, one: null };
    const run = () => {
      const rows = db[table] || [];
      const hit = rows.filter(r => q.filters.every(([k, kind, v]) => kind === 'is' ? (r[k] ?? null) === v : r[k] === v));
      if (q.op === 'update') {
        if (table === 'workspace_data' && seed.denyUpdate) return { data: [], error: null };
        hit.forEach(r => Object.assign(r, q.payload, { updated_at: new Date(Date.UTC(2026, 11, 2, 10, 0, ++tick)).toISOString() }));
        log.updates++;
        return { data: q.ret ? hit.map(r => ({ updated_at: r.updated_at })) : null, error: null };
      }
      if (q.one) { if (q.one === 'single' && hit.length !== 1) return { data: null, error: { message: 'not found' } }; return { data: hit[0] ?? null, error: null }; }
      return { data: hit, error: null };
    };
    const b = {
      select() { q.ret = true; return b; }, update(p) { q.op = 'update'; q.payload = p; return b; },
      eq(k, v) { q.filters.push([k, 'eq', v]); return b; }, is(k, v) { q.filters.push([k, 'is', v]); return b; },
      limit() { return b; }, order() { return b; }, single() { q.one = 'single'; return b; }, maybeSingle() { q.one = 'maybe'; return b; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); }
    };
    return b;
  }
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { user } }, error: null }), signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithPassword: async () => ({ data: { session: { user } }, error: null }), signUp: async () => ({ data: { session: null }, error: null }),
      updateUser: async p => { log.authUpdates.push(p); return { error: null }; }
    },
    from: builder,
    functions: { invoke: async () => ({ data: null, error: { message: 'function not deployed' } }) },
    // Imitação mínima das funções do banco: testa só a ligação da tela. As regras reais estão no SQL.
    rpc: async (fn, a) => {
      const msgs = (db.intelligence_messages ||= []), m = msgs.find(x => x.id === a.p_id);
      if (fn === 'vi_is_platform_admin') return { data: !!db.isAdmin, error: null };
      if (fn === 'vi_usage_summary') return { data: db.usage ?? null, error: null };
      if (fn === 'vi_admin_overview') return { data: db.overview, error: null };
      if (fn === 'vi_admin_finance') { (log.finance ||= []).push(a); return { data: db.finance ?? null, error: db.finance ? null : { message: 'function not found' } }; }
      (log.rpc ||= []).push([fn, a]);
      if (fn === 'vi_create_message') msgs.unshift({ id: `m${msgs.length + 1}`, workspace_id: a.p_ws, client_id: a.p_client_id, client_name: a.p_client_name, phone_key: a.p_phone, category: a.p_category, body: a.p_body, dedupe_key: a.p_dedupe_key, status: 'pendente', created_at: new Date().toISOString() });
      if (fn === 'vi_approve_message') m.status = 'aprovada';
      if (fn === 'vi_confirm_manual_send') Object.assign(m, { status: 'enviada', sent_at: new Date().toISOString() });
      if (fn === 'vi_set_outcome') m.outcome = a.p_outcome;
      return { error: null };
    },
    storage: { from: bucket => ({
      upload: async (path, blob, opts) => { if (seed.noBucket) return { error: { message: 'Bucket not found' } }; files.set(`${bucket}/${path}`, blob); log.uploads.push({ path, opts, size: blob.size }); return { error: null }; },
      download: async path => { const f = files.get(`${bucket}/${path}`); return f ? { data: f, error: null } : { data: null, error: { message: 'not found' } }; },
      remove: async paths => { paths.forEach(p => files.delete(`${bucket}/${p}`)); log.removed.push(...paths); return { error: null }; }
    }) }
  };
  return { client, db, files, log, user };
}
