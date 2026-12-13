// Utilitários puros (sem acesso a DOM nem a rede) — fáceis de testar.

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = n => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

/* ---------- datas (sempre no fuso local, formato ISO yyyy-mm-dd) ---------- */
const pad = n => String(n).padStart(2, '0');
export const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayISO = () => isoOf(new Date());
export const parseISO = iso => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, m - 1, d); };
export const validISO = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && isoOf(parseISO(s)) === s;
export const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return isoOf(d); };
export const diffDays = (fromISO, toISO) => Math.round((parseISO(toISO) - parseISO(fromISO)) / 864e5);
export const fmtDate = iso => validISO(iso) ? iso.split('-').reverse().join('/') : '—';
export const brToISO = s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
export const monthOf = iso => String(iso || '').slice(0, 7);
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const monthName = ym => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} de ${y}`; };
export const monthShort = ym => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1].slice(0, 3)}/${String(y).slice(2)}`; };
export const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
export const monthRange = ym => { const [y, m] = ym.split('-').map(Number); return [`${ym}-01`, isoOf(new Date(y, m, 0))]; };
export const inRange = (iso, from, to) => !!iso && (!from || iso >= from) && (!to || iso <= to);

/* ---------- telefone, e-mail, documentos ---------- */
export const digits = s => String(s ?? '').replace(/\D/g, '');
// Chave de comparação: remove máscara e o DDI 55 quando o número é brasileiro.
export const phoneKey = s => { let d = digits(s); if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2); return d; };
export const validPhone = s => { const d = phoneKey(s); return d.length === 10 || d.length === 11; };
// Número para wa.me (exige DDI). Números brasileiros sem DDI recebem 55.
export const waNumber = s => { const d = digits(s); return d.length === 10 || d.length === 11 ? `55${d}` : d; };
export const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim());
export const normText = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');

export function validCPF(v) {
  const d = digits(v); if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  let s = 0; for (let i = 0; i < 9; i++) s += d[i] * (10 - i);
  if ((s * 10) % 11 % 10 !== +d[9]) return false;
  s = 0; for (let i = 0; i < 10; i++) s += d[i] * (11 - i);
  return (s * 10) % 11 % 10 === +d[10];
}
export function validCNPJ(v) {
  const d = digits(v); if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = len => { let s = 0, p = len - 7; for (let i = 0; i < len; i++) { s += d[i] * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return calc(12) === +d[12] && calc(13) === +d[13];
}
export const validDoc = v => { const d = digits(v); return d.length === 11 ? validCPF(d) : d.length === 14 ? validCNPJ(d) : false; };

/* ---------- ids e duplicidade ---------- */
export const nextId = list => Math.max(0, ...list.map(x => Number(x.id) || 0)) + 1;

// Procura outro cliente com o mesmo telefone, e-mail ou documento.
export function findDuplicateClient(clients, values, ignoreId = null) {
  const phone = phoneKey(values.phone), email = String(values.email || '').trim().toLowerCase(), doc = digits(values.document);
  for (const c of clients) {
    if (ignoreId != null && c.id === ignoreId) continue;
    if (phone.length >= 10 && phoneKey(c.phone) === phone) return { client: c, field: 'telefone' };
    if (email && String(c.email || '').trim().toLowerCase() === email) return { client: c, field: 'e-mail' };
    if (doc.length >= 11 && digits(c.document) === doc) return { client: c, field: 'CPF/CNPJ' };
  }
  return null;
}

/* ---------- CSV (pt-BR: separador ";" e vírgula decimal) ---------- */
export function toCSV(rows) {
  const cell = v => {
    if (typeof v === 'number') return Number.isFinite(v) ? v.toFixed(2).replace('.', ',') : '';
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita injeção de fórmulas ao abrir no Excel/Sheets
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n');
}
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const slug = s => normText(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'documento';
export const initials = name => { const p = String(name || '').trim().split(/\s+/).filter(Boolean); return ((p[0]?.[0] || '') + (p.length > 1 ? p[p.length - 1][0] : (p[0]?.[1] || ''))).toUpperCase() || 'VP'; };
