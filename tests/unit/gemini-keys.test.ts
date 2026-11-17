import { describe, expect, it } from 'vitest';
import type { GeminiClientLike } from '../../src/interpret/gemini.js';
import { geminiKeys, RotatingGeminiClient } from '../../src/interpret/gemini-keys.js';

const err429 = (msg = 'got status: 429 RESOURCE_EXHAUSTED. Please retry in 40s.') => Object.assign(new Error(msg), { status: 429 });

function fake(name: string, script: Array<'ok' | Error>, calls: string[]): GeminiClientLike {
  return {
    models: {
      generateContent: async () => {
        calls.push(name);
        const r = script.shift() ?? 'ok';
        if (r instanceof Error) throw r;
        return { text: name } as never;
      },
    },
  };
}

describe('varias claves de Gemini', () => {
  it('lee GEMINI_API_KEY, _2… y GEMINI_API_KEYS sin repetir', () => {
    expect(geminiKeys({ GEMINI_API_KEY: 'a', GEMINI_API_KEY_2: 'b', GEMINI_API_KEYS: 'b, c' })).toEqual(['a', 'b', 'c']);
    expect(geminiKeys({})).toEqual([]);
  });

  it('un 429 en una clave pasa a la siguiente al instante y la primera descansa', async () => {
    const calls: string[] = [];
    let t = 0;
    const c = new RotatingGeminiClient([fake('A', [err429()], calls), fake('B', [], calls)], () => t);
    const r = await c.models.generateContent({} as never);
    expect((r as { text: string }).text).toBe('B');
    expect(calls).toEqual(['A', 'B']);
    // A descansa 40 s: las siguientes van a B
    await c.models.generateContent({} as never);
    expect(calls.at(-1)).toBe('B');
    t = 41_000;
    await c.models.generateContent({} as never);
    expect(calls.at(-1)).toBe('A');
  });

  it('reparte las peticiones entre claves libres', async () => {
    const calls: string[] = [];
    const c = new RotatingGeminiClient([fake('A', [], calls), fake('B', [], calls)], () => 0);
    for (let i = 0; i < 4; i++) await c.models.generateContent({} as never);
    expect(calls).toEqual(['A', 'B', 'A', 'B']);
  });

  it('si todas dan 429, sube el error (gemini.ts espera y reintenta); otros errores no rotan', async () => {
    const calls: string[] = [];
    const c = new RotatingGeminiClient([fake('A', [err429()], calls), fake('B', [err429()], calls)], () => 0);
    await expect(c.models.generateContent({} as never)).rejects.toThrow(/429/);
    const calls2: string[] = [];
    const d = new RotatingGeminiClient([fake('A', [Object.assign(new Error('bad request'), { status: 400 })], calls2), fake('B', [], calls2)], () => 0);
    await expect(d.models.generateContent({} as never)).rejects.toThrow(/bad request/);
    expect(calls2).toEqual(['A']);
  });
});
