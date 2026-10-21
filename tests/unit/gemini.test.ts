import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../src/config/app-config.js';
import { BudgetGuard } from '../../src/interpret/budget.js';
import { GeminiInterpreter, toGeminiSchema, type GeminiClientLike } from '../../src/interpret/gemini.js';
import { InterpretationError } from '../../src/interpret/errors.js';
import { costUsd, ratesFor } from '../../src/interpret/pricing.js';
import { EXTRACTION_JSON_SCHEMA, VERIFICATION_JSON_SCHEMA } from '../../src/interpret/schema.js';
import { Store } from '../../src/store/db.js';
import { LlmUsageStore } from '../../src/store/llm-usage.js';
import { buildGeminiLookup } from '../../src/verify/gemini-lookup.js';

const cfg = loadAppConfig({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-2.5-flash-lite', QB_USD_MXN: '20', QB_LLM_BUDGET_MXN: '100' }).llm;
const extraction = { is_bet: true, bet_type: 'single', legs: [], combined_odds_raw: null, stake_raw: null, units: null, overall_confidence: 0.9, ambiguity_reasons: [] };
const usageMetadata = { promptTokenCount: 3000, candidatesTokenCount: 500, cachedContentTokenCount: 0, thoughtsTokenCount: 0 };

type Reply = Partial<GenerateContentResponse> | Error | ((n: number) => Partial<GenerateContentResponse> | Error);
function fakeClient(reply: Reply) {
  const calls: GenerateContentParameters[] = [];
  const client: GeminiClientLike = {
    models: {
      generateContent: async (p) => {
        calls.push(p);
        const r = typeof reply === 'function' ? reply(calls.length) : reply;
        if (r instanceof Error) throw r;
        return { usageMetadata, ...r } as GenerateContentResponse;
      },
    },
  };
  return { client, calls };
}
const ok = (text: string) => ({ text, candidates: [{ finishReason: 'STOP' }] }) as unknown as Partial<GenerateContentResponse>;
const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const instant = async () => {};

function guardWith(budgetMxn = 100) {
  const store = Store.memory();
  const usage = new LlmUsageStore(store);
  const alerts: string[] = [];
  const guard = new BudgetGuard(usage, { provider: 'gemini', budgetMxn, usdMxn: 20 }, (m) => alerts.push(m));
  return { store, usage, guard, alerts };
}

describe('toGeminiSchema', () => {
  const hasTypeArray = (n: unknown): boolean => (Array.isArray(n) ? n.some(hasTypeArray) : n && typeof n === 'object' ? Object.entries(n).some(([k, v]) => (k === 'type' && Array.isArray(v)) || hasTypeArray(v)) : false);

  it('rewrites nullable type arrays as anyOf and leaves no `type: [..]` anywhere', () => {
    expect(hasTypeArray(EXTRACTION_JSON_SCHEMA)).toBe(true);
    expect(hasTypeArray(toGeminiSchema(EXTRACTION_JSON_SCHEMA))).toBe(false);
    expect(hasTypeArray(toGeminiSchema(VERIFICATION_JSON_SCHEMA))).toBe(false);
  });

  it('keeps the description and the null member', () => {
    expect(toGeminiSchema({ type: ['string', 'null'], description: 'home team' })).toEqual({ description: 'home team', anyOf: [{ type: 'string' }, { type: 'null' }] });
    expect(toGeminiSchema({ type: 'object', required: ['a'], properties: { a: { type: ['number', 'null'] } } })).toEqual({ type: 'object', required: ['a'], properties: { a: { anyOf: [{ type: 'number' }, { type: 'null' }] } } });
  });
});

describe('GeminiInterpreter', () => {
  it('sends inline images + text with a JSON schema, a system instruction and temperature 0', async () => {
    const f = fakeClient(ok(JSON.stringify(extraction)));
    const r = await new GeminiInterpreter(cfg, f.client, { sleep: instant }).extract({ text: 'Over 2.5', images: [{ data: Buffer.from('img'), mediaType: 'image/jpeg' }] });
    expect(r.extraction.is_bet).toBe(true);
    const p = f.calls[0]!;
    expect(p.model).toBe('gemini-2.5-flash-lite');
    expect(p.config).toMatchObject({ responseMimeType: 'application/json', temperature: 0 });
    expect(typeof p.config!.systemInstruction).toBe('string');
    expect(p.config!.responseJsonSchema).toEqual(toGeminiSchema(EXTRACTION_JSON_SCHEMA));
    const parts = (p.contents as Array<{ parts: Array<Record<string, unknown>> }>)[0]!.parts;
    expect(parts[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: Buffer.from('img').toString('base64') } });
    expect(parts[1]).toHaveProperty('text');
  });

  it('verification receives the extraction JSON and the original message', async () => {
    const f = fakeClient(ok(JSON.stringify({ matches: false, confidence: 0.3, discrepancies: ['momio'] })));
    const r = await new GeminiInterpreter(cfg, f.client, { sleep: instant }).verify({ text: 'Monterrey +100', images: [] }, extraction as never);
    expect(r.verification.matches).toBe(false);
    const text = JSON.stringify(f.calls[0]!.contents);
    expect(text).toContain('Monterrey +100');
    expect(text).toContain('overall_confidence');
  });

  it('blocked prompts, safety stops and malformed outputs become typed errors (never a guessed bet)', async () => {
    const run = (reply: Reply) => new GeminiInterpreter(cfg, fakeClient(reply).client, { sleep: instant }).extract({ images: [], text: 'x' });
    await expect(run({ promptFeedback: { blockReason: 'SAFETY' } } as never)).rejects.toMatchObject({ kind: 'refusal' });
    await expect(run({ text: '', candidates: [{ finishReason: 'SAFETY' }] } as never)).rejects.toMatchObject({ kind: 'refusal' });
    await expect(run(ok('not json'))).rejects.toMatchObject({ kind: 'invalid_output' });
    await expect(run(ok('{"is_bet":"maybe"}'))).rejects.toBeInstanceOf(InterpretationError);
  });

  it('retries 429/5xx with back-off, but not client errors', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    const flaky = fakeClient((n) => (n < 3 ? http(429) : ok(JSON.stringify(extraction))));
    await new GeminiInterpreter(cfg, flaky.client, { sleep }).extract({ images: [], text: 'x' });
    expect(flaky.calls).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);

    const bad = fakeClient(http(400));
    await expect(new GeminiInterpreter(cfg, bad.client, { sleep: instant }).extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'api', message: expect.stringContaining('400') });
    expect(bad.calls).toHaveLength(1);

    const down = fakeClient(http(503));
    await expect(new GeminiInterpreter(cfg, down.client, { sleep: instant }).extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'api' });
    expect(down.calls).toHaveLength(3);
  });

  it('meters every call in the ledger and stops at the monthly cap without calling the API', async () => {
    const g = guardWith(0.05);
    const f = fakeClient(ok(JSON.stringify(extraction)));
    const i = new GeminiInterpreter(cfg, f.client, { guard: g.guard, sleep: instant });
    await i.extract({ images: [], text: 'x' });
    const s = g.usage.summary();
    expect(s.calls).toBe(1);
    expect(s.inputTokens).toBe(3000);
    // 3000 in × $0.10/M + 500 out × $0.40/M = $0.0005 → 0.01 MXN at 20
    expect(s.costMxn).toBeCloseTo(0.01, 6);
    // 5 more calls push the month past 0.05 MXN; the next one is refused before reaching the API
    for (let n = 0; n < 4; n++) await i.extract({ images: [], text: 'x' });
    const before = f.calls.length;
    await expect(i.extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'budget' });
    expect(f.calls).toHaveLength(before);
  });
});

describe('pricing', () => {
  it('prices Flash-Lite 2.5 at $0.10 / $0.40 per million tokens, cached and thinking tokens included', () => {
    expect(costUsd('gemini-2.5-flash-lite', { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedTokens: 0, thoughtTokens: 0 })).toBeCloseTo(0.5, 9);
    expect(costUsd('gemini-2.5-flash-lite', { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 1_000_000, thoughtTokens: 0 })).toBeCloseTo(0.01, 9);
    expect(costUsd('models/gemini-2.5-flash-lite', { inputTokens: 0, outputTokens: 0, cachedTokens: 0, thoughtTokens: 1_000_000 })).toBeCloseTo(0.4, 9);
  });

  it('an unknown model is priced like the most expensive known one (over-estimates, never under)', () => {
    expect(ratesFor('gemini-9').known).toBe(false);
    expect(costUsd('gemini-9', { inputTokens: 0, outputTokens: 1_000_000, cachedTokens: 0, thoughtTokens: 0 })).toBeCloseTo(9, 9);
  });
});

describe('BudgetGuard', () => {
  const big = { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0, thoughtTokens: 0 };

  it('alerts once at 80% and once at 100%, never per message', () => {
    const g = guardWith(100);
    // $0.10 per million input tokens × 20 MXN = 2 MXN per 1M tokens → 40 calls reach 80, 50 reach 100
    for (let n = 0; n < 39; n++) g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(0);
    g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(1);
    expect(g.alerts[0]).toContain('80%');
    for (let n = 0; n < 9; n++) g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(1);
    g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(2);
    expect(g.alerts[1]).toContain('agotado');
    g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(2);
    expect(() => g.guard.assertAvailable()).toThrowError(/budget/);
  });

  it('budget 0 means unlimited: no alerts, never refuses', () => {
    const g = guardWith(0);
    for (let n = 0; n < 100; n++) g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    expect(g.alerts).toHaveLength(0);
    expect(() => g.guard.assertAvailable()).not.toThrow();
  });

  it('summary groups the month by kind', () => {
    const g = guardWith(0);
    g.guard.record('gemini-2.5-flash-lite', 'extract', big);
    g.guard.record('gemini-2.5-flash-lite', 'verify', big);
    g.guard.record('gemini-2.5-flash-lite', 'verify', big, 3);
    const s = g.usage.summary();
    expect(s.calls).toBe(3);
    expect(s.searches).toBe(3);
    expect(s.byKind.map((k) => [k.kind, k.calls]).sort()).toEqual([['extract', 1], ['verify', 2]]);
  });
});

describe('buildGeminiLookup', () => {
  it('asks with Google Search grounding, parses the verdicts and meters the searches', async () => {
    const g = guardWith(0);
    const f = fakeClient({ text: 'Resultado:\n[{"id":"a","result":"won","score":"2-1","detail":"ok"},{"id":"b","result":"unknown"}]', candidates: [{ groundingMetadata: { webSearchQueries: ['q1', 'q2'] } }] } as never);
    const rows = await buildGeminiLookup(cfg, f.client, g.guard)([{ id: 'a', sport: 'soccer', event: 'A vs B', selection: 'Gana A', parlay: false, startsAt: null }, { id: 'b', sport: 'soccer', event: 'C vs D', selection: 'Gana C', parlay: false, startsAt: null }]);
    expect(rows).toEqual([{ id: 'a', result: 'won', detail: '2-1 · ok' }, { id: 'b', result: 'unknown', detail: undefined }]);
    expect(f.calls[0]!.config!.tools).toEqual([{ googleSearch: {} }]);
    expect(f.calls[0]!.config!.responseMimeType).toBeUndefined();
    const s = g.usage.summary();
    expect(s.searches).toBe(2);
    expect(s.byKind[0]!.kind).toBe('results');
  });
});

describe('provider selection', () => {
  it('defaults to anthropic, switches to gemini when its key is set, and QB_LLM_PROVIDER wins', () => {
    expect(loadAppConfig({}).llm.provider).toBe('anthropic');
    expect(loadAppConfig({ GEMINI_API_KEY: 'k' }).llm.provider).toBe('gemini');
    expect(loadAppConfig({ GEMINI_API_KEY: 'k', QB_LLM_PROVIDER: 'anthropic' }).llm.provider).toBe('anthropic');
    expect(loadAppConfig({ QB_LLM_PROVIDER: 'gemini' }).llm.provider).toBe('gemini');
    expect(loadAppConfig({ GEMINI_API_KEY: 'k' }).llm).toMatchObject({ geminiModel: 'gemini-3.5-flash-lite', budgetMxn: 150, usdMxn: 19 });
  });
});

describe('capa gratuita: 500 llamadas/día POR modelo', () => {
  it('si el modelo agota su cuota diaria, pasa al siguiente modelo gratis sin perder el pick', async () => {
    const free = loadAppConfig({ GEMINI_API_KEY: 'k', QB_LLM_PROVIDER: 'gemini-gratis', GEMINI_MODEL: 'gemini-3.5-flash-lite' }).llm;
    expect(free.geminiFallbacks).toEqual(['gemini-3.1-flash-lite']);
    const perDay = Object.assign(new Error('{"error":{"code":429,"message":"quota GenerateRequestsPerDayPerProjectPerModel-FreeTier","retryDelay":"30756s"}}'), { status: 429 });
    const { client, calls } = fakeClient((n) => (n === 1 ? perDay : ok(JSON.stringify(extraction))));
    const g = new GeminiInterpreter(free, client, { sleep: instant });
    await g.extract({ text: 'x', images: [] });
    await g.extract({ text: 'y', images: [] });
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
  });
});
