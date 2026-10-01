import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../src/config/app-config.js';
import { ClaudeInterpreter, InterpretationError } from '../../src/interpret/interpreter.js';
import { EXTRACTION_JSON_SCHEMA, VERIFICATION_JSON_SCHEMA } from '../../src/interpret/schema.js';

function fakeClient(reply: { text?: string; stop_reason?: string; stop_details?: unknown }) {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    beta: {
      messages: {
        create: async (p: Record<string, unknown>) => {
          calls.push(p);
          return { stop_reason: reply.stop_reason ?? 'end_turn', stop_details: reply.stop_details ?? null, content: reply.text !== undefined ? [{ type: 'text', text: reply.text }] : [] };
        },
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const extraction = { is_bet: true, bet_type: 'single', legs: [], combined_odds_raw: null, stake_raw: null, units: null, overall_confidence: 0.9, ambiguity_reasons: [] };

describe('ClaudeInterpreter', () => {
  const cfg = loadAppConfig({ ANTHROPIC_API_KEY: 'x', ANTHROPIC_MODEL: 'claude-opus-5', QB_LLM_EFFORT: 'medium' }).llm;

  it('sends images + text with structured outputs, a cached system prompt and server-side fallbacks', async () => {
    const f = fakeClient({ text: JSON.stringify(extraction) });
    const i = new ClaudeInterpreter(cfg, f.client);
    const r = await i.extract({ text: 'Over 2.5', images: [{ data: Buffer.from('img'), mediaType: 'image/jpeg' }] });
    expect(r.extraction.is_bet).toBe(true);
    const p = f.calls[0]!;
    expect(p.model).toBe('claude-opus-5');
    expect(p.output_config).toEqual({ effort: 'medium', format: { type: 'json_schema', schema: EXTRACTION_JSON_SCHEMA } });
    expect(p.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(p.fallbacks).toBe('default');
    expect((p.system as Array<{ cache_control: unknown }>)[0]!.cache_control).toEqual({ type: 'ephemeral' });
    const content = (p.messages as Array<{ content: Array<{ type: string; source?: { data: string } }> }>)[0]!.content;
    expect(content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from('img').toString('base64') } });
    expect(content[1]!.type).toBe('text');
  });

  it('refusals and invalid outputs become typed errors (never a guessed bet)', async () => {
    await expect(new ClaudeInterpreter(cfg, fakeClient({ stop_reason: 'refusal', stop_details: { category: 'cyber' } }).client).extract({ images: [], text: 'x' })).rejects.toMatchObject({ kind: 'refusal' });
    await expect(new ClaudeInterpreter(cfg, fakeClient({ text: '{"is_bet": "maybe"}' }).client).extract({ images: [], text: 'x' })).rejects.toBeInstanceOf(InterpretationError);
  });

  it('verification gets the extraction JSON and the original message', async () => {
    const f = fakeClient({ text: JSON.stringify({ matches: false, confidence: 0.3, discrepancies: ['momio'] }) });
    const r = await new ClaudeInterpreter(cfg, f.client).verify({ text: 'Monterrey +100', images: [] }, extraction as never);
    expect(r.verification.matches).toBe(false);
    const text = JSON.stringify(f.calls[0]!.messages);
    expect(text).toContain('Monterrey +100');
    expect(text).toContain('overall_confidence');
  });

  it('fallbacks can be disabled (Bedrock/Vertex style deployments)', async () => {
    const f = fakeClient({ text: JSON.stringify(extraction) });
    await new ClaudeInterpreter({ ...cfg, fallbacks: false }, f.client).extract({ images: [], text: 'x' });
    expect(f.calls[0]!.betas).toBeUndefined();
    expect(f.calls[0]!.fallbacks).toBeUndefined();
  });
});

describe('structured-output JSON schemas', () => {
  // The API rejects `type: [..., 'null']` combined with `enum` (400 "Enum value 'soccer' does not match
  // declared type"); nullable enums must be anyOf [{type, enum}, {type: 'null'}].
  const walk = (node: unknown, path: string, out: string[]): string[] => {
    if (Array.isArray(node)) node.forEach((x, i) => walk(x, `${path}[${i}]`, out));
    else if (node && typeof node === 'object') {
      const o = node as Record<string, unknown>;
      if (Array.isArray(o.type) && 'enum' in o) out.push(path);
      if ('enum' in o && Array.isArray(o.enum) && o.enum.includes(null) && o.type !== 'null') out.push(`${path} (null inside enum)`);
      for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`, out);
    }
    return out;
  };

  it('never combines a type array with enum', () => {
    expect(walk(EXTRACTION_JSON_SCHEMA, '$', [])).toEqual([]);
    expect(walk(VERIFICATION_JSON_SCHEMA, '$', [])).toEqual([]);
  });

  it('stays under the API limit of 16 union-typed parameters per schema', () => {
    const unions = (node: unknown): number => {
      if (Array.isArray(node)) return node.reduce((a: number, x) => a + unions(x), 0);
      if (!node || typeof node !== 'object') return 0;
      const o = node as Record<string, unknown>;
      return (Array.isArray(o.type) || 'anyOf' in o ? 1 : 0) + Object.values(o).reduce((a: number, v) => a + unions(v), 0);
    };
    expect(unions(EXTRACTION_JSON_SCHEMA)).toBeLessThanOrEqual(16);
    expect(unions(VERIFICATION_JSON_SCHEMA)).toBeLessThanOrEqual(16);
  });

  it('reads "" back as null for optional free text', async () => {
    const { ExtractionSchema } = await import('../../src/interpret/schema.js');
    const x = ExtractionSchema.parse({ is_bet: true, bet_type: 'single', legs: [], combined_odds_raw: '', stake_raw: '2u', units: null, separate_singles: false, overall_confidence: 0.9, ambiguity_reasons: [] });
    expect(x.combined_odds_raw).toBeNull();
    expect(x.stake_raw).toBe('2u');
  });

  it('keeps nullable enums nullable', () => {
    const sport = (EXTRACTION_JSON_SCHEMA.properties.legs.items.properties.sport as unknown as { anyOf: Array<{ type: string; enum?: string[] }> }).anyOf;
    expect(sport.map((x) => x.type)).toEqual(['string', 'null']);
    expect(sport[0]!.enum).toContain('soccer');
  });
});
