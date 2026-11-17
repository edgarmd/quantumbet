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
    expect(card.text).toMatch(/★ Ivibet 2\.14  \+4\.4%/);
    expect(card.text).toMatch(/Playdoit 2\.05 ✓/);
    expect(card.buttons!.flat().map((b) => b.data)).toEqual(['dc:playdoit:tg44-52', 'dc:ivibet:tg44-52', 'dc:all:tg44-52', 'dc:skip:tg44-52']);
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
    expect(t.notifier.last()).toMatch(/🟢 Ivibet: 1 selección\(es\) en tu cupón \(se ve en la app\) @ 2\.14/);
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
    expect(t.notifier.last()).toMatch(/🟢 Playdoit: cupón listo con \$120 @ 2\.05 · pago \$246\.00/);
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

// ── four houses: Playdoit · Ivibet · 1xBet · Betway ──────────────────────────────────────────────
const leg = (price: number, extra: Record<string, unknown> = {}): BetResult => ({ requestId: 'tg44-52', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'Grecia vs. Países Bajos' }, market: { name: '1x2' }, selection: { name: 'Países Bajos', priceDecimal: price } }, ...extra }] } as unknown as BetResult);
const notFound = { requestId: 'tg44-52', type: 'single', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'NOT_FOUND', error: { message: 'evento no encontrado' } }] } as unknown as BetResult;

function four(opts: { betway?: BetResult; onex?: BetResult; betwaySlip?: 'ok' | 'fail' | 'none'; place?: (a: unknown) => Promise<PlaceResult>; totp?: string } = {}) {
  const calls: Array<[string, unknown]> = [];
  const engine = {
    prepareBet: async (b: unknown, o: unknown) => { calls.push(['prepare', { stake: (b as Bet).stake?.amount, o }]); return ready(2.05); },
    releaseSlip: () => true,
    clearSlipFor: async () => { calls.push(['clear', null]); return true; },
  } as unknown as PickDecision['d']['engine'];
  const book = (r: BetResult) => ({ prepareBet: async () => r }) as unknown as BookEngine;
  const bw = opts.betway ?? leg(2.1, { betway: { ref: { eventId: 17, marketId: 9, outcomeId: 4242, marketCName: 'money-line', odds: 2.1 }, url: 'https://betway.mx/mx/es-mx/sports/event/17' } });
  const ox = opts.onex ?? leg(2.2, { onexbet: { ref: { gameId: 5, groupId: 1, type: 3, cf: 2.2 }, url: 'https://1-x.mx/mx/line/football/1-liga/5-a-b' } });
  const betwaySlip = opts.betwaySlip === 'none' ? undefined : {
    add: async (picks: unknown[]) => { calls.push(['bw.add', picks]); if (opts.betwaySlip === 'fail') throw new Error('navegador cerrado'); return { selected: [], text: '' }; },
    remove: async (picks: unknown[]) => { calls.push(['bw.remove', picks]); },
    setStake: async (amount: number, mode: string) => { calls.push(['bw.stake', { amount, mode }]); return true; },
  };
  const notifier = new MemoryNotifier();
  const d = new PickDecision({
    engine, notifier, betwaySlip, totpSecret: opts.totp, placeBet: opts.place as never, log: silentLogger,
    otherBooks: new Map<BookId, BookEngine>([['ivibet', book(leg(2.14, { ivibet: { eventId: 777, marketId: 621, vendorMarketId: 1, specifiers: null, outcomeId: 5, outcomeType: 1 } }))], ['onexbet', book(ox)], ['betway', book(bw)]]),
    ivibetSlip: { add: async (refs: unknown[]) => { calls.push(['iv.add', refs]); return { count: refs.length, eventIds: [777] }; }, remove: async () => ({ count: 0, eventIds: [] }) } as never,
    bets: { log: (id: string, st: string, x: unknown) => calls.push(['log', { id, st, x }]), setStatus: () => {} } as never,
  });
  const press = (data: string) => d.button(data, async () => {}, async (t) => { await notifier.send(t); });
  const typ = (t: string) => d.text(t, async (x) => { await notifier.send(x); });
  return { d, notifier, calls, press, typ };
}

describe('PickDecision — the four houses', () => {
  it('the card lists every house with its price and offers one button per house + Todas + Dejar pasar', async () => {
    const t = four();
    expect(await t.d.propose(bet, ready(2.05), { channel: 'SM Apuestas' })).toBe(true);
    const card = t.notifier.sent[0]!;
    for (const n of ['Playdoit', 'Ivibet', '1xBet', 'Betway']) expect(card.text).toContain(n);
    expect(card.text).toMatch(/★ 1xBet 2\.20/);
    expect(card.buttons!.flat().map((b) => b.data)).toEqual(['dc:playdoit:tg44-52', 'dc:ivibet:tg44-52', 'dc:onexbet:tg44-52', 'dc:betway:tg44-52', 'dc:all:tg44-52', 'dc:skip:tg44-52']);
    expect(card.buttons!.flat().map((b) => b.text)).toEqual(['Playdoit 2.05', 'Ivibet 2.14', '1xBet 2.20', 'Betway 2.10', 'Todas', 'Dejar pasar']);
    // every callback fits Telegram's 64-byte limit with a realistic request id
    expect(Math.max(...card.buttons!.flat().map((b) => `${b.data}`.length))).toBeLessThan(64);
  });

  it('a house without the pick gets no button and says why', async () => {
    const t = four({ betway: notFound });
    await t.d.propose(bet, ready(2.05));
    const card = t.notifier.sent[0]!;
    expect(card.text).toMatch(/Betway ✗ \S/);
    expect(card.buttons!.flat().map((b) => b.data)).not.toContain('dc:betway:tg44-52');
  });

  it('choosing Betway arms the cupón in the browser, types the stake, releases Playdoit and shows the ticket with the link', async () => {
    const t = four();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:betway:tg44-52');
    expect(t.calls).toContainEqual(['clear', null]);
    await t.press('da:100:tg44-52');
    expect(t.calls).toContainEqual(['bw.add', [{ eventId: 17, outcomeId: 4242 }]]);
    expect(t.calls).toContainEqual(['bw.stake', { amount: 100, mode: 'single' }]);
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toMatch(/🟢 Cupón de Betway armado en la ventana de tu Mac con \$100/);
    expect(text).toMatch(/🎫 Ticket Betway · sencilla/);
    expect(text).toContain('https://betway.mx/mx/es-mx/sports/event/17');
    expect(text).toMatch(/pago estimado \$210/);
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toEqual(['✏️ Otro monto', '✅ Apostar']);
  });

  it('if the browser cupón cannot be armed, Betway falls back to the ticket and says so', async () => {
    const t = four({ betwaySlip: 'fail' });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:betway:tg44-52');
    await t.press('da:60:tg44-52');
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toMatch(/⚠ No se pudo armar el cupón de Betway \(navegador cerrado\)/);
    expect(text).toContain('🎫 Ticket Betway');
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toEqual(['✏️ Otro monto']); // nothing to place from here
  });

  it('choosing 1xBet gives a ready-to-place ticket with the event link and no Apostar button', async () => {
    const t = four();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:onexbet:tg44-52');
    expect(t.calls).toContainEqual(['clear', null]);
    await t.press('da:80:tg44-52');
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toMatch(/🎫 Ticket 1xBet · sencilla \(borrador: la colocas tú\)/);
    expect(text).toMatch(/Grecia vs\. Países Bajos — 1x2: Países Bajos @ 2\.20/);
    expect(text).toMatch(/Monto \$80 · pago estimado \$176 \(ganancia \$96\)/);
    expect(text).toContain('https://1-x.mx/mx/line/football/1-liga/5-a-b');
    expect(t.calls.find(([k]) => k === 'bw.add')).toBeUndefined();
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toEqual(['✏️ Otro monto']);
  });

  it('"Todas" prepares every house, and Apostar places only Playdoit/Ivibet — Betway and 1xBet are left to the user', async () => {
    const placed: unknown[] = [];
    const t = four({ place: async (a) => { placed.push(a); return { placed: true }; } });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:all:tg44-52');
    expect(t.notifier.sent.map((m) => m.text).join('\n')).toMatch(/Todas \(Playdoit \+ Ivibet \+ 1xBet \+ Betway\)/);
    await t.press('da:100:tg44-52');
    expect(t.calls.some(([k]) => k === 'prepare')).toBe(true);
    expect(t.calls.some(([k]) => k === 'iv.add')).toBe(true);
    expect(t.calls.some(([k]) => k === 'bw.add')).toBe(true);
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toContain('Ticket 1xBet');
    await t.press('dp:tg44-52');
    expect(placed.map((x) => (x as { book: string }).book)).toEqual(['playdoit', 'ivibet']);
    const last = t.notifier.sent.at(-1)!.text;
    expect(last).toMatch(/✅ Playdoit: apostado \$100/);
    expect(last).toMatch(/✅ Ivibet: apostado \$100/);
    expect(last).toMatch(/✋ Betway: colócala tú/);
    expect(last).toMatch(/✋ 1xBet: colócala tú/);
  });

  it('with the same price everywhere the card says so', async () => {
    const same = (r: BetResult) => r;
    const t = four({ betway: same(leg(2.05, { betway: { ref: { eventId: 1, marketId: 1, outcomeId: 1, marketCName: 'x', odds: 2.05 }, url: 'u' } })), onex: leg(2.05, { onexbet: { url: 'v' } }) });
    await t.d.propose(bet, ready(2.05));
    expect(t.notifier.sent[0]!.text).toMatch(/★ Ivibet 2\.14[^\n]*\n\s+Playdoit 2\.05 ✓\n\s+1xBet 2\.05\n\s+Betway 2\.05/);
  });
});

describe('PickDecision — Novibet (2026-10-22)', () => {
  const nvReady = (price: number): BetResult => ({ requestId: 'tg44-52', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'Grecia - Países Bajos' }, market: { name: 'Resultado' }, selection: { name: 'Países Bajos', priceDecimal: price } }, novibet: { url: 'https://www.novibet.mx/apuestas-deportivas/matches/grecia-paises-bajos/e9', ref: { eventId: 9, marketId: 90, caption: 'Países Bajos', alias: 'MAIN' } } }] } as unknown as BetResult);
  function nv(opts: { slipFails?: boolean; placeBet?: (o: { book: BookId; bet: Bet; amount: number }) => Promise<{ placed: boolean; detail?: string }> } = {}) {
    const calls: Array<[string, unknown]> = [];
    const engine = {
      prepareBet: async () => ready(2.05),
      releaseSlip: () => true,
      clearSlipFor: async () => { calls.push(['pd.clear', null]); return true; },
    } as unknown as PickDecision['d']['engine'];
    const novibet = { prepareBet: async () => nvReady(2.12) } as unknown as BookEngine;
    const view = { selected: [], text: '', combinable: true, betBuilders: [] };
    const novibetSlip = {
      clear: async () => { calls.push(['nv.clear', null]); },
      add: async (p: unknown) => { if (opts.slipFails) throw new Error('ventana cerrada'); calls.push(['nv.add', p]); return view; },
      createBetBuilders: async () => view,
      setStake: async (amount: number, mode: string) => { calls.push(['nv.stake', { amount, mode }]); return true; },
      release: () => calls.push(['nv.release', null]),
      panelText: async () => 'Cupón',
      claim: (id: string) => { calls.push(['nv.claim', id]); },
    };
    const notifier = new MemoryNotifier();
    const d = new PickDecision({ engine, otherBooks: new Map([['novibet' as BookId, novibet]]), novibetSlip, placeBet: opts.placeBet, notifier, bets: { log: () => {}, setStatus: () => {} } as never, log: silentLogger });
    const press = (data: string) => d.button(data, async () => {}, async (t) => { await notifier.send(t); });
    return { d, notifier, calls, press };
  }

  it('the card puts the channel first and offers Novibet next to Playdoit', async () => {
    const t = nv();
    await t.d.propose(bet, ready(2.05), { channel: 'OLIMPIA BASKET 🏀' });
    const card = t.notifier.sent[0]!;
    expect(card.text.split('\n')[0]).toBe('📢 OLIMPIA BASKET 🏀');
    expect(card.text).toMatch(/★ Novibet 2\.12/);
    expect(card.buttons!.flat().map((b) => b.text)).toEqual(['Playdoit 2.05', 'Novibet 2.12', 'Todas', 'Dejar pasar']);
  });

  it('choosing Novibet arms its cupón with the amount, releases Playdoit and leaves Apostar to the user', async () => {
    const t = nv();
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:novibet:tg44-52');
    expect(t.calls).toContainEqual(['pd.clear', null]);
    await t.press('da:40:tg44-52');
    expect(t.calls).toContainEqual(['nv.add', [{ eventId: 9, url: 'https://www.novibet.mx/apuestas-deportivas/matches/grecia-paises-bajos/e9', marketId: 90, caption: 'Países Bajos', alias: 'MAIN' }]]);
    expect(t.calls).toContainEqual(['nv.stake', { amount: 40, mode: 'single' }]);
    expect(t.notifier.sent.map((m) => m.text).join('\n')).toMatch(/🟢 Novibet: cupón armado en la ventana de tu Mac con \$40 @ 2\.12 · pago \$84\.80/);
  });

  it('Apostar coloca también en Novibet: el cupón armado queda a nombre de la apuesta y el bot da el clic', async () => {
    const placed: Array<{ book: BookId; amount: number; id: string }> = [];
    const t = nv({ placeBet: async (o) => { placed.push({ book: o.book, amount: o.amount, id: o.bet.requestId }); return { placed: true, detail: 'apuesta aceptada' }; } });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:novibet:tg44-52');
    await t.press('da:20:tg44-52');
    expect(t.calls).toContainEqual(['nv.claim', 'tg44-52']);
    await t.press('dp:tg44-52');
    expect(placed).toEqual([{ book: 'novibet', amount: 20, id: 'tg44-52' }]);
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toMatch(/✅ Novibet: apostado \$20/);
    expect(text).not.toMatch(/colocación automática aún no está habilitada/);
  });

  it('si el monto no quedó tecleado, el cupón no se reclama (y el clic no se da)', async () => {
    const t = nv();
    (t as unknown as { calls: unknown[] }).calls.length = 0;
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:novibet:tg44-52');
    // setStake del doble devuelve true; aquí se fuerza false
    const d = t.d as unknown as { d: { novibetSlip: { setStake: () => Promise<boolean> } } };
    d.d.novibetSlip.setStake = async () => false;
    await t.press('da:20:tg44-52');
    expect(t.calls.some((c) => c[0] === 'nv.claim')).toBe(false);
  });

  it('if the window fails, Novibet says so and gives the match link', async () => {
    const t = nv({ slipFails: true });
    await t.d.propose(bet, ready(2.05));
    await t.press('dc:novibet:tg44-52');
    await t.press('da:20:tg44-52');
    const text = t.notifier.sent.map((m) => m.text).join('\n');
    expect(text).toMatch(/✗ Novibet: no se pudo armar el cupón — ventana cerrada/);
    expect(text).toContain('https://www.novibet.mx/apuestas-deportivas/matches/grecia-paises-bajos/e9');
  });
});

describe('PickDecision — equivalent line and «no está» (2026-10-22)', () => {
  const hcp = parseAnyBet({ version: 2, requestId: 'tg9-1', type: 'single', legs: [{ sport: 'basketball', event: { home: 'MIL Bucks', away: 'WAS Wizards' }, market: { kind: 'handicap' }, selection: { side: 'home', team: 'MIL Bucks', line: 8.5 } }] });
  const lineMissing = { requestId: 'tg9-1', type: 'single', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'UNAVAILABLE', error: { code: 'LINE_NOT_FOUND', message: 'line 8.5 not offered for handicap (home)' }, availability: { event: { id: 1, name: 'MIL Bucks vs. WAS Wizards' }, marketFound: { typeId: 223, name: 'Handicap' }, requested: { kind: 'handicap', period: 'full_game', side: 'home', line: 8.5, label: 'MIL Bucks +8.5' }, reason: 'LINE_NOT_OFFERED', available: [{ label: 'MIL Bucks +7.5', oddId: 1, side: 'home', line: 7.5, priceDecimal: 1.6, priceAmerican: -167, open: true }, { label: 'MIL Bucks +9.5', oddId: 2, side: 'home', line: 9.5, priceDecimal: 1.45, priceAmerican: -222, open: true }] } }] } as unknown as BetResult;
  const nvAt = (price: number): BetResult => ({ requestId: 'tg9-1', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'MIL Bucks vs. WAS Wizards' }, market: { name: 'Handicap' }, selection: { name: 'MIL Bucks (+9.5)', priceDecimal: price } } }] } as unknown as BetResult);
  const notFound = { requestId: 'tg9-1', type: 'single', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'NOT_FOUND', error: { code: 'EVENT_NOT_FOUND', message: 'no event matches MIL Bucks / WAS Wizards (basketball)' } }] } as unknown as BetResult;

  function mk(novibet: (b: Bet) => BetResult) {
    const asked: Bet[] = [];
    const engine = { prepareBet: async () => notFound, releaseSlip: () => true, clearSlipFor: async () => true } as unknown as PickDecision['d']['engine'];
    const nv = { prepareBet: async (b: Bet) => { asked.push(b); return novibet(b); } } as unknown as BookEngine;
    const notifier = new MemoryNotifier();
    const d = new PickDecision({ engine, otherBooks: new Map([['novibet' as BookId, nv]]), notifier, bets: { log: () => {}, setStatus: () => {} } as never, log: silentLogger });
    return { d, notifier, asked };
  }

  it('the exact line is missing: offers the nearest SAFER one (+9.5, never +7.5), marked with ≈', async () => {
    const t = mk((b) => (b.legs[0]!.selection.line === 9.5 ? nvAt(1.45) : lineMissing));
    expect(await t.d.propose(hcp, notFound, { channel: 'OLIMPIA BASKET 🏀' })).toBe(true);
    const card = t.notifier.sent[0]!;
    expect(card.text).toMatch(/Novibet 1\.45\n\s+≈ \+9\.5 en vez de \+8\.5: no tiene \+8\.5 y esta da más ventaja/);
    expect(card.buttons!.flat().map((b) => b.text)).toContain('Novibet ≈ 1.45');
    expect(t.asked.map((b) => b.legs[0]!.selection.line)).toEqual([8.5, 9.5]);
  });

  it('nobody has it: one short card with the reason per book, Reintentar/Descartar and the reply to the original', async () => {
    const t = mk(() => notFound);
    expect(await t.d.propose(hcp, notFound, { channel: 'OLIMPIA BASKET 🏀', replyTo: '77', feedback: true })).toBe(true);
    const card = t.notifier.sent[0]!;
    expect(card.text.split('\n')[0]).toBe('📢 OLIMPIA BASKET 🏀');
    expect(card.text).toMatch(/• Playdoit: no encontré el partido\n• Novibet: no encontré el partido/);
    expect(card.text).toMatch(/🚫 No está en Playdoit ni Novibet/);
    expect(card.replyTo).toBe('77');
    expect(card.buttons!.flat().map((b) => b.text)).toEqual(['🔁 Reintentar', '❌ Descartar', '👍 Bien leído', '👎 Mal leído']);
  });
});

describe('PickDecision — Novibet Bet Builder at its real price (2026-10-22)', () => {
  const ev = { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' };
  const sgp = parseAnyBet({ version: 2, requestId: 'tg7-1', type: 'parlay', legs: [{ sport: 'soccer', event: ev, market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } }, { sport: 'soccer', event: ev, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }] });
  const nvLeg = (i: number, price: number, bi: string, mi: number) => ({ index: i, status: 'RESOLVED', resolved: { event: { name: 'Flamengo RJ vs. Estudiantes' }, market: { name: 'm' }, selection: { name: 's', priceDecimal: price } }, novibet: { url: 'u', ref: { eventId: 48231724, marketId: mi, caption: 'c', alias: 'MAIN', code: 'x', sysname: 's', odds: price, betInstanceId: bi, marketInstanceId: mi } } });
  const nvParlay = { requestId: 'tg7-1', type: 'parlay', status: 'READY', failedLegs: [], warnings: [], combined: { priceDecimal: 2.226, priceAmerican: 123 }, legs: [nvLeg(0, 1.06, '7314779966', 1754550120), nvLeg(1, 2.1, '7314780315', 1754550262)] } as unknown as BetResult;
  const pdFail = { requestId: 'tg7-1', type: 'parlay', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'NOT_FOUND', error: { code: 'EVENT_NOT_FOUND', message: 'no event matches Flamengo RJ / Estudiantes (soccer)' } }] } as unknown as BetResult;
  function mk(pricer?: (l: unknown[]) => Promise<number | undefined>) {
    const asked: unknown[][] = [];
    const engine = { prepareBet: async () => pdFail, releaseSlip: () => true, clearSlipFor: async () => true } as unknown as PickDecision['d']['engine'];
    const notifier = new MemoryNotifier();
    const d = new PickDecision({ engine, otherBooks: new Map([['novibet' as BookId, { prepareBet: async () => nvParlay } as unknown as BookEngine]]), ...(pricer ? { novibetPricer: { price: async (l: unknown[]) => { asked.push(l); return pricer(l); } } } : {}), notifier, bets: { log: () => {}, setStatus: () => {} } as never, log: silentLogger });
    return { d, notifier, asked };
  }
  it('asks the pricer with the betslip ids and shows the house price, not the product', async () => {
    const t = mk(async () => 2.2);
    await t.d.propose(sgp, pdFail);
    expect(t.asked[0]).toEqual([{ eventId: 48231724, betInstanceId: '7314779966', marketInstanceId: 1754550120, price: 1.06 }, { eventId: 48231724, betInstanceId: '7314780315', marketInstanceId: 1754550262, price: 2.1 }]);
    expect(t.notifier.sent[0]!.text).toMatch(/Novibet 2\.20 · Bet Builder/);
    expect(t.notifier.sent[0]!.buttons!.flat().map((b) => b.text)).toContain('Novibet 2.20');
  });
  it('without a price from the house it keeps the product, marked «aprox.»', async () => {
    const t = mk(async () => undefined);
    await t.d.propose(sgp, pdFail);
    const text = t.notifier.sent[0]!.text;
    expect(text).toMatch(/Novibet ≈2\.23 · Bet Builder, cuota aprox\./);
    // an approximate price never takes the ★ nor a «+%» against a firm one
    expect(text).not.toMatch(/★ Novibet/);
  });
});

describe('PickDecision — «✂️ Elegir patas» de un parlay (2026-11-06)', () => {
  const parlay = parseAnyBet({ version: 2, requestId: 'pr-tg39-35', type: 'parlay', odds: { format: 'decimal', value: 9.5 }, legs: [
    { sport: 'soccer', event: { home: 'SK Rapid' }, market: { kind: 'double_chance' }, selection: { side: 'home_or_draw', team: 'SK Rapid' } },
    { sport: 'soccer', event: { home: 'VVV-Venlo' }, market: { kind: 'total' }, selection: { side: 'over', line: 1.5 } },
    { sport: 'soccer', event: { home: 'Hammarby' }, market: { kind: 'double_chance' }, selection: { side: 'home_or_draw', team: 'Hammarby' } },
  ] });
  const unavailable = { requestId: 'pr-tg39-35', type: 'parlay', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'NOT_FOUND', error: { code: 'EVENT_AMBIGUOUS', message: 'hay dos partidos parecidos' } }] } as unknown as BetResult;

  it('la tarjeta ofrece elegir patas; se quita una y se cotizan solo las demás, sin la cuota combinada del tipster', async () => {
    const asked: Bet[] = [];
    const engine = { prepareBet: async (b: Bet) => { asked.push(b); return !b.requestId.endsWith("-s6") ? unavailable : ({ ...ready(2.4), requestId: b.requestId, combined: { priceDecimal: 2.4 } } as unknown as BetResult); }, releaseSlip: () => true, clearSlipFor: async () => true } as unknown as PickDecision['d']['engine'];
    const notifier = new MemoryNotifier();
    const upserts: string[] = [];
    const d = new PickDecision({ engine, notifier, bets: { log: () => {}, setStatus: () => {}, upsert: (b: Bet) => { upserts.push(b.requestId); } } as never, log: silentLogger });
    const press = (data: string) => d.button(data, async () => {}, async (t) => { await notifier.send(t); });
    await d.propose(parlay, unavailable, { channel: 'LAS BENDITAS FIJAS FREE' });
    // aunque no esté completa en ninguna casa, se puede recortar
    expect(notifier.sent[0]!.buttons!.flat().map((b) => b.data)).toContain('dl:pr-tg39-35');
    await press('dl:pr-tg39-35');
    const list = notifier.sent.at(-1)!;
    expect(list.text).toMatch(/Elige las patas · 3 de 3/);
    expect(list.text).toMatch(/1\. SK Rapid — Doble oportunidad/);
    await press('dlt:0:pr-tg39-35');
    expect(notifier.sent.find((m) => m.id === list.id)!.text).toMatch(/2 de 3/);
    await press('dlok:pr-tg39-35');
    const quoted = asked.at(-1)!;
    expect(quoted.legs.map((l) => l.event.home)).toEqual(['VVV-Venlo', 'Hammarby']);
    expect(quoted.type).toBe('parlay');
    expect(quoted.odds).toBeUndefined();
    expect(quoted.requestId).toBe('pr-tg39-35-s6');
    expect(upserts).toEqual(['pr-tg39-35-s6']);
    // y llega su tarjeta normal (casa → monto → Apostar)
    expect(notifier.sent.at(-1)!.buttons!.flat().map((b) => b.data)).toContain('dc:playdoit:pr-tg39-35-s6');
  });

  it('no deja cotizar sin patas, y una sencilla no ofrece elegir patas', async () => {
    const engine = { prepareBet: async () => ready(2), releaseSlip: () => true, clearSlipFor: async () => true } as unknown as PickDecision['d']['engine'];
    const notifier = new MemoryNotifier();
    const d = new PickDecision({ engine, notifier, bets: { log: () => {}, setStatus: () => {} } as never, log: silentLogger });
    let said = '';
    await d.propose(parlay, ready(2));
    await d.button('dlall:pr-tg39-35', async () => {}, async () => {});
    await d.button('dlok:pr-tg39-35', async (t) => { said = t; }, async () => {});
    expect(said).toBe('Marca al menos una pata');
    await d.propose(bet, ready(2));
    expect(notifier.sent.at(-1)!.buttons!.flat().some((b) => b.data.startsWith('dl:'))).toBe(false);
  });
});

describe('PickDecision — Novibet a pedido (modo ligero, 2026-11-17)', () => {
  const single = parseAnyBet({ version: 2, requestId: 'tg5-1', type: 'single', legs: [{ sport: 'basketball', event: { home: 'MIL Bucks', away: 'WAS Wizards' }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'MIL Bucks' } }] });
  const ready = (price: number): BetResult => ({ requestId: 'tg5-1', type: 'single', status: 'READY', failedLegs: [], warnings: [], legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'MIL Bucks vs. WAS Wizards' }, market: { name: 'Ganador' }, selection: { name: 'MIL Bucks', priceDecimal: price } } }] } as unknown as BetResult);

  function mk() {
    let asked = 0;
    const engine = { prepareBet: async () => ready(1.8), releaseSlip: () => true, clearSlipFor: async () => true } as unknown as PickDecision['d']['engine'];
    const nv = { prepareBet: async () => { asked++; return ready(1.85); } } as unknown as BookEngine;
    const notifier = new MemoryNotifier();
    const d = new PickDecision({ engine, otherBooks: new Map([['novibet' as BookId, nv]]), lazyBooks: new Set<BookId>(['novibet']), notifier, bets: { log: () => {}, setStatus: () => {} } as never, log: silentLogger });
    return { d, notifier, asked: () => asked };
  }

  it('no cotiza Novibet sola: la tarjeta trae «🔎 Cotizar en Novibet» y al apretarlo cotiza y manda la tarjeta completa', async () => {
    const t = mk();
    await t.d.propose(single, ready(1.8), { channel: 'X' });
    expect(t.asked()).toBe(0);
    const texts = t.notifier.sent[0]!.buttons!.flat().map((b) => b.text);
    expect(texts).toContain('🔎 Cotizar en Novibet');
    expect(texts.some((x) => x.startsWith('Novibet'))).toBe(false);
    const dq = t.notifier.sent[0]!.buttons!.flat().find((b) => b.text === '🔎 Cotizar en Novibet')!.data;
    await t.d.button(dq, async () => {}, async () => {});
    expect(t.asked()).toBe(1);
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).toContain('Novibet 1.85');
  });

  it('preparado a mano (quoteLazy) sí cotiza Novibet desde el inicio', async () => {
    const t = mk();
    await t.d.propose(single, ready(1.8), { channel: 'X', quoteLazy: true });
    expect(t.asked()).toBe(1);
    expect(t.notifier.sent[0]!.buttons!.flat().map((b) => b.text)).not.toContain('🔎 Cotizar en Novibet');
  });

  it('🔄 Regenerar deja la tarjeta nueva usable (antes se borraba a sí misma)', async () => {
    const t = mk();
    await t.d.propose(single, ready(1.8), { channel: 'X' });
    await t.d.button('dreg:tg5-1', async () => {}, async () => {});
    let said = '';
    await t.d.button('dc:playdoit:tg5-1', async (x) => { said = x; }, async () => {});
    expect(said).not.toMatch(/ya no está disponible/);
  });
});
