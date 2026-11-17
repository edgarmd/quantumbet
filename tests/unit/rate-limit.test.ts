import { describe, expect, it } from 'vitest';
import { LlmPacer } from '../../src/interpret/rate-limit.js';

/** Reloj falso que avanza con cada espera (los turnos van en fila: nunca duermen dos a la vez). */
function clock() {
  const c = { t: 0, now: () => c.t, sleep: async (ms: number) => { c.t += ms; } };
  return c;
}

describe('LlmPacer (capa gratuita: 15 peticiones/min por modelo)', () => {
  it('una ráfaga de 40 llamadas sale a ≤ 12 por minuto, en orden', async () => {
    const c = clock();
    const p = new LlmPacer({ minGapMs: 5000, sleep: c.sleep, now: c.now });
    const starts: number[] = [];
    await Promise.all(Array.from({ length: 40 }, (_, i) => p.run(async () => { starts.push(c.t); return i; })));
    expect(starts).toHaveLength(40);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(5000);
    const maxInWindow = Math.max(...starts.map((s) => starts.filter((x) => x >= s && x < s + 60_000).length));
    expect(maxInWindow).toBeLessThanOrEqual(12);
  });

  it('como mucho `maxConcurrent` llamadas en vuelo a la vez', async () => {
    const p = new LlmPacer({ maxConcurrent: 2 });
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const all = Promise.all(Array.from({ length: 6 }, () => p.run(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((r) => releases.push(r));
      active--;
    })));
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 1));
      releases.shift()?.();
    }
    await all;
    expect(peak).toBe(2);
  });

  it('un 429 pausa la fila entera hasta el retryDelay, y después salen de una en una (no todas juntas)', async () => {
    const c = clock();
    const p = new LlmPacer({ minGapMs: 5000, sleep: c.sleep, now: c.now });
    await p.run(async () => undefined);
    p.pause(44_000);
    const starts: number[] = [];
    await Promise.all([1, 2, 3].map(() => p.run(async () => { starts.push(c.t); })));
    expect(starts[0]).toBeGreaterThanOrEqual(44_000);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(5000);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(5000);
  });

  it('un error en la llamada libera su lugar', async () => {
    const p = new LlmPacer({ maxConcurrent: 1 });
    await expect(p.run(async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(p.run(async () => 7)).resolves.toBe(7);
  });
});
