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

describe('BotApiNotifier: detecta otro proceso mandando con el mismo bot (huecos en los ids del chat)', () => {
  const botWith = (ids: number[]) => {
    const sent: string[] = [];
    let i = 0;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { text: string };
      sent.push(body.text);
      return { json: async () => ({ ok: true, result: { message_id: ids[i++] ?? 9999 } }) } as Response;
    }) as unknown as typeof fetch;
    return { bot: new BotApiNotifier('T', '42', silent, fakeFetch), sent };
  };
  afterEach(() => vi.useRealTimers());

  it('cada mensaje nuestro deja un hueco (la otra Mac duplicó la foto y la tarjeta) → un aviso, una sola vez', async () => {
    vi.useFakeTimers();
    const { bot, sent } = botWith([100, 102, 104, 106, 108, 110, 112, 9999, 114]);
    for (let k = 0; k < 7; k++) { await bot.send(`alerta ${k}`); await vi.advanceTimersByTimeAsync(20_000); }
    await bot.send('otra');
    expect(sent.filter((t) => /Otro equipo está mandando/.test(t))).toHaveLength(1);
  });

  it('ids seguidos (o el hueco de tu propio mensaje) → sin aviso', async () => {
    vi.useFakeTimers();
    const { bot, sent } = botWith([200, 201, 202, 204, 205, 206, 207]);
    for (let k = 0; k < 7; k++) {
      await bot.send(`alerta ${k}`);
      if (k === 2) await (bot as unknown as { dispatch(u: unknown): Promise<void> }).dispatch({ update_id: 1, message: { message_id: 203, chat: { id: 42, type: 'private' }, text: '10' } });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(sent.some((t) => /Otro equipo/.test(t))).toBe(false);
  });
});

import { BotApiError, surelyNotDelivered, transientSendError } from '../../src/notify/bot-api.js';

describe('BotApiNotifier: un envío que falla por red se reintenta (tarjeta #1412 perdida por «fetch failed», 2026-11-16)', () => {
  const botWith = (answers: Array<'net' | 'timeout' | 400 | 429 | 502 | 'ok'>) => {
    let i = 0;
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      const a = answers[i++] ?? 'ok';
      calls.push(String(a));
      if (a === 'net') throw new TypeError('fetch failed');
      if (a === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      if (a === 400) return { status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: can\'t parse entities: Unsupported start tag "id"' }) } as Response;
      if (a === 429) return { status: 429, json: async () => ({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0 } }) } as Response;
      if (a === 502) return { status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response;
      return { status: 200, json: async () => ({ ok: true, result: { message_id: 500 + i } }) } as Response;
    }) as unknown as typeof fetch;
    return { bot: new BotApiNotifier('T', '42', silent, fakeFetch, [0, 0, 0]), calls };
  };

  it('fetch failed / 502 / 429 → se reintenta y la tarjeta llega', async () => {
    const { bot, calls } = botWith(['net', 502, 'ok']);
    expect(await bot.send('tarjeta')).toBe('503');
    expect(calls).toEqual(['net', '502', 'ok']);
    const b2 = botWith([429, 'ok']);
    expect(await b2.bot.send('x')).toBe('502');
  });

  it('tiempo agotado = pudo haber llegado: un envío nuevo NO se repite (foto doble de MK BETS, 2026-11-17 13:27)', async () => {
    const { bot, calls } = botWith(['timeout', 'ok']);
    await expect(bot.send('tarjeta')).rejects.toThrow(/timeout/i);
    expect(calls).toEqual(['timeout']);
    expect(surelyNotDelivered(new TypeError('fetch failed'))).toBe(true);
    expect(surelyNotDelivered(Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET', message: 'other side closed' } }))).toBe(false);
    expect(surelyNotDelivered(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(false);
    expect(surelyNotDelivered(new BotApiError('sendPhoto', 502, 'Bad Gateway'))).toBe(true);
  });

  it('un 400 de formato no se reintenta (fallaría igual)', async () => {
    const { bot, calls } = botWith([400, 'ok']);
    await expect(bot.send('<id>')).rejects.toThrow(/can't parse entities/);
    expect(calls).toEqual(['400']);
  });

  it('se rinde tras los reintentos configurados', async () => {
    const { bot, calls } = botWith(['net', 'net', 'net', 'net', 'ok']);
    await expect(bot.send('x')).rejects.toThrow(/fetch failed/);
    expect(calls).toHaveLength(4);
  });

  it('clasifica los errores', () => {
    expect(transientSendError(new TypeError('fetch failed'))).toBe(true);
    expect(transientSendError(new BotApiError('sendMessage', 400, 'Bad Request'))).toBe(false);
    expect(transientSendError(new BotApiError('sendMessage', 500, 'Internal'))).toBe(true);
    expect(transientSendError(new BotApiError('sendMessage', 403, 'Forbidden: bot was blocked by the user'))).toBe(false);
  });
});
