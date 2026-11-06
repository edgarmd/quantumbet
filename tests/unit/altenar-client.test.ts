import { describe, expect, it } from 'vitest';
import { AltenarClient } from '../../src/altenar/client.js';

const resp = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

describe('AltenarClient retry gate', () => {
  it('retries on 403 (transient block/rate-limit) and succeeds once the feed answers', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls < 3 ? resp(403) : resp(200, { ok: true });
    }) as typeof fetch;
    const c = new AltenarClient({ fetchImpl, retries: 2 });
    const r = await c.eventDetails(1);
    expect(r).toEqual({ ok: true });
    expect(calls).toBe(3);
  });

  it('gives up immediately on 404 (a real "not found", not a glitch)', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return resp(404);
    }) as typeof fetch;
    const c = new AltenarClient({ fetchImpl, retries: 2 });
    await expect(c.eventDetails(1)).rejects.toThrow('HTTP 404');
    expect(calls).toBe(1);
  });

  it('retries on 429 (rate limit) same as 403', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls < 2 ? resp(429) : resp(200, { ok: true });
    }) as typeof fetch;
    const c = new AltenarClient({ fetchImpl, retries: 2 });
    const r = await c.eventDetails(1);
    expect(r).toEqual({ ok: true });
    expect(calls).toBe(2);
  });
});
