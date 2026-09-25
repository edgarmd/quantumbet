import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from '../../src/config/app-config.js';
import { ClaudeInterpreter, InterpretationError } from '../../src/interpret/interpreter.js';
import { EXTRACTION_JSON_SCHEMA } from '../../src/interpret/schema.js';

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
