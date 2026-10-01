import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { outcomeTypeId, parseSpecifiers, toEventDetails, toIndexedEvent, MARKET_ALIASES } from '../../src/books/ivibet/convert.js';
import { IvibetEngine } from '../../src/books/ivibet/engine.js';
import type { IvibetCategory, IvibetCompetitor, IvibetEvent, IvibetFeed, IvibetLeague, IvibetMarket } from '../../src/books/ivibet/feed.js';
import { parseAnyBet } from '../../src/model/bet.js';

/** Real payloads (trimmed) captured 2026-10-01 from platform.ivibettnow.com — tools/debug/ivibet-validate.ts checked them against Playdoit. */
interface Fx { event: IvibetEvent; competitors: IvibetCompetitor[]; league: IvibetLeague; category: IvibetCategory; markets: IvibetMarket[] }
const FX = JSON.parse(fs.readFileSync(new URL('../fixtures/ivibet/events-2026-10-01.json', import.meta.url), 'utf8')) as Record<'soccer' | 'basketball' | 'tennis', Fx>;
const NOW = Date.parse('2026-10-01T12:00:00Z');

/** The raw Ivibet price of one outcome, straight from the fixture (what the engine must return). */
function raw(sport: keyof typeof FX, vendorMarketId: number, specifiers: string | null, outcome: number): number {
  const m = FX[sport].markets.find((x) => Number(x.vendorMarketId) === vendorMarketId && (x.specifiers ?? null) === specifiers);
  const o = m?.outcomes.find((x) => Number(x.vendorOutcomeId ?? x.id) === outcome);
  if (!o) throw new Error(`fixture has no v${vendorMarketId} ${specifiers} #${outcome}`);
  return o.odds;
}

function fakeFeed(): IvibetFeed {
  const bySport = (s: string) => (FX as Record<string, Fx>)[s];
  return {
    upcoming: async (sport: string) => {
      const f = bySport(sport);
      return { items: f ? [f.event] : [], competitors: f?.competitors ?? [], leagues: f ? [f.league] : [], categories: f ? [f.category] : [], odds: {}, page: 1, lastPage: 1, totalCount: f ? 1 : 0 };
    },
    eventOdds: async (ev: { id: number }) => {
      const f = Object.values(FX).find((x) => typeof x === 'object' && x.event?.id === ev.id)!;
      return { event: f.event, markets: f.markets, competitors: f.competitors };
    },
  } as unknown as IvibetFeed;
}

const engine = () => new IvibetEngine({ feed: fakeFeed(), client: { getAllMarkets: async () => [] }, refreshMs: 0, now: () => NOW });
const leg = (sport: string, home: string, away: string, market: Record<string, unknown>, selection: Record<string, unknown>) => ({ sport, event: { home, away }, market: { period: 'full_game', ...market }, selection });
const bet = (l: ReturnType<typeof leg>) => parseAnyBet({ version: 2, requestId: 'iv-test', type: 'single', legs: [l] });
const price = async (e: IvibetEngine, l: ReturnType<typeof leg>) => {
  const r = await e.prepareBet(bet(l), { dryRun: true });
  return { r, p: r.legs[0]?.resolved?.selection.priceDecimal };
};

describe('ivibet → Altenar-shaped conversion', () => {
  it('maps UOF two-way winners (4/5) to home/away (1/3) and leaves every other outcome id alone', () => {
    expect(outcomeTypeId(4, [4, 5])).toBe(1);
    expect(outcomeTypeId(5, [4, 5])).toBe(3);
    for (const [id, sib] of [[1, [1, 2, 3]], [12, [12, 13]], [74, [74, 76]], [1714, [1714, 1715]], [9, [9, 10, 11]]] as const) expect(outcomeTypeId(id, [...sib])).toBe(id);
  });

  it('parses specifiers and keeps Ivibet-only asian ids behind the UOF ones', () => {
    expect(parseSpecifiers('quarternr=1|total=40.5')).toEqual({ quarternr: '1', total: '40.5' });
    expect(MARKET_ALIASES).toEqual({ 10015: 16, 10007: 18 });
  });

  it('writes lines the way MarketResolver reads them (sv from the home side, names from the selection side, period in the name)', () => {
    const f = FX.soccer;
    const names = { competitors: new Map(f.competitors.map((c) => [c.id, c])), leagues: new Map([[f.league.id, f.league]]), categories: new Map([[f.category.id, f.category]]) };
    const ev = toIndexedEvent(f.event, 'soccer', names, NOW)!;
    expect(ev.name).toBe('Dinamarca vs. Portugal');
    const d = toEventDetails(ev, f.markets);
    const total25 = d.markets.find((m) => m.typeId === 18 && m.sv === '2.5')!;
    expect(total25.desktopOddIds.map((id) => d.odds.find((o) => o.id === id)!.name)).toEqual(expect.arrayContaining(['Más de 2.5', 'Menos de 2.5']));
    const hcp = d.markets.find((m) => m.typeId === 16 && m.sv === '-1')!;
    expect(hcp.desktopOddIds.map((id) => d.odds.find((o) => o.id === id)!.name)).toEqual(['Dinamarca (-1)', 'Portugal (+1)']);
    expect(d.ivibetRefs[hcp.desktopOddIds[1] as number]).toMatchObject({ vendorMarketId: 16, specifiers: 'hcp=-1', outcomeId: 1715 });

    const b = FX.basketball;
    const bev = toIndexedEvent(b.event, 'basketball', { competitors: new Map(b.competitors.map((c) => [c.id, c])), leagues: new Map(), categories: new Map() }, NOW)!;
    const q = toEventDetails(bev, b.markets, new Map(), 'basketball').markets.find((m) => m.typeId === 236)!;
    expect(q.name).toMatch(/^\dº cuarto/);
    expect(q.sv).toMatch(/^\d+(\.\d+)?\|\d$/);
    const t = FX.tennis;
    const tev = toIndexedEvent(t.event, 'tennis', { competitors: new Map(t.competitors.map((c) => [c.id, c])), leagues: new Map(), categories: new Map() }, NOW)!;
    const s = toEventDetails(tev, t.markets, new Map(), 'tennis').markets.find((m) => m.typeId === 204)!;
    expect(s.name).toMatch(/^\dº set/);
    expect(s.sv).toMatch(/^\d\|\d+(\.\d+)?$/); // tennis: set|line, as Altenar
  });
});

describe('IvibetEngine (REST, dryRun) — same pick, same meaning as Playdoit', () => {
  it('resolves soccer markets to the exact Ivibet outcome', async () => {
    const e = engine();
    const cases: Array<[ReturnType<typeof leg>, number]> = [
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'total' }, { side: 'over', line: 2.5 }), raw('soccer', 18, 'total=2.5', 12)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'match_result' }, { side: 'away', team: 'Portugal' }), raw('soccer', 1, null, 3)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'double_chance' }, { side: 'home_or_draw' }), raw('soccer', 10, null, 9)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'draw_no_bet' }, { side: 'home' }), raw('soccer', 11, null, 4)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'btts' }, { side: 'no' }), raw('soccer', 29, null, 76)],
      // handicap: line from the selection's side; Ivibet's specifier is from the home side
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'handicap' }, { side: 'away', line: 1 }), raw('soccer', 16, 'hcp=-1', 1715)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'team_total', team: 'away' }, { side: 'over', line: 1.5 }), raw('soccer', 20, 'total=1.5', 12)],
      [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'total', period: 'first_half' }, { side: 'over', line: 0.5 }), raw('soccer', 68, 'total=0.5', 12)],
    ];
    for (const [l, want] of cases) {
      const { r, p } = await price(e, l);
      expect(r.status, JSON.stringify(l.market)).toBe('READY');
      expect(p, JSON.stringify(l)).toBe(want);
    }
  });

  it('handles the tip written the other way round (swapped teams) without flipping the selection', async () => {
    const { r, p } = await price(engine(), leg('soccer', 'Portugal', 'Dinamarca', { kind: 'match_result' }, { side: 'home', team: 'Portugal' }));
    expect(r.status).toBe('READY');
    expect(p).toBe(raw('soccer', 1, null, 3)); // Portugal is the away side in Ivibet
  });

  it('resolves basketball and tennis two-way markets, quarters and sets', async () => {
    const e = engine();
    expect((await price(e, leg('basketball', 'Crvena Zvezda', 'Anadolu Efes', { kind: 'moneyline' }, { side: 'home' }))).p).toBe(raw('basketball', 219, null, 4));
    const q1 = FX.basketball.markets.find((m) => Number(m.vendorMarketId) === 236 && /quarternr=1\|/.test(m.specifiers ?? ''))!;
    const line = Number(/total=([\d.]+)/.exec(q1.specifiers!)![1]);
    expect((await price(e, leg('basketball', 'Crvena Zvezda', 'Anadolu Efes', { kind: 'total', period: 'q1' }, { side: 'over', line }))).p).toBe(raw('basketball', 236, q1.specifiers, 12));
    expect((await price(e, leg('tennis', 'Aidan Mayo', 'Colton Smith', { kind: 'moneyline' }, { side: 'away' }))).p).toBe(raw('tennis', 186, null, 5));
  });

  it('reports what is NOT offered instead of guessing, and never touches a cupón', async () => {
    const e = engine();
    const line = await e.prepareBet(bet(leg('soccer', 'Dinamarca', 'Portugal', { kind: 'total' }, { side: 'over', line: 13.5 })), { dryRun: true });
    expect(line.status).toBe('UNAVAILABLE');
    expect(line.legs[0]?.availability?.reason).toBe('LINE_NOT_OFFERED');
    const team = await e.prepareBet(bet(leg('soccer', 'Real Madrid', 'Barcelona', { kind: 'match_result' }, { side: 'home' })), { dryRun: true });
    expect(team.legs[0]?.status).toBe('NOT_FOUND');
    const real = await e.prepareBet(bet(leg('soccer', 'Dinamarca', 'Portugal', { kind: 'total' }, { side: 'over', line: 2.5 })));
    expect(real.status).toBe('FAILED');
    expect(real.error?.message).toMatch(/solo lectura/);
  });

  it('prices a parlay as the product of its legs', async () => {
    const b = parseAnyBet({ version: 2, requestId: 'iv-parlay', type: 'parlay', legs: [leg('soccer', 'Dinamarca', 'Portugal', { kind: 'total' }, { side: 'over', line: 2.5 }), leg('tennis', 'Aidan Mayo', 'Colton Smith', { kind: 'moneyline' }, { side: 'away' })] });
    const r = await engine().prepareBet(b, { dryRun: true });
    expect(r.status).toBe('READY');
    expect(r.combined?.priceDecimal).toBeCloseTo(raw('soccer', 18, 'total=2.5', 12) * raw('tennis', 186, null, 5), 3);
  });
});
