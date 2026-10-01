import { describe, expect, it } from 'vitest';
import { PickDecision } from '../../src/app/decision.js';
import type { BookEngine } from '../../src/books/types.js';
import { parseAnyBet, type Bet } from '../../src/model/bet.js';
import type { BetResult } from '../../src/model/result.js';
import { MemoryNotifier } from '../../src/notify/notifier.js';
import { silentLogger } from '../../src/observability/logger.js';

const bet = parseAnyBet({ version: 2, requestId: 'tg44-52', type: 'single', stake: { amount: 80 }, legs: [{ sport: 'soccer', event: { home: 'Grecia', away: 'Países Bajos' }, market: { kind: 'match_result' }, selection: { side: 'away' } }] });
const ready = (price: number, stake?: number): BetResult => ({ requestId: 'tg44-52', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'Grecia vs. Países Bajos' }, market: { name: '1x2' }, selection: { name: 'Países Bajos', priceDecimal: price } } }], ...(stake ? { stake } : {}) } as unknown as BetResult);

function setup(opts: { ivibet?: number | 'none'; now?: () => number } = {}) {
  const calls: Array<[string, unknown]> = [];
  const engine: ConstructorParameters<typeof PickDecision>[0]['engine'] = {
    prepareBet: async (b: unknown, o: unknown) => { calls.push(['prepare', { stake: (b as Bet).stake?.amount, o }]); return ready(2.05); },
    releaseSlip: (reason?: string, o?: unknown) => { calls.push(['release', { reason, o }]); return true; },
    clearSlipFor: async (id: string) => { calls.push(['clear', id]); return true; },
  };
  const iv = { prepareBet: async () => (opts.ivibet === 'none' ? ({ status: 'UNAVAILABLE', legs: [{ status: 'NOT_FOUND', error: { message: 'no lo tiene' } }] } as unknown as BetResult) : ready(opts.ivibet ?? 2.14)) } as unknown as BookEngine;
  const notifier = new MemoryNotifier();
  const log: Array<[string, string, unknown]> = [];
  const statuses: Array<[string, string]> = [];
  const d = new PickDecision({ engine, otherBooks: new Map([['ivibet', iv]]), notifier, bets: { log: (id: string, st: string, x: unknown) => log.push([id, st, x]), setStatus: (id: string, st: string) => { statuses.push([id, st]); } } as never, log: silentLogger, now: opts.now });
  const press = (data: string) => d.button(data, async () => {}, async (t) => { await notifier.send(t); });
  return { d, notifier, calls, press, log, statuses };
}

describe('PickDecision — comparison → where → amount', () => {
  it('one card with channel, both prices, the best one, and the four choices', async () => {
    const t = setup();
    expect(await t.d.propose(bet, ready(2.05), { channel: 'MODO TRATO JUEVES' })).toBe(true);
    const card = t.notifier.sent[0]!;
    expect(card.text).toMatch(/📢 Canal: MODO TRATO JUEVES/);
    expect(card.text).toMatch(/✅ Ivibet: \+114 \(2\.14\)/);
    expect(card.text).toMatch(/• Playdoit: \+105 \(2\.05\) · cupón listo/);
    expect(card.text).toMatch(/Conviene Ivibet \(\+4\.4%\)/);
    expect(card.buttons!.flat().map((b) => b.data)).toEqual(['dc:playdoit:tg44-52', 'dc:ivibet:tg44-52', 'dc:both:tg44-52', 'dc:skip:tg44-52']);
  });

  it('choosing Ivibet releases Playdoit at once, then asks the amount (suggested first)', async () => {
    const t = setup();
    await t.d.propose(bet, ready(2.05), { channel: 'MODO TRATO JUEVES' });
    await t.press('dc:ivibet:tg44-52');
    expect(t.calls).toContainEqual(['clear', 'tg44-52']);
    expect(t.notifier.sent[0]!.text).toMatch(/➡️ Ivibet · cupón de Playdoit liberado/);
    const amount = t.notifier.last();
    expect(amount).toMatch(/¿Cuánto apostamos\?[\s\S]*Canal: MODO TRATO JUEVES[\s\S]*En: Ivibet/);
    expect(t.notifier.sent.at(-1)!.buttons![0]![0]).toEqual({ text: '$80 (sugerido)', data: 'da:80:tg44-52' });
    await t.press('da:100:tg44-52');
    expect(t.notifier.last()).toMatch(/📲 Ivibet: métela tú — Grecia vs\. Países Bajos · Países Bajos @ \+114 \(2\.14\) · \$100 · pago \$214\.00/);
    expect(t.calls.filter(([k]) => k === 'prepare')).toEqual([]); // Playdoit was not prepared again
  });

  it('choosing Playdoit keeps its cupón and re-prepares it with the amount (hold released first)', async () => {
    const t = setup();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:playdoit:tg44-52');
    expect(t.calls.find(([k]) => k === 'clear')).toBeUndefined();
    await t.press('da:200:tg44-52');
    const i = t.calls.findIndex(([k]) => k === 'release');
    const j = t.calls.findIndex(([k]) => k === 'prepare');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
    expect(t.calls[j]![1]).toEqual({ stake: 200, o: { hold: true } });
    expect(t.notifier.last()).toMatch(/🟢 Playdoit: cupón listo con \$200 @ \+105 \(2\.05\) · pago \$410\.00/);
    expect(t.notifier.last()).toMatch(/clic final/);
  });

  it('"Ambas" prepares Playdoit and gives the Ivibet details; a typed amount works', async () => {
    const t = setup();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:both:tg44-52');
    await t.press('do:tg44-52');
    expect(await t.d.text('150', async (x) => { await t.notifier.send(x); })).toBe(true);
    expect(t.notifier.last()).toMatch(/Playdoit: cupón listo con \$150/);
    expect(t.notifier.last()).toMatch(/Ivibet: métela tú .* \$150/);
  });

  it('"Dejar pasar" releases everything and dismisses the pick; buttons after that expire', async () => {
    let now = 0;
    const t = setup({ now: () => now });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:skip:tg44-52');
    expect(t.calls).toContainEqual(['clear', 'tg44-52']);
    expect(t.statuses).toEqual([['tg44-52', 'DISMISSED']]);
    const before = t.notifier.sent.length;
    await t.press('da:100:tg44-52');
    expect(t.notifier.sent.length).toBe(before); // nothing prepared
    await t.d.propose({ ...bet, requestId: 'tg44-53' }, ready(2.05));
    now = 31 * 60_000;
    let answered = '';
    await t.d.button('dc:playdoit:tg44-53', async (a) => { answered = a; }, async () => {});
    expect(answered).toMatch(/expiró/);
  });

  it('when only one book has it there is no "Ambas"; when none has it the caller reports instead', async () => {
    const t = setup({ ivibet: 'none' });
    await t.d.propose(bet, ready(2.05));
    expect(t.notifier.sent[0]!.buttons!.flat().map((b) => b.data)).toEqual(['dc:playdoit:tg44-52', 'dc:skip:tg44-52']);
    expect(t.notifier.sent[0]!.text).toMatch(/✗ Ivibet: no disponible — no lo tiene/);
    const none = setup({ ivibet: 'none' });
    expect(await none.d.propose(bet, { ...ready(2.05), status: 'UNAVAILABLE', legs: [{ index: 0, status: 'NOT_FOUND', error: { message: 'x' } }] } as unknown as BetResult)).toBe(false);
    expect(none.notifier.sent).toEqual([]);
  });
});
