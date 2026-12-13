import { describe, it, expect } from 'vitest';
import { computeCost, maxCost, parseRate, PRICES, MICRO_BRL_PER_CREDIT } from '../supabase/functions/_shared/pricing.js';
import { aiConfig } from '../supabase/functions/_shared/ai.js';

const M = 'gpt-6-luna', cost = (u, rate = '6') => computeCost(M, u, rate);
describe('custo e créditos', () => {
  it('cobra entrada, saída, cache e escrita de cache separadamente', () => {
    expect(cost({ input: 1000000, cacheWrite: 0 }).costUsd).toBe('0.100000000000');
    expect(cost({ input: 1000000 }).costUsd).toBe('0.250000000000'); // ausência de dado: tarifa máxima de cache write
    expect(cost({ output: 1000000 }).costUsd).toBe('0.500000000000');
    expect(cost({ input: 1000000, cached: 1000000 }).costUsd).toBe('0.010000000000');
    expect(cost({ input: 1000000, cacheWrite: 1000000 }).costUsd).toBe('0.250000000000');
    expect(cost({ input: 10, cached: 50 }).costUsd).toBe('0.000000100000');   // cache nunca excede a entrada
  });
  it('converte com a cotação informada', () => {
    expect(cost({ input: 1000000, cacheWrite: 0, output: 1000000 }, '5.7407')).toMatchObject({ costBrl: '3.4444200000', usdBrl: '5.740700', credits: 11482 });
  });
  it('arredonda sempre para cima, sem erro de ponto flutuante', () => {
    expect(cost({ input: 1, cacheWrite: 0 }).credits).toBe(1);
    expect(cost({ input: 500, cacheWrite: 0 }).credits).toBe(1);        // exatamente R$ 0,0003
    expect(cost({ input: 501, cacheWrite: 0 }).credits).toBe(2);
    expect(cost({}).credits).toBe(0);
  });
  it('limites comerciais: os créditos de cada plano nunca compram mais custo que o teto', () => {
    expect([10000, 25000, 20000].map(c => Number(BigInt(c) * MICRO_BRL_PER_CREDIT) / 1e6)).toEqual([3, 7.5, 6]);
  });
  it('o teto reservado cobre o consumo real possível', () => {
    const text = 'ação '.repeat(200);
    expect(maxCost(M, [text], '6').credits).toBeGreaterThan(cost({ input: new TextEncoder().encode(text).length, output: 800 }).credits - 1);
  });
  it('recusa entradas inválidas e fica desativada sem cotação', () => {
    for (const bad of ['', '0', '-5', 'abc', undefined]) expect(parseRate(bad)).toBeNull();
    for (const u of [{ input: -1 }, { input: 1.5 }]) { let failed = false; try { cost(u); } catch { failed = true; } expect(failed).toBe(true); }
    const now = Date.parse('2026-12-13T12:00:00Z');
    const env = o => k => o[k] || '';
    const valid = { OPENAI_API_KEY: 'k', AI_USD_BRL: '6', AI_USD_BRL_UPDATED_AT: '2026-12-13T11:00:00Z' };
    expect(aiConfig(env({ OPENAI_API_KEY: 'k' }), now)).toBeNull();
    expect(aiConfig(env({ AI_PROVIDER: 'gemini', AI_API_KEY: 'g', AI_USD_BRL: '6' }), now)).toBeNull();
    expect(aiConfig(env({ ...valid, AI_USD_BRL_UPDATED_AT: '2026-12-01T00:00:00Z' }), now)).toBeNull();
    expect(Object.keys(PRICES)).toContain(aiConfig(env(valid), now).model);
  });
});
