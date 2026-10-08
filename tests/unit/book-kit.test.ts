import { describe, expect, it } from 'vitest';
import { BookSafetyViolation, HttpTransport } from '../../src/books/kit/http.js';

const allow = [{ method: 'POST' as const, path: /^\/api\/read$/ }, { method: 'GET' as const, path: /^\/page\/[a-z]+$/ }];
const make = (fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof HttpTransport>[0]> = {}) => {
  const waits: number[] = [];
  const t = new HttpTransport({ book: 'x', allow, delayMs: 0, ...extra }, fetchImpl, async (ms) => { waits.push(ms); });
  return { t, waits };
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('HttpTransport (deny-by-default)', () => {
  it('refuses anything outside the allow-list BEFORE it reaches the network', async () => {
    let sent = 0;
    const { t } = make((async () => { sent++; return ok({}); }) as typeof fetch);
    await expect(t.post('https://h.test/api/placebet', {})).rejects.toBeInstanceOf(BookSafetyViolation);
    await expect(t.get('https://h.test/api/read')).rejects.toBeInstanceOf(BookSafetyViolation); // right path, wrong method
    await expect(t.post('https://h.test/Account/v3/Login', {})).rejects.toThrowError(/NOT sent/);
    await expect(t.text('https://h.test/page/a/../../api/placebet')).rejects.toBeInstanceOf(BookSafetyViolation);
    expect(sent).toBe(0);
    await t.post('https://h.test/api/read', { a: 1 });
    expect(sent).toBe(1);
  });

  it('sends JSON for POST, parses text for pages, and uses a browser User-Agent', async () => {
    const seen: Array<{ init?: RequestInit }> = [];
    const { t } = make((async (_u: string, init?: RequestInit) => { seen.push({ init }); return init?.method === 'POST' ? ok({ v: 1 }) : new Response('<html>hi</html>', { status: 200 }); }) as typeof fetch);
    expect(await t.post<{ v: number }>('https://h.test/api/read', { q: 1 })).toEqual({ v: 1 });
    expect(await t.text('https://h.test/page/abc')).toBe('<html>hi</html>');
    expect(seen[0]!.init!.body).toBe('{"q":1}');
    expect((seen[0]!.init!.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect((seen[0]!.init!.headers as Record<string, string>)['user-agent']).toMatch(/Mozilla/);
  });

  it('retries 429/5xx and network errors with back-off, but not client errors', async () => {
    let n = 0;
    const flaky = make((async () => (++n < 3 ? new Response('x', { status: n === 1 ? 429 : 503 }) : ok({ done: true }))) as typeof fetch);
    expect(await flaky.t.post('https://h.test/api/read', {})).toEqual({ done: true });
    expect(n).toBe(3);
    expect(flaky.waits).toEqual([500, 1000]);

    let m = 0;
    const bad = make((async () => { m++; return new Response('no', { status: 403 }); }) as typeof fetch);
    await expect(bad.t.post('https://h.test/api/read', {})).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('403') });
    expect(m).toBe(1);

    const down = make((async () => { throw new Error('boom'); }) as typeof fetch);
    await expect(down.t.post('https://h.test/api/read', {})).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('boom') });
  });

  it('never has more requests in flight than the concurrency limit, and pauses after each one', async () => {
    let active = 0;
    let peak = 0;
    const { t, waits } = make((async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return ok({}); }) as typeof fetch, { concurrency: 2, delayMs: 7 });
    await Promise.all(Array.from({ length: 8 }, () => t.post('https://h.test/api/read', {})));
    expect(peak).toBeLessThanOrEqual(2);
    expect(waits.filter((w) => w === 7)).toHaveLength(8);
  });
});
