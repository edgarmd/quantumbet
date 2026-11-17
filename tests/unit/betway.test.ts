import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BETWAY_ALLOW, BetwayClient, eventUrl, type BetwayDetails, type BetwayEvent } from '../../src/books/betway/client.js';
import { groupKey, hashId, toEventDetails, toIndexedEvent } from '../../src/books/betway/convert.js';
import { betwayInfoOf, BetwayEngine } from '../../src/books/betway/engine.js';
import { parseCName, type BetwaySport } from '../../src/books/betway/markets.js';
import { BookSafetyViolation, HttpTransport } from '../../src/books/kit/http.js';

const dir = path.join(__dirname, '../fixtures/betway');
const load = (n: string) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as BetwayDetails;
const soccer = load('event-soccer.json');
const ev = soccer.Event;
/** Two hours before kick-off, so the soccer event is "upcoming" for the resolvers. */
const NOW = ev.Milliseconds - 2 * 3600_000;

const outcome = (d: BetwayDetails, cname: string, pick: (name: string, tc: string | null) => boolean) => {
  const m = d.Markets.find((x) => x.MarketCName === cname)!;
  return d.Outcomes.find((o) => o.MarketId === m.Id && pick(o.BetName, o.TeamCName))!;
};
const details = (d: BetwayDetails, sport: BetwaySport) => toEventDetails(toIndexedEvent(d.Event, sport, NOW)!, d, sport);
const typeIds = (d: ReturnType<typeof details>) => d.markets.map((m) => m.typeId);
const namesOf = (d: ReturnType<typeof details>, typeId: number) => d.markets.filter((m) => m.typeId === typeId).flatMap((m) => d.odds.filter((o) => (m.desktopOddIds as number[]).includes(o.id)).map((o) => o.name));

describe('Betway MarketCName parsing', () => {
  const h = { HomeTeamCName: 'puebla', AwayTeamCName: 'club-leon' };
  it('splits period, team and core from the slug', () => {
    expect(parseCName('-1st-half-----total-goals---0-5', h)).toEqual({ period: 'h1', team: undefined, core: 'total-goals' });
    expect(parseCName('-puebla---total-goals---1-5', h)).toEqual({ period: 'full', team: 'home', core: 'total-goals' });
    expect(parseCName('-1st-half-----club-leon---total-goals---0-5', h)).toEqual({ period: 'h1', team: 'away', core: 'total-goals' });
    expect(parseCName('-handicap---3-way----3', h).core).toBe('handicap---3-way');
    expect(parseCName('win-draw-win-1up', h).core).toBe('win-draw-win-1up');
    expect(parseCName('both-teams-to-score', h)).toMatchObject({ period: 'full', core: 'both-teams-to-score' });
  });
});

describe('Betway soccer → catalog markets (same as Playdoit/Ivibet)', () => {
  const d = details(soccer, 'soccer');

  it('maps the catalog markets and drops variants it must not confuse', () => {
    const ids = typeIds(d);
    for (const t of [1, 10, 11, 29, 18, 68, 60, 63, 19, 20, 166, 14, 26, 45, 47, 35, 36, 33]) expect(ids, `type ${t}`).toContain(t);
    expect(ids.filter((t) => t === 1)).toHaveLength(1); // win-draw-win-1up is NOT the 1X2
    expect(d.markets.map((m) => m.name).join('|')).not.toMatch(/goalscorer|1er jugador|3 Formas Goles/i);
    expect(ids.filter((t) => t === 18).length).toBe(3); // lines 0.5, 2.5, 3.5
  });

  it('keeps prices and gives the names Playdoit shows', () => {
    const home = outcome(soccer, 'win-draw-win', (_n, tc) => tc === '1');
    const x12 = namesOf(d, 1);
    expect(x12).toEqual(['Puebla', 'Empate', 'Club León']);
    expect(d.odds.find((o) => o.name === 'Puebla' && o.typeId === 1)!.price).toBe(home.OddsDecimal);
    expect(namesOf(d, 10)).toEqual(['Puebla o empate', 'Puebla o Club León', 'empate o Club León']);
    const over = outcome(soccer, '-total-goals---2-5', (_n, tc) => tc === 'over');
    const t25 = d.markets.find((m) => m.typeId === 18 && m.sv === '2.5')!;
    expect(d.odds.find((o) => (t25.desktopOddIds as number[]).includes(o.id) && o.typeId === 12)).toMatchObject({ name: 'Más de 2.5', price: over.OddsDecimal });
    expect(namesOf(d, 29)).toEqual(['Sí', 'No']);
  });

  it('first half and team markets use their own type ids', () => {
    expect(d.markets.find((m) => m.typeId === 68)!.sv).toBe('0.5');
    expect(typeIds(d)).toContain(19);
    expect(d.markets.find((m) => m.typeId === 19)!.sv).toBe('1.5');
    expect(d.markets.find((m) => m.typeId === 20)!.sv).toBe('1.5');
  });

  it('3-way handicap is written home:away like UOF', () => {
    const names = namesOf(d, 14);
    expect(names.some((n) => /^Puebla \(1:0\)$/.test(n))).toBe(true);
    expect(names.some((n) => /^Puebla \(0:\d\)$/.test(n))).toBe(true);
    expect(names.some((n) => /^Empate \(/.test(n))).toBe(true);
  });

  it('value markets get the labels the resolver expects (and skip outcomes with no equivalent)', () => {
    expect(namesOf(d, 45)).toContain('1:0');
    expect(namesOf(d, 47)).toContain('Puebla/Empate');
    expect(namesOf(d, 35)).toContain('Club León y sí');
    expect(namesOf(d, 36)).toEqual(expect.arrayContaining(['Más de 2.5 y sí', 'Menos de 2.5 y no']));
  });

  it('every odd carries the betslip reference of its outcome, and suspension is honoured', () => {
    for (const o of d.odds) expect(d.betwayRefs[o.id]).toMatchObject({ eventId: ev.Id, outcomeId: expect.any(Number), marketId: expect.any(Number) });
    const over = outcome(soccer, '-total-goals---2-5', (_n, tc) => tc === 'over');
    const t25 = d.markets.find((m) => m.typeId === 18 && m.sv === '2.5')!;
    const oid = d.odds.find((o) => (t25.desktopOddIds as number[]).includes(o.id) && o.typeId === 12)!.id;
    expect(d.betwayRefs[oid]!.outcomeId).toBe(over.Id);
    const susp = JSON.parse(JSON.stringify(soccer)) as BetwayDetails;
    susp.Markets.find((m) => m.MarketCName === '-total-goals---2-5')!.IsSuspended = true;
    const ds = details(susp, 'soccer');
    const m25 = ds.markets.find((m) => m.typeId === 18 && m.sv === '2.5')!;
    expect(ds.odds.filter((o) => (m25.desktopOddIds as number[]).includes(o.id)).every((o) => o.oddStatus !== 0)).toBe(true);
  });
});

describe('Betway other sports', () => {
  it('basketball: moneyline, spread, total and team totals', () => {
    const d = details(load('event-basketball.json'), 'basketball');
    expect(typeIds(d)).toEqual(expect.arrayContaining([219, 223, 225, 227, 228]));
    expect(namesOf(d, 223).some((n) => /\(-3\.5\)/.test(n))).toBe(true);
    expect(d.markets.find((m) => m.typeId === 223)!.sv).toBe('-3.5');
    expect(typeIds(d)).not.toContain(1); // the 3-way "prórroga excluida" is not a catalog market
  });
  it('baseball: moneyline, run line, total and team totals', () => {
    const d = details(load('event-baseball.json'), 'baseball');
    expect(typeIds(d)).toEqual(expect.arrayContaining([251, 256, 258, 260, 261]));
    expect(typeIds(d)).not.toContain(1);
  });
  it('tennis: winner, game handicap, set handicap, total games and set winners', () => {
    const d = details(load('event-tennis.json'), 'tennis');
    expect(typeIds(d)).toEqual(expect.arrayContaining([186, 187, 188, 189, 202]));
    expect(d.markets.filter((m) => m.typeId === 202).map((m) => m.name).join('|')).toMatch(/1er Set/);
  });
  it('american football: moneyline, spread, total and team totals; band markets are not offered', () => {
    const d = details(load('event-nfl.json'), 'american_football');
    expect(typeIds(d)).toEqual(expect.arrayContaining([219, 223, 225, 227, 228]));
    expect(d.markets.length).toBe(typeIds(d).length);
  });
});

describe('Betway client', () => {
  const calls: Array<{ url: string; body?: Record<string, unknown>; method?: string }> = [];
  const resp = (u: string, body?: Record<string, unknown>): unknown => {
    if (u.endsWith('getTopGroups')) return { Groups: [{ SubCategoryCName: 'mexico', GroupCName: 'liga-mx', GroupName: 'Liga MX', FixturesCount: 3 }, { SubCategoryCName: 'x', GroupCName: 'empty', GroupName: 'Vacía', FixturesCount: 0 }] };
    if (u.endsWith('getGroup')) return { EventSummaries: [{ EventId: 1, StartTime: '2026-10-10T01:00:00' }, { EventId: 2, StartTime: '2026-10-10T03:00:00Z', IsOutright: true }] };
    if (u.endsWith('getEventsWithMultipleMarkets')) return { Events: ((body!.EventMarketSets as Array<{ EventIds: number[] }>)[0]!.EventIds).map((Id) => ({ Id })) };
    if (u.endsWith('getEventDetails')) return { Event: { Id: body!.EventId } };
    return {};
  };
  const client = () => {
    calls.length = 0;
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      calls.push({ url: u, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.includes('/calendar')) return new Response('x"order":[11,12,13]x"order":[13,14]x', { status: 200 });
      return new Response(JSON.stringify(resp(u, calls.at(-1)!.body)), { status: 200 });
    }) as typeof fetch;
    return new BetwayClient({ fetchImpl, delayMs: 0, uuid: () => 'uuid-1' });
  };

  it('sends the site constants and a correlation id in every body', async () => {
    const c = client();
    await c.topGroups('soccer');
    expect(calls[0]!.url).toBe('https://betway.mx/mx/api/sports/content/getTopGroups');
    expect(calls[0]!.body).toMatchObject({ BrandId: 3, LanguageId: 26, TerritoryId: 143, TerritoryCode: 'MX', ClientTypeId: 2, JurisdictionId: 7, ClientIntegratorId: 1, CorrelationId: 'uuid-1', CategoryCName: 'soccer', GroupLimit: 200 });
  });

  it('keeps leagues with fixtures, drops outrights, reads UTC start times with or without Z', async () => {
    const c = client();
    expect((await c.topGroups('soccer')).map((g) => g.GroupCName)).toEqual(['liga-mx']);
    expect(await c.groupEvents('soccer', { GroupCName: 'liga-mx', SubCategoryCName: 'mexico' })).toEqual([{ eventId: 1, startMs: Date.parse('2026-10-10T01:00:00Z') }]);
  });

  it('reads the calendar ids and batches event headers by 15', async () => {
    const c = client();
    expect(await c.calendarEventIds('soccer')).toEqual([11, 12, 13, 14]);
    calls.length = 0;
    const ids = Array.from({ length: 31 }, (_, i) => i + 1);
    expect((await c.events(ids)).length).toBe(31);
    expect(calls.map((x) => (x.body!.EventMarketSets as Array<{ EventIds: number[] }>)[0]!.EventIds.length)).toEqual([15, 15, 1]);
    expect((calls[0]!.body!.EventMarketSets as Array<{ IncludeAllMarkets: boolean }>)[0]!.IncludeAllMarkets).toBe(false);
  });

  it('can ONLY read: placing, login and betslip routes are refused by the allow-list', async () => {
    const t = new HttpTransport({ book: 'betway', allow: BETWAY_ALLOW, delayMs: 0 }, (async () => new Response('{}', { status: 200 })) as typeof fetch);
    for (const bad of ['/mx/api/betting/betedge/row/betfactory/api/generatebets', '/mx/api/betting/placebets', '/mx/services/api/Account/v3/LoginFromCookie', '/mx/api/sports/content/placeBet']) {
      await expect(t.post(`https://betway.mx${bad}`, {})).rejects.toBeInstanceOf(BookSafetyViolation);
    }
    await expect(t.post('https://betway.mx/mx/api/sports/content/getEventDetails', {})).resolves.toBeDefined();
    expect(eventUrl(17274628)).toBe('https://betway.mx/mx/es-mx/sports/event/17274628');
  });
});

describe('BetwayEngine (draft only)', () => {
  const light = (over: Partial<BetwayEvent> = {}): BetwayEvent => ({ ...(ev as BetwayEvent), ...over });
  const fakeClient = (extra: BetwayEvent[] = [], opts: { calendar?: number[] } = {}) => {
    const log: string[] = [];
    const all = [light(), ...extra];
    const client = {
      topGroups: async () => { log.push('topGroups'); return [{ SubCategoryCName: ev.SubCategoryCName, GroupCName: ev.GroupCName, GroupName: ev.GroupName, FixturesCount: 1 }]; },
      groupEvents: async (_c: string, g: { GroupCName: string }) => { log.push(`group:${g.GroupCName}`); return all.map((e) => ({ eventId: e.Id, startMs: e.Milliseconds })); },
      calendarEventIds: async () => { log.push('calendar'); return opts.calendar ?? []; },
      events: async (ids: number[]) => { log.push(`events:${ids.length}`); return all.filter((e) => ids.includes(e.Id)); },
      eventDetails: async (id: number) => { log.push(`details:${id}`); return soccer; },
    };
    return { client: client as never, log };
  };
  const bet = (over: Record<string, unknown>) => ({ version: 1, requestId: 'x', sport: 'soccer', event: { home: 'Puebla', away: 'Club León' }, odds: { format: 'decimal', value: 1.8 }, stake: { amount: 10 }, ...over });
  const engine = (extra: BetwayEvent[] = [], o: Record<string, unknown> = {}) => { const f = fakeClient(extra); return { ...f, engine: new BetwayEngine({ client: f.client, warmSports: [], refreshMs: 0, now: () => NOW, ...o }) }; };

  it('indexes only upcoming real matches of the right sport inside the window', async () => {
    const extras = [
      light({ Id: 2, IsLive: true }), light({ Id: 3, IsVirtual: true }), light({ Id: 4, CategoryCName: 'basketball' }), light({ Id: 5, IsOutright: true }),
      light({ Id: 6, Milliseconds: ev.Milliseconds + 10 * 86_400_000 }), light({ Id: 7, AwayTeamName: '' }), light({ Id: 8, Milliseconds: NOW - 6 * 3600_000 }),
    ];
    const { engine: e } = engine(extras);
    const idx = await e.ensure('soccer');
    expect(idx.events.map((x) => x.id)).toEqual([ev.Id]);
    expect(idx.events[0]!.sportId).toBeGreaterThan(0);
  });

  it('merges the calendar ids on full crawls only', async () => {
    const f = fakeClient([], { calendar: [ev.Id, 999] });
    const e = new BetwayEngine({ client: f.client, warmSports: [], refreshMs: 0, maxIndexAgeMs: 1000, fullRefreshMs: 3600_000, now: () => NOW });
    await e.ensure('soccer');
    expect(f.log).toEqual(['topGroups', 'group:liga-mx', 'calendar', 'events:2']);
  });

  it('refreshes lightly (only leagues that had events) between full crawls', async () => {
    const f = fakeClient();
    let now = NOW;
    const e = new BetwayEngine({ client: f.client, warmSports: [], refreshMs: 0, maxIndexAgeMs: 1000, fullRefreshMs: 3 * 3600_000, now: () => now });
    await e.ensure('soccer');
    f.log.length = 0;
    now += 5000;
    await e.ensure('soccer'); // vencida pero reciente: responde ya y recarga por detrás
    await new Promise((r) => setTimeout(r, 0));
    expect(f.log).toEqual(['topGroups', 'group:liga-mx', 'events:1']); // no calendar
    f.log.length = 0;
    now += 4 * 3600_000;
    await e.ensure('soccer');
    expect(f.log).toContain('calendar');
  });

  it('honours a league filter', async () => {
    const f = fakeClient();
    const e = new BetwayEngine({ client: f.client, warmSports: [], refreshMs: 0, now: () => NOW, leagueFilter: (g) => g.GroupName === 'Otra' });
    expect((await e.ensure('soccer')).events).toHaveLength(0);
    expect(f.log).not.toContain('calendar');
  });

  it('resolves picks to event, market, selection, price, reference and page link', async () => {
    const { engine: e } = engine();
    const r = await e.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }), { dryRun: true });
    expect(r.status).toBe('READY');
    const over = outcome(soccer, '-total-goals---2-5', (_n, tc) => tc === 'over');
    expect(r.legs[0]!.resolved!.selection).toMatchObject({ name: 'Más de 2.5', priceDecimal: over.OddsDecimal });
    expect(betwayInfoOf(r)[0]).toMatchObject({ ref: { eventId: ev.Id, outcomeId: over.Id, marketCName: '-total-goals---2-5' }, url: `https://betway.mx/mx/es-mx/sports/event/${ev.Id}` });
  });

  it('resolves first-half, team and value markets', async () => {
    const { engine: e } = engine();
    const price = async (b: Record<string, unknown>) => (await e.prepareBet(b, { dryRun: true })).legs[0]!.resolved?.selection.priceDecimal;
    const h1 = outcome(soccer, '-1st-half-----total-goals---0-5', (_n, tc) => tc === 'over');
    expect(await price(bet({ market: { kind: 'total', period: 'first_half' }, selection: { side: 'over', line: 0.5 } }))).toBe(h1.OddsDecimal);
    const tt = outcome(soccer, '-puebla---total-goals---1-5', (_n, tc) => tc === 'over');
    expect(await price(bet({ market: { kind: 'team_total' }, selection: { side: 'over', line: 1.5, team: 'Puebla' } }))).toBe(tt.OddsDecimal);
    const draw = outcome(soccer, 'double-chance', (_n, tc) => tc === '1x');
    expect(await price(bet({ market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } }))).toBe(draw.OddsDecimal);
    const valueBet = (kind: string, value: string, line?: number) => { const b = parseAny(bet({ market: { kind }, selection: { side: 'yes', ...(line ? { line } : {}) } })); b.legs[0]!.selection.value = value; return b; };
    expect(await price(valueBet('correct_score', '1-0'))).toBe(outcome(soccer, 'correct-score', (n) => n === '1-0').OddsDecimal);
    expect(await price(valueBet('ht_ft', 'home/draw'))).toBe(outcome(soccer, 'half-time---full-time', (n) => n === 'Puebla - Empate').OddsDecimal);
  });

  it('never places anything and reports unsupported sports', async () => {
    const { engine: e } = engine();
    const placed = await e.prepareBet(bet({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }));
    expect(placed.status).toBe('FAILED');
    expect(placed.error?.message).toContain('borrador');
    const hockey = await e.prepareBet(bet({ sport: 'ice_hockey', market: { kind: 'moneyline' }, selection: { side: 'home' } }), { dryRun: true });
    expect(hockey.legs[0]!.status).toBe('UNAVAILABLE');
  });

  it('hashId is stable and groupKey joins sub-category and league', () => {
    expect(hashId('mexico/liga-mx')).toBe(hashId('mexico/liga-mx'));
    expect(hashId('a')).not.toBe(hashId('b'));
    expect(groupKey({ SubCategoryCName: 'mexico', GroupCName: 'liga-mx' })).toBe('mexico/liga-mx');
  });
});

import { parseAnyBet as parseAny } from '../../src/model/bet.js';
