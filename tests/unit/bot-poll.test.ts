import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotApiNotifier } from '../../src/notify/bot-api.js';

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } } as never;

describe('BotApiNotifier: un fallo de red no deja un temporizador que aborte la vuelta siguiente', () => {
  afterEach(() => vi.useRealTimers());
  it('la segunda consulta solo se aborta a sus propios 35 s', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    let n = 0;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const method = url.split('/').pop()!;
      if (method === 'getMe') return { json: async () => ({ ok: true, result: { username: 'b' } }) } as Response;
      n++;
      if (n === 1) throw new Error('fetch failed');
      signals.push(init.signal!);
      return new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(new Error('This operation was aborted'))));
    }) as unknown as typeof fetch;
    const bot = new BotApiNotifier('T', '42', silent, fakeFetch);
    await bot.start();
    await vi.advanceTimersByTimeAsync(1_000); // backoff tras el fallo → segunda consulta
    expect(signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(34_500); // 35.5 s desde la primera: antes, su temporizador viejo abortaba la segunda aquí
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000); // 35 s propios de la segunda
    expect(signals[0]!.aborted).toBe(true);
    await bot.stop();
  });
});
