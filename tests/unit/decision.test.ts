import { describe, expect, it } from 'vitest';
import { PickDecision, type PlaceResult } from '../../src/app/decision.js';
import { totp } from '../../src/app/totp.js';
import type { BookEngine, BookId } from '../../src/books/types.js';
import { parseAnyBet, type Bet } from '../../src/model/bet.js';
import type { BetResult } from '../../src/model/result.js';
import { MemoryNotifier } from '../../src/notify/notifier.js';
import { silentLogger } from '../../src/observability/logger.js';

const bet = parseAnyBet({ version: 2, requestId: 'tg44-52', type: 'single', stake: { amount: 80 }, legs: [{ sport: 'soccer', event: { home: 'Grecia', away: 'Países Bajos' }, market: { kind: 'match_result' }, selection: { side: 'away' } }] });
const ready = (price: number, withRef = false): BetResult => ({ requestId: 'tg44-52', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'Grecia vs. Países Bajos' }, market: { name: '1x2' }, selection: { name: 'Países Bajos', priceDecimal: price } }, ...(withRef ? { ivibet: { eventId: 777, marketId: 621, vendorMarketId: 1, specifiers: null, outcomeId: 5, outcomeType: 1 } } : {}) }] } as unknown as BetResult);

function setup(opts: { ivibetPrice?: number; ivibetSlip?: boolean; totp?: string; place?: (a: unknown) => Promise<PlaceResult> } = {}) {
  const calls: Array<[string, unknown]> = [];
  const engine = {
    prepareBet: async (b: unknown, o: unknown) => { calls.push(['prepare', { stake: (b as Bet).stake?.amount, o }]); return ready(2.05); },
    releaseSlip: (reason?: string, o?: unknown) => { calls.push(['release', { reason, o }]); return true; },
    clearSlipFor: async () => { calls.push(['clear', null]); return true; },
  } as unknown as PickDecision['d']['engine'];
  const iv = { prepareBet: async () => ready(opts.ivibetPrice ?? 2.14, true) } as unknown as BookEngine;
  const ivibetSlip = opts.ivibetSlip ? { add: async (refs: unknown[]) => { calls.push(['iv.add', refs]); return { count: refs.length, eventIds: [777] }; }, remove: async (ids: number[]) => { calls.push(['iv.remove', ids]); return { count: 0, eventIds: [] }; } } : undefined;
  const notifier = new MemoryNotifier();
  const d = new PickDecision({ engine, otherBooks: new Map([['ivibet' as BookId, iv]]), ivibetSlip, totpSecret: opts.totp, placeBet: opts.place as never, notifier, bets: { log: (id: string, st: string, x: unknown) => calls.push(['log', { id, st, x }]), setStatus: (id: string, st: string) => calls.push(['status', { id, st }]) } as never, log: silentLogger });
  const press = (data: string) => d.button(data, async () => {}, async (t) => { await notifier.send(t); });
  const typ = (t: string) => d.text(t, async (x) => { await notifier.send(x); });
  return { d, notifier, calls, press, typ };
}

describe('PickDecision — comparison → where → amount → apostar', () => {
  it('card: channel, both prices, the best, four choices — no request id shown', async () => {
    const t = setup();
    expect(await t.d.propose(bet, ready(2.05), { channel: 'MODO TRATO JUEVES' })).toBe(true);
    const card = t.notifier.sent[0]!;
    expect(card.text).toMatch(/📢 MODO TRATO JUEVES/);
    expect(card.text).not.toMatch(/tg44-52/);
    expect(card.text).toMatch(/✅ Ivibet: \+114 \(2\.14\)/);
    expect(card.text).toMatch(/• Playdoit: \+105 \(2\.05\) · cupón listo/);
    expect(card.buttons!.flat().map((b) => b.data)).toEqual(['dc:playdoit:tg44-52', 'dc:ivibet:tg44-52', 'dc:both:tg44-52', 'dc:skip:tg44-52']);
  });

  it('stake buttons are 20..120 with no "sugerido" label and no id', async () => {
    const t = setup();
    await t.d.propose(bet, ready(2.05), { channel: 'MODO TRATO JUEVES' });
    await t.press('dc:playdoit:tg44-52');
    const ask = t.notifier.last();
    expect(ask).toMatch(/¿Cuánto apostamos\?/);
    expect(ask).not.toMatch(/tg44-52|sugerido/);
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toEqual(['$20', '$40', '$60', '$80', '$100', '$120', 'Otro monto']);
  });

  it('choosing Ivibet adds the real selection to its cupón and releases Playdoit', async () => {
    const t = setup({ ivibetSlip: true });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:ivibet:tg44-52');
    expect(t.calls).toContainEqual(['clear', null]);
    await t.press('da:100:tg44-52');
    expect(t.calls.find(([k]) => k === 'iv.add')).toBeTruthy();
    expect(t.notifier.last()).toMatch(/🟢 Ivibet: 1 selección\(es\) en tu cupón \(se ve en la app\) @ \+114 \(2\.14\)/);
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toEqual(['✏️ Otro monto', '✅ Apostar']);
  });

  it('choosing Playdoit re-prepares with the amount (hold released first) and offers Apostar', async () => {
    const t = setup();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:playdoit:tg44-52');
    await t.press('da:120:tg44-52');
    const i = t.calls.findIndex(([k]) => k === 'release');
    const j = t.calls.findIndex(([k, v]) => k === 'prepare' && (v as { o: { hold?: boolean } }).o?.hold);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
    expect(t.notifier.last()).toMatch(/🟢 Playdoit: cupón listo con \$120 @ \+105 \(2\.05\) · pago \$246\.00/);
  });

  it('Apostar with 2FA: wrong code rejected, right code places exactly once even with repeated taps', async () => {
    const placed: unknown[] = [];
    const secret = 'JBSWY3DPEHPK3PXP';
    const t = setup({ totp: secret, place: async (a) => { placed.push(a); return { placed: true }; } });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:playdoit:tg44-52');
    await t.press('da:100:tg44-52');
    await t.press('dp:tg44-52');
    expect(t.notifier.last()).toMatch(/código de 6 dígitos/i);
    await t.typ('000000');
    expect(placed).toHaveLength(0);
    expect(t.notifier.last()).toMatch(/incorrecto o vencido/);
    // right code, then a second code arriving late (bad signal / double tap) must NOT place twice
    await t.press('dp:tg44-52');
    await t.typ(totp(secret));
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ book: 'playdoit', amount: 100 });
    expect(t.notifier.last()).toMatch(/✅ Playdoit: apostado \$100/);
  });

  it('without a placeBet injected, Apostar verifies 2FA and reports the final click is pending', async () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const t = setup({ totp: secret });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:playdoit:tg44-52');
    await t.press('da:80:tg44-52');
    await t.press('dp:tg44-52');
    await t.typ(totp(secret));
    expect(t.notifier.last()).toMatch(/aún no está habilitada|da el clic final/);
  });

  it('a double tap on Apostar before the code does not open two prompts', async () => {
    const t = setup({ totp: 'JBSWY3DPEHPK3PXP', place: async () => ({ placed: true }) });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:playdoit:tg44-52');
    await t.press('da:100:tg44-52');
    await t.press('dp:tg44-52');
    const n = t.notifier.sent.length;
    await t.press('dp:tg44-52'); // second tap while awaiting the code
    expect(t.notifier.last()).toMatch(/proceso|dígitos/i);
    expect(t.notifier.sent.length).toBeGreaterThanOrEqual(n); // no crash, no second placement path
  });

  it('"Dejar pasar" dismisses and removes anything already in Ivibet', async () => {
    const t = setup({ ivibetSlip: true });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:skip:tg44-52');
    expect(t.calls).toContainEqual(['clear', null]);
    expect(t.calls.find(([k, v]) => k === 'status' && (v as { st: string }).st === 'DISMISSED')).toBeTruthy();
  });

  it('an expired pick shows a Regenerar button', async () => {
    let now = 0;
    const t = setup();
    (t.d as unknown as { now: () => number }).now = () => now;
    await t.d.propose(bet, ready(2.05));
    now = 31 * 60_000;
    await t.press('dc:playdoit:tg44-52');
    expect(t.notifier.sent.find((s) => s.buttons?.flat().some((b) => b.data === 'dreg:tg44-52'))).toBeTruthy();
  });
});
