// Fonte única de modelo, tarifas e conversão em créditos. Cálculo em inteiros (BigInt): sem erro de ponto flutuante.
// Tarifas em micro-US$ por 1 milhão de tokens. Fonte oficial: developers.openai.com/api/docs/pricing.
export const AI_MODEL = 'gpt-6-luna';
export const MAX_OUTPUT_TOKENS = 800;
// Cache write usa a tarifa mais cara publicada (12h) como proteção conservadora.
export const PRICES = { 'gpt-6-luna': { input: 100000n, cached: 10000n, cacheWrite: 250000n, output: 500000n } };
// 1.000 créditos = R$ 1,00 comercial = até R$ 0,30 de custo do provedor (10.000 => R$ 3; 25.000 => R$ 7,50; 20.000 => R$ 6).
export const MICRO_BRL_PER_CREDIT = 300n;

const SCALE = 1000000n;   // cotação com 6 casas
export function parseRate(s) {
  const m = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(String(s ?? '').trim().replace(',', '.'));
  if (!m) return null;
  const v = BigInt(m[1]) * SCALE + BigInt((m[2] || '').padEnd(6, '0'));
  return v > 0n ? v : null;
}
const ceilDiv = (a, b) => (a + b - 1n) / b;
const decimal = (v, places) => { const s = v.toString().padStart(places + 1, '0'); return `${s.slice(0, -places)}.${s.slice(-places)}`; };
const count = v => { const n = Number(v ?? 0); if (!Number.isSafeInteger(n) || n < 0) throw new Error('Contagem de tokens inválida.'); return BigInt(n); };

// usage: { input (total, inclui cache), cached, cacheWrite, output }
export function computeCost(model, usage, usdBrl) {
  const p = PRICES[model], rate = parseRate(usdBrl);
  if (!p || !rate) throw new Error('Modelo sem tarifa ou cotação inválida.');
  const input = count(usage.input), output = count(usage.output);
  const cached = count(usage.cached) > input ? input : count(usage.cached);
  // Se o endpoint não informar cache writes, cobramos conservadoramente o restante
  // como escrita de cache de 12h (mais cara que input normal).
  const rawWrite = usage.cacheWrite == null ? input - cached : count(usage.cacheWrite);
  const write = rawWrite > input - cached ? input - cached : rawWrite;
  const usd = (input - cached - write) * p.input + cached * p.cached + write * p.cacheWrite + output * p.output;   // US$ * 1e12
  const brl = usd * rate;                                                                                        // R$ * 1e18
  return {
    credits: Number(ceilDiv(brl, MICRO_BRL_PER_CREDIT * 10n ** 12n)),   // sempre para cima
    costUsd: decimal(usd, 12), costBrl: decimal(ceilDiv(brl, 10n ** 8n), 10), usdBrl: decimal(rate, 6)
  };
}
// Teto da chamada: 1 token nunca é menor que 1 byte; entrada pela tarifa mais cara e saída máxima.
export function maxCost(model, texts, usdBrl) {
  const input = texts.reduce((n, t) => n + new TextEncoder().encode(t).length, 512);
  return computeCost(model, { input, cacheWrite: input, output: MAX_OUTPUT_TOKENS }, usdBrl);
}
