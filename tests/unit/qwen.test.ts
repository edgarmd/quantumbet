import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../src/config/app-config.js';
import { BudgetGuard } from '../../src/interpret/budget.js';
import { buildLlm, llmConfigured } from '../../src/interpret/factory.js';
import { QwenInterpreter, stripFences, type FetchLike } from '../../src/interpret/qwen.js';
import { EXTRACTION_JSON_SCHEMA } from '../../src/interpret/schema.js';
import { Store } from '../../src/store/db.js';
import { LlmUsageStore } from '../../src/store/llm-usage.js';
import { buildQwenLookup } from '../../src/verify/qwen-lookup.js';

const env = { QWEN_API_KEY: 'sk-q', QB_USD_MXN: '20', QB_LLM_BUDGET_MXN: '100' };
const cfg = loadAppConfig(env).llm;
const extraction = { is_bet: true, bet_type: 'single', legs: [], combined_odds_raw: null, stake_raw: null, units: null, overall_confidence: 0.9, ambiguity_reasons: [] };
const completion = (content: string, extra: Record<string, unknown> = {}) => ({ choices: [{ message: { content }, finish_reason: 'stop', ...extra }], usage: { prompt_tokens: 3000, completion_tokens: 500 } });

type Step = { status?: number; body?: unknown; throws?: Error };
function fakeFetch(steps: Step | Step[] | ((n: number) => Step)) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const s = typeof steps === 'function' ? steps(calls.length) : Array.isArray(steps) ? steps[Math.min(calls.length, steps.length) - 1]! : steps;
    if (s.throws) throw s.throws;
    const status = s.status ?? 200;
    return { ok: status >= 200 && status < 300, status, text: async () => (typeof s.body === 'string' ? s.body : JSON.stringify(s.body ?? {})) };
  };
  return { fetch, calls };
}
const instant = async () => {};
const goodStep: Step = { body: completion(JSON.stringify(extraction)) };

function guardWith(budgetMxn = 100) {
  const usage = new LlmUsageStore(Store.memory());
  const alerts: string[] = [];
  return { usage, alerts, guard: new BudgetGuard(usage, { provider: 'qwen', budgetMxn, usdMxn: 20 }, (m) => alerts.push(m)) };
}

describe('QwenInterpreter', () => {
  it('posts to the OpenAI-compatible endpoint with inline images, JSON mode, schema in the prompt and thinking off', async () => {
    const f = fakeFetch(goodStep);
    const r = await new QwenInterpreter(cfg, { fetch: f.fetch, sleep: instant }).extract({ text: 'Over 2.5', images: [{ data: Buffer.from('img'), mediaType: 'image/jpeg' }] });
    expect(r.extraction.is_bet).toBe(true);
    const c = f.calls[0]!;
    expect(c.url).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(c.headers.authorization).toBe('Bearer sk-q');
    expect(c.body).toMatchObject({ model: 'qwen3.8-flash', temperature: 0, enable_thinking: false, response_format: { type: 'json_object' } });
    const [sys, user] = c.body.messages;
    expect(sys.role).toBe('system');
    expect(sys.content).toContain('JSON Schema');
    expect(sys.content).toContain('"is_bet"');
    expect(user.content[0]).toEqual({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${Buffer.from('img').toString('base64')}` } });
    expect(user.content[1].type).toBe('text');
  });

  it('strict json_schema mode sends the schema as response_format instead of in the prompt', async () => {
    const strict = loadAppConfig({ ...env, QWEN_JSON_MODE: 'json_schema' }).llm;
    const f = fakeFetch(goodStep);
    await new QwenInterpreter(strict, { fetch: f.fetch, sleep: instant }).extract({ images: [], text: 'x' });
    const body = f.calls[0]!.body;
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'extract', strict: true, schema: EXTRACTION_JSON_SCHEMA } });
    expect(body.messages[0].content).not.toContain('JSON Schema');
  });

  it('verification gets the extraction JSON and the original message', async () => {
    const f = fakeFetch({ body: completion(JSON.stringify({ matches: false, confidence: 0.3, discrepancies: ['momio'] })) });
    const r = await new QwenInterpreter(cfg, { fetch: f.fetch, sleep: instant }).verify({ text: 'Monterrey +100', images: [] }, extraction as never);
    expect(r.verification.matches).toBe(false);
    const text = JSON.stringify(f.calls[0]!.body.messages);
    expect(text).toContain('Monterrey +100');
    expect(text).toContain('overall_confidence');
  });

  it('tolerates ```json fences around the answer', async () => {
    expect(stripFences('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripFences('{"a":1}')).toBe('{"a":1}');
    const f = fakeFetch({ body: completion('```json\n' + JSON.stringify(extraction) + '\n```') });
    const r = await new QwenInterpreter(cfg, { fetch: f.fetch, sleep: instant }).extract({ images: [], text: 'x' });
    expect(r.extraction.bet_type).toBe('single');
  });

  it('content filter and malformed outputs become typed errors (never a guessed bet)', async () => {
    const run = (step: Step) => new QwenInterpreter(cfg, { fetch: fakeFetch(step).fetch, sleep: instant }).extract({ images: [], text: 'x' });
    await expect(run({ body: completion('', { finish_reason: 'content_filter' }) })).rejects.toMatchObject({ kind: 'refusal' });
    await expect(run({ body: completion('not json') })).rejects.toMatchObject({ kind: 'invalid_output' });
    await expect(run({ body: completion('{"is_bet":"maybe"}') })).rejects.toMatchObject({ kind: 'invalid_output' });
    await expect(run({ body: 'oops <html>' })).rejects.toMatchObject({ kind: 'invalid_output' });
  });

  it('retries 429/5xx and network errors with back-off, but not client errors', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    const flaky = fakeFetch((n) => (n === 1 ? { status: 429, body: 'slow down' } : n === 2 ? { throws: new Error('ECONNRESET') } : goodStep));
    await new QwenInterpreter(cfg, { fetch: flaky.fetch, sleep }).extract({ images: [], text: 'x' });
    expect(flaky.calls).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);

    const bad = fakeFetch({ status: 401, body: '{"error":{"message":"Incorrect API key"}}' });
    await expect(new QwenInterpreter(cfg, { fetch: bad.fetch, sleep: instant }).extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'api', message: expect.stringContaining('401') });
    expect(bad.calls).toHaveLength(1);

    const down = fakeFetch({ status: 503, body: 'down' });
    await expect(new QwenInterpreter(cfg, { fetch: down.fetch, sleep: instant }).extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'api' });
    expect(down.calls).toHaveLength(3);
  });

  it('meters each call in pesos and stops at the monthly cap without calling the API', async () => {
    const g = guardWith(0.05);
    const f = fakeFetch(goodStep);
    const i = new QwenInterpreter(cfg, { fetch: f.fetch, sleep: instant, guard: g.guard });
    await i.extract({ images: [], text: 'x' });
    const s = g.usage.summary();
    expect(s.calls).toBe(1);
    // 3000 in × $0.15/M + 500 out × $0.47/M = $0.000685 → 0.0137 MXN at 20
    expect(s.costMxn).toBeCloseTo(0.0137, 6);
    for (let n = 0; n < 3; n++) await i.extract({ images: [], text: 'x' });
    const before = f.calls.length;
    await expect(i.extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'budget' });
    expect(f.calls).toHaveLength(before);
  });
});

describe('buildQwenLookup', () => {
  it('asks with enable_search, parses the verdicts and meters the call as "results"', async () => {
    const g = guardWith(0);
    const f = fakeFetch({ body: completion('[{"id":"a","result":"lost","score":"0-1","detail":"x"}]') });
    const rows = await buildQwenLookup(cfg, g.guard, { fetch: f.fetch, sleep: instant })([{ id: 'a', sport: 'soccer', event: 'A vs B', selection: 'Gana A', parlay: false, startsAt: null }]);
    expect(rows).toEqual([{ id: 'a', result: 'lost', detail: '0-1 · x' }]);
    expect(f.calls[0]!.body.enable_search).toBe(true);
    expect(f.calls[0]!.body.response_format).toBeUndefined();
    expect(g.usage.summary().byKind[0]!.kind).toBe('results');
  });
});

describe('Qwen configuration and wiring', () => {
  it('provider selection: explicit wins; Gemini key beats Qwen key; Qwen key beats the Anthropic default', () => {
    expect(loadAppConfig({ QWEN_API_KEY: 'k' }).llm.provider).toBe('qwen');
    expect(loadAppConfig({ QWEN_API_KEY: 'k', GEMINI_API_KEY: 'g' }).llm.provider).toBe('gemini');
    expect(loadAppConfig({ QWEN_API_KEY: 'k', GEMINI_API_KEY: 'g', QB_LLM_PROVIDER: 'qwen' }).llm.provider).toBe('qwen');
    expect(loadAppConfig({}).llm.provider).toBe('anthropic');
  });

  it('defaults to Alibaba international + qwen3.8-flash with thinking off; the endpoint and extra body are overridable', () => {
    expect(cfg).toMatchObject({ qwenBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', qwenModel: 'qwen3.8-flash', qwenExtraBody: { enable_thinking: false }, qwenJsonMode: 'json_object', qwenSearch: false });
    const or = loadAppConfig({ ...env, QWEN_BASE_URL: 'https://openrouter.ai/api/v1/', QWEN_MODEL: 'qwen/qwen3.8-flash', QWEN_EXTRA_BODY: '{}' }).llm;
    expect(or).toMatchObject({ qwenBaseUrl: 'https://openrouter.ai/api/v1', qwenModel: 'qwen/qwen3.8-flash', qwenExtraBody: {} });
    expect(loadAppConfig({ ...env, QWEN_EXTRA_BODY: 'not json' }).llm.qwenExtraBody).toEqual({ enable_thinking: false });
  });

  it('buildLlm: needs the key; the lookup exists only with QWEN_SEARCH=1', () => {
    const usage = new LlmUsageStore(Store.memory());
    expect(() => buildLlm(loadAppConfig({ QB_LLM_PROVIDER: 'qwen' }).llm, usage, () => {})).toThrowError(/QWEN_API_KEY/);
    expect(llmConfigured(loadAppConfig({ QB_LLM_PROVIDER: 'qwen' }).llm)).toBe(false);
    const w = buildLlm(cfg, usage, () => {});
    expect(w.label).toBe('qwen3.8-flash');
    expect(w.lookup).toBeUndefined();
    expect(buildLlm(loadAppConfig({ ...env, QWEN_SEARCH: '1' }).llm, usage, () => {}).lookup).toBeTypeOf('function');
  });
});
