import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMarkets, subGameContext, toEventDetails, toIndexedEvent } from '../../src/books/onexbet/convert.js';
import { onexInfoOf, OneXBetEngine } from '../../src/books/onexbet/engine.js';
import { columns, eventUrl, OneXBetFeed, query, type OneXEvent, type OneXGameEvents, type OneXGroup, type UpcomingOptions } from '../../src/books/onexbet/feed.js';

const dir = path.join(__dirname, '../fixtures/onexbet');
const events = JSON.parse(fs.readFileSync(path.join(dir, 'league-2306111.json'), 'utf8')) as OneXEvent[];
const game = JSON.parse(fs.readFileSync(path.join(dir, 'game-756849632.json'), 'utf8')) as OneXGameEvents;
const puebla = events[0]!;
const group = (id: number) => game.eventGroups.find((g) => g.groupId === id)!;
const price = (g: OneXGroup, type: number, parameter?: number) => g.events.flat().find((o) => o.type === type && (parameter === undefined || (o.parameter ?? 0) === parameter))!.cf;
/** Two hours before kick-off, so the event is "upcoming" for the resolvers. */
const NOW = puebla.startTs * 1000 - 2 * 3600_000;

function fakeFeed() {
  const calls: Array<{ sportId: number; o: UpcomingOptions }> = [];
  const feed = {
    upcoming: async (sportId: number, o: UpcomingOptions = {}) => { calls.push({ sportId, o }); return events; },
    eventMarkets: async () => game,
  } as unknown as OneXBetFeed;
  return { feed, calls };
}
const bet = (over: Record<string, unknown>) => ({ version: 1, requestId: 'x', sport: 'soccer', event: { home: 'Puebla', away: 'Leon' }, odds: { format: 'decimal', value: 1.8 }, stake: { amount: 10 }, ...over });

describe('1xBet feed client', () => {
  it('sorts the query alphabetically (the feed rejects any other order) and builds the market columns', () => {
    expect(query({ ref: 235, cfView: 2, selectedMs: '1.1', count: 50, gr: 669, grMode: 4, fcountry: 120, lng: 'mx' })).toBe('cfView=2&count=50&fcountry=120&gr=669&grMode=4&lng=mx&ref=235&selectedMs=1.1');
    expect(query({ marketType: 1, gameId: 9, countEvents: 250, cfView: 2 })).toBe('cfView=2&countEvents=250&gameId=9&marketType=1');
    expect(columns(3)).toBe('1.3,2.3,3.3,4.3,5.3,6.3,7.3,8.3,9.3,10.3');
    expect(columns(1, 2306111).split(',')[0]).toBe('1.1.2306111');
  });

  it('requests with the site constants, GET only, and turns failures into typed errors', async () => {
    const urls: string[] = [];
    const feed = new OneXBetFeed({ fetchImpl: (async (u: string, init?: RequestInit) => { urls.push(u); expect(init?.method).toBe('GET'); return new Response('[]', { status: 200 }); }) as typeof fetch });
    await feed.eventMarkets(756849632);
    expect(urls[0]).toBe('https://1-x.mx/service-api/main-line-feed/v3/gameEvents?cfView=2&countEvents=1200&fcountry=120&gameId=756849632&gr=669&grMode=4&lng=mx&marketType=1&ref=235');
    const bad = new OneXBetFeed({ fetchImpl: (async () => new Response('x', { status: 400 })) as typeof fetch, sleep: async () => {} });
    await expect(bad.eventMarkets(1)).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('400') });
    const down = new OneXBetFeed({ fetchImpl: (async () => { throw new Error('boom'); }) as typeof fetch, sleep: async () => {} });
    await expect(down.topGames(1)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('reads football leagues (subLigas) and flat leagues of other sports, then crawls them politely, skipping a failing league', async () => {
    const menu = [{ sports: [{ id: 1, ligas: [{ subLigas: [{ id: 10, name: 'A', gamesCount: 2 }, { id: 11, name: 'B', gamesCount: 0 }, { id: 12, name: 'C', gamesCount: 1 }] }] }, { id: 3, ligas: [{ id: 99, name: 'NBA', gamesCount: 5 }] }] }];
    const asked: string[] = [];
    let active = 0;
    let peak = 0;
    const fetchImpl = (async (u: string) => {
      asked.push(u);
      if (u.includes('leftMenuSports')) return new Response(JSON.stringify(menu), { status: 200 });
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (u.includes('.1.12')) return new Response('nope', { status: 404 }); // not retried
      return new Response(JSON.stringify([{ id: u.includes('.1.10') ? 1 : 2 }]), { status: 200 });
    }) as typeof fetch;
    const feed = new OneXBetFeed({ fetchImpl, concurrency: 2, delayMs: 0, sleep: async () => {} });
    expect((await feed.leagues(1)).map((l) => l.id)).toEqual([10, 12]);
    expect((await feed.leagues(3)).map((l) => l.id)).toEqual([99]);
    const skipped: number[] = [];
    const got = await feed.upcoming(1, { onError: (l) => skipped.push(l.id) });
    expect(got.map((e) => e.id)).toEqual([1]);
    expect(skipped).toEqual([12]);
    expect(peak).toBeLessThanOrEqual(2);
    asked.length = 0;
    await feed.upcoming(1, { only: new Set([10]) });
    expect(asked.filter((u) => !u.includes('leftMenuSports'))).toHaveLength(1);
    asked.length = 0;
    await feed.upcoming(1, { filter: (l) => l.name === 'C' });
    expect(asked.filter((u) => !u.includes('leftMenuSports') && u.includes('.1.12'))).toHaveLength(1);
  });

  it('links to the event page by league id and event id', () => {
    expect(eventUrl('soccer', puebla)).toBe('https://1-x.mx/mx/line/football/2306111-mexico-liga-mx/756849632-puebla-leon');
  });
});

describe('1xBet markets → resolver shapes', () => {
  const markets = buildMarkets('soccer', game.eventGroups);
  const find = (typeId: number, sv?: string) => markets.find((m) => m.typeId === typeId && m.sv === sv)!;

  it('1X2, double chance and BTTS keep the feed prices under the catalog selection ids', () => {
    const g1 = group(1);
    expect(find(1).odds.map((o) => [o.typeId, o.cf])).toEqual([[1, price(g1, 1)], [2, price(g1, 2)], [3, price(g1, 3)]]);
    expect(find(10).odds.map((o) => o.typeId)).toEqual([9, 10, 11]);
    expect(find(29).odds.map((o) => [o.typeId, o.cf])).toEqual([[74, price(group(19), 180)], [76, price(group(19), 181)]]);
  });

  it('double chance is the price implied by the 1X2 (sanity check of the group/type table)', () => {
    const [w1, x, w2] = [1, 2, 3].map((t) => price(group(1), t));
    const imp = (...c: number[]) => 1 / c.reduce((s, v) => s + 1 / v, 0);
    const [dc1x, dc12, dcx2] = find(10).odds.map((o) => o.cf);
    expect(dc1x).toBeCloseTo(imp(w1!, x!), 1);
    expect(dc12).toBeCloseTo(imp(w1!, w2!), 1);
    expect(dcx2).toBeCloseTo(imp(x!, w2!), 1);
  });

  it('totals: one market per line with over/under', () => {
    const t = find(18, '2.5');
    expect(t.odds).toEqual([{ typeId: 12, cf: price(group(17), 9, 2.5), ref: { groupId: 17, type: 9, parameter: 2.5 } }, { typeId: 13, cf: price(group(17), 10, 2.5), ref: { groupId: 17, type: 10, parameter: 2.5 } }]);
    expect(markets.filter((m) => m.typeId === 18).length).toBeGreaterThan(3);
  });

  it('handicap: T7 (home) pairs with T8 (away, opposite line) under the home line', () => {
    const h = find(16, '-1.5');
    expect(h.odds.map((o) => [o.typeId, o.cf])).toEqual([[1714, price(group(2), 7, -1.5)], [1715, price(group(2), 8, 1.5)]]);
    expect(find(16, '0').odds).toHaveLength(2);
  });

  it('team totals map home to 19 and away to 20; unsupported groups and sports are dropped', () => {
    expect(find(19, markets.find((m) => m.typeId === 19)!.sv).odds).toHaveLength(2);
    expect(markets.some((m) => m.typeId === 20)).toBe(true);
    expect(buildMarkets('tennis', [{ groupId: 8, events: [[{ type: 4, cf: 1.5 }]] }, { groupId: 1, events: [[{ type: 1, cf: 1.4 }], [{ type: 3, cf: 3 }]] }]).map((m) => m.typeId)).toEqual([186]);
    expect(buildMarkets('basketball', [{ groupId: 101, events: [[{ type: 401, cf: 2 }], [{ type: 402, cf: 1.8 }]] }])[0]).toMatchObject({ typeId: 219, odds: [{ typeId: 1 }, { typeId: 3 }] });
  });
});

describe('1xBet sub-games: halves and corners', () => {
  const sub = (name: string) => game.subGamesForMainGame!.find((s) => s.subGameName === name)!;
  const subPrice = (name: string, gid: number, type: number, parameter?: number) => price(sub(name).eventGroups.find((g) => g.groupId === gid)!, type, parameter);

  it('reads the sub-game by its explicit name, never by guessing', () => {
    expect(subGameContext({ period: 1, subGameName: '1.ª mitad' })).toEqual({ period: 'h1' });
    expect(subGameContext({ period: 2, subGameName: '2.ª mitad' })).toEqual({ period: 'h2' });
    expect(subGameContext({ subGameName: 'Tirnos de esquina' })).toEqual({ period: 'full', corners: true });
    expect(subGameContext({ period: 1, subGameName: 'Tirnos de esquina. 1.ª mitad' })).toEqual({ period: 'h1', corners: true });
    expect(subGameContext({ subGameName: 'Estadísticas de los jugadores' })).toBeUndefined();
    expect(subGameContext({ period: 1, subGameName: 'Primeros en ocurrir' })).toBeUndefined();
  });

  it('the same groups map to the half-time type ids inside a half', () => {
    const h1 = buildMarkets('soccer', sub('1.ª mitad').eventGroups, { period: 'h1' });
    for (const t of [60, 63, 75, 68, 66, 69, 70]) expect(h1.map((m) => m.typeId), `type ${t}`).toContain(t);
    const h2 = buildMarkets('soccer', sub('2.ª mitad').eventGroups, { period: 'h2' });
    for (const t of [83, 85, 95, 90, 88, 91, 92]) expect(h2.map((m) => m.typeId), `type ${t}`).toContain(t);
    expect(buildMarkets('basketball', sub('1.ª mitad').eventGroups, { period: 'h1' })).toEqual([]);
  });

  it('corner totals come only from G17 of the corners sub-games (full match 166, first half 177)', () => {
    const c = buildMarkets('soccer', sub('Tirnos de esquina').eventGroups, { period: 'full', corners: true });
    expect(c.every((m) => m.typeId === 166)).toBe(true);
    expect(c.find((m) => m.sv === '9.5')!.odds[0]!.cf).toBe(subPrice('Tirnos de esquina', 17, 9, 9.5));
    expect(buildMarkets('soccer', sub('Tirnos de esquina. 1.ª mitad').eventGroups, { period: 'h1', corners: true })[0]!.typeId).toBe(177);
    expect(buildMarkets('soccer', sub('Tirnos de esquina').eventGroups, { period: 'h2', corners: true })).toEqual([]);
  });

  it('toEventDetails joins the main game and the named sub-games and ignores the rest', () => {
    const d = toEventDetails(toIndexedEvent(puebla, 'soccer', NOW)!, game, 'soccer');
    const ids = new Set(d.markets.map((m) => m.typeId));
    for (const t of [1, 18, 60, 68, 83, 90, 166, 177]) expect(ids.has(t), `type ${t}`).toBe(true);
    expect(d.odds.length).toBeGreaterThan(80);
  });

  it('the engine resolves a first-half total and a corners total with their own prices', async () => {
    const f = fakeFeed();
    const e = new OneXBetEngine({ feed: f.feed, warmSports: [], refreshMs: 0, now: () => NOW });
    const priceOf = async (b: Record<string, unknown>) => (await e.prepareBet(b, { dryRun: true })).legs[0]!.resolved?.selection.priceDecimal;
    expect(await priceOf(bet({ market: { kind: 'total', period: 'first_half' }, selection: { side: 'over', line: 0.5 } }))).toBe(subPrice('1.ª mitad', 17, 9, 0.5));
    expect(await priceOf(bet({ market: { kind: 'btts', period: 'first_half' }, selection: { side: 'yes' } }))).toBe(subPrice('1.ª mitad', 19, 180));
    expect(await priceOf(bet({ market: { kind: 'corners_total' }, selection: { side: 'over', line: 9.5 } }))).toBe(subPrice('Tirnos de esquina', 17, 9, 9.5));
  });
});

describe('OneXBetEngine (draft only)', () => {
  const engine = () => { const f = fakeFeed(); return { ...f, engine: new OneXBetEngine({ feed: f.feed, warmSports: [], refreshMs: 0, now: () => NOW }) }; };

  it('resolves a total to the right event, market, selection, price and page link', async () => {
    const { engine: e } = engine();
    const r = await e.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(r.status).toBe('READY');
    const x = r.legs[0]!.resolved!;
    expect(x.event.name).toBe('Puebla vs. Leon');
    expect(x.market.name).toBe('Total');
    expect(x.selection).toMatchObject({ name: 'Más de 2.5', priceDecimal: price(group(17), 9, 2.5) });
    expect(onexInfoOf(r)[0]).toMatchObject({ ref: { gameId: 756849632, groupId: 17, type: 9, parameter: 2.5 }, url: 'https://1-x.mx/mx/line/football/2306111-mexico-liga-mx/756849632-puebla-leon' });
  });

  it('resolves 1X2, BTTS, double chance and a handicap from the same event', async () => {
    const { engine: e } = engine();
    const price1 = async (over: Record<string, unknown>) => (await e.prepareBet(bet(over), { dryRun: true })).legs[0]!.resolved?.selection.priceDecimal;
    expect(await price1({ market: { kind: 'match_result' }, selection: { side: 'away' } })).toBe(price(group(1), 3));
    expect(await price1({ market: { kind: 'btts' }, selection: { side: 'yes' } })).toBe(price(group(19), 180));
    expect(await price1({ market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } })).toBe(price(group(8), 4));
    expect(await price1({ market: { kind: 'handicap' }, selection: { side: 'home', line: -1.5 } })).toBe(price(group(2), 7, -1.5));
  });

  it('never places anything: a call without dryRun fails explicitly', async () => {
    const { engine: e } = engine();
    const r = await e.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }));
    expect(r.status).toBe('FAILED');
    expect(r.error?.message).toContain('borrador');
  });

  it('reports unsupported sports and unknown matches instead of guessing', async () => {
    const { engine: e } = engine();
    const hockey = await e.prepareBet(bet({ sport: 'ice_hockey', market: { kind: 'moneyline' }, selection: { side: 'home' } }), { dryRun: true });
    expect(hockey.legs[0]!.status).toBe('UNAVAILABLE');
    const none = await e.prepareBet(bet({ event: { home: 'Real Madrid', away: 'Barcelona' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(none.legs[0]!.status).not.toBe('RESOLVED');
  });

  it('after the first full crawl, refreshes only the leagues that had events in the window', async () => {
    const f = fakeFeed();
    let now = NOW;
    const e = new OneXBetEngine({ feed: f.feed, warmSports: [], refreshMs: 0, maxIndexAgeMs: 1000, fullRefreshMs: 3600_000, now: () => now });
    await e.ensure('soccer');
    now += 5000;
    await e.ensure('soccer'); // vencida pero reciente: responde ya y recarga por detrás
    await new Promise((r) => setTimeout(r, 0));
    now += 2 * 3600_000;
    await e.ensure('soccer');
    expect(f.calls.map((c) => (c.o.only ? [...c.o.only] : 'full'))).toEqual(['full', [2306111], 'full']);
  });
});
