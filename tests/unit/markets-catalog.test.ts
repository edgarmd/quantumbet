import { describe, expect, it } from 'vitest';
import { CATALOG, marketSpec, specsFor } from '../../src/markets/catalog/index.js';
import { playerSimilarity, playerFromOddName } from '../../src/markets/player.js';
import { MARKET_KINDS, SPORTS } from '../../src/model/market.js';
import { LegSchema, legIssues, type LegInput } from '../../src/model/bet.js';
import { MarketResolver } from '../../src/resolver/market-resolver.js';
import { FixtureClient, LISTINGS, DETAILS, MARKET_DETAILS, MARKET_LISTINGS, buildIndex } from '../helpers/fixtures.js';

const client = new FixtureClient([...LISTINGS, ...MARKET_LISTINGS], [...DETAILS, ...MARKET_DETAILS]);
const index = buildIndex([...LISTINGS, ...MARKET_LISTINGS]);
const resolver = new MarketResolver(client.asClient(), { detailsTtlMs: 60_000 });

const ITA_BEL = 16295491;
const BJK_VAL = 17234195;
const TAB_MAN = 17828140;

const leg = (l: Partial<LegInput> & Pick<LegInput, 'sport' | 'market' | 'selection'>) => LegSchema.parse({ event: { participants: ['x'] }, ...l });
const resolve = (eventId: number, l: Parameters<typeof leg>[0]) => resolver.resolve(leg(l), index.get(eventId)!, 'direct');

describe('market catalog', () => {
  it('covers fútbol, tenis y básquet with P0 markets and has no duplicate keys', () => {
    for (const s of SPORTS) expect(CATALOG[s].length).toBeGreaterThan(3);
    const keys = new Set<string>();
    for (const specs of Object.values(CATALOG)) for (const s of specs) {
      const k = `${s.sport}|${s.kind}|${s.period}|${s.team ?? ''}`;
      expect(keys.has(k), k).toBe(false);
      keys.add(k);
      expect(MARKET_KINDS).toContain(s.kind);
    }
    expect(specsFor('soccer').filter((s) => s.priority === 'P0').length).toBeGreaterThan(30);
    expect(marketSpec('soccer', 'corners_total', 'full_game')?.typeIds).toEqual([166]);
    expect(marketSpec('tennis', 'moneyline', 'first_set')?.typeIds).toEqual([202]);
    expect(marketSpec('basketball', 'team_total', 'q1', 'home')?.typeIds).toEqual([756]);
  });
});

describe('player names', () => {
  it('matches tip spellings to feed names without false positives', () => {
    expect(playerSimilarity('TJ Shorts', 'TJ Shorts')).toBe(1);
    expect(playerSimilarity('T.J. Shorts', 'TJ Shorts')).toBeGreaterThanOrEqual(0.8);
    expect(playerSimilarity('Shorts', 'TJ Shorts')).toBeGreaterThanOrEqual(0.8);
    expect(playerSimilarity('L. James', 'LeBron James')).toBeGreaterThanOrEqual(0.9);
    expect(playerSimilarity('Moise Kean', 'Moise Kean')).toBe(1);
    expect(playerSimilarity('Kean', 'Gianluca Scamacca')).toBeLessThan(0.8);
    expect(playerSimilarity('Jaylen Brown', 'Jaylen Nowell')).toBeLessThan(0.8);
    expect(playerFromOddName('TJ Shorts (VAL) Más De 15.5')).toEqual({ player: 'TJ Shorts', team: 'VAL' });
  });
});

describe('fútbol — full catalog on a big match (Italia vs. Bélgica)', () => {
  it('corners and cards totals, full game and first half', async () => {
    const c = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'corners_total' }, selection: { side: 'over', line: 9.5 } });
    expect(c.odd.name).toBe('Más de 9.5');
    expect(c.market.typeId).toBe(166);
    expect(c.odd.price).toBe(1.8334);
    const c1 = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'corners_total', period: 'first_half' }, selection: { side: 'under', line: 4.5 } });
    expect(c1.market.typeId).toBe(177);
    const k = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'cards_total' }, selection: { side: 'under', line: 3.5 } });
    expect(k.odd.price).toBe(1.7);
  });

  it('goalscorer by player (anytime default, first)', async () => {
    const any = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'goalscorer' }, selection: { player: 'Moise Kean' } });
    expect(any.odd.typeId).toBe(2092);
    expect(any.player).toBe('Moise Kean');
    const first = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'goalscorer' }, selection: { player: 'Scamacca', side: 'first' } });
    expect(first.odd.typeId).toBe(2090);
    expect(first.player).toBe('Gianluca Scamacca');
  });

  it('value markets: correct score, HT/FT, result & BTTS, total & BTTS, result & total', async () => {
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'correct_score' }, selection: { value: '2-1' } })).odd.price).toBe(9);
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'ht_ft' }, selection: { value: 'home/draw' } })).odd.name).toBe('Italia/empate');
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'result_btts' }, selection: { value: 'home&yes' } })).odd.name).toBe('Italia y sí');
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'total_btts' }, selection: { value: 'over&yes', line: 2.5 } })).odd.name).toBe('Más de 2.5 y sí');
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'result_total' }, selection: { value: 'home&over', line: 2.5 } })).odd.name).toBe('Italia y más de 2.5');
  });

  it('european handicap from the selected side, clean sheet / win to nil by team, odd/even, 2nd-half DC', async () => {
    const eh = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'euro_handicap' }, selection: { side: 'home', line: -1 } });
    expect(eh.odd.name).toBe('Italia (0:1)');
    const ehAway = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'euro_handicap' }, selection: { side: 'away', line: 1 } });
    expect(ehAway.odd.name).toBe('Bélgica (0:1)');
    const cs = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'clean_sheet' }, selection: { side: 'yes', team: 'Italia' } });
    expect(cs.market.typeId).toBe(31);
    const wtn = await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'win_to_nil', team: 'away' }, selection: { side: 'no' } });
    expect(wtn.market.typeId).toBe(34);
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'odd_even' }, selection: { side: 'odd' } })).odd.name).toBe('Impar');
    expect((await resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'double_chance', period: 'second_half' }, selection: { side: 'home_or_draw' } })).market.typeId).toBe(85);
  });

  it('unknown player → PLAYER_NOT_FOUND with the nearest players, never another scorer', async () => {
    await expect(resolve(ITA_BEL, { sport: 'soccer', market: { kind: 'goalscorer' }, selection: { player: 'Lionel Messi' } })).rejects.toMatchObject({
      code: 'SELECTION_NOT_FOUND',
      details: { availability: { reason: 'PLAYER_NOT_FOUND' } },
    });
  });
});

describe('review regressions — never a different selection', () => {
  const ev = () => index.get(ITA_BEL)!;
  it('value markets follow the tip frame when the tip lists the teams swapped', async () => {
    const q = (market: object, selection: object) => leg({ sport: 'soccer', event: { home: 'Bélgica', away: 'Italia' }, market, selection } as never);
    const htft = await resolver.resolve(q({ kind: 'ht_ft' }, { value: 'home/draw' }), ev(), 'swapped');
    expect(htft.odd.name).toBe('Bélgica/empate');
    const rb = await resolver.resolve(q({ kind: 'result_btts' }, { value: 'home&yes' }), ev(), 'swapped');
    expect(rb.odd.name).toBe('Bélgica y sí');
    const cs = await resolver.resolve(q({ kind: 'correct_score' }, { value: '2-1' }), ev(), 'swapped');
    expect(cs.odd.name).toBe('1:2');
  });

  it('european handicap pair is matched literally with the named team, whatever the slot', async () => {
    const q = leg({ sport: 'soccer', event: { participants: ['Italia', 'Bélgica'] }, market: { kind: 'euro_handicap' }, selection: { side: 'home', team: 'Bélgica', value: '0:1' } });
    const r = await resolver.resolve(q, ev(), 'single');
    expect(r.odd.name).toBe('Bélgica (0:1)');
  });

  it('a contradicting first name or initial never selects another player; O/U without a line is refused', async () => {
    await expect(resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'Jaylen Brown', side: 'over', line: 13.5 } })).rejects.toMatchObject({ code: 'SELECTION_NOT_FOUND' });
    await expect(resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'X. Nowell', side: 'over', line: 13.5 } })).rejects.toMatchObject({ code: 'SELECTION_NOT_FOUND' });
    const noLine = leg({ sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'TJ Shorts', side: 'over' } });
    expect(legIssues(noLine).map(([, m]) => m).join(' ')).toMatch(/needs a line/);
    await expect(resolver.resolve(noLine, index.get(BJK_VAL)!, 'direct')).rejects.toMatchObject({ code: 'SELECTION_NOT_FOUND' });
  });
});

describe('básquetbol — player props and quarters (Besiktas vs. Valencia)', () => {
  it('player points over/under, spelling variants, and milestones "N+"', async () => {
    const p = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'T.J. Shorts', side: 'over', line: 15.5 } });
    expect(p.odd.name.trim()).toBe('TJ Shorts (VAL) Más De 15.5');
    expect(p.player).toBe('TJ Shorts');
    const u = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'Jaylen Nowell', side: 'under', line: 13.5 } });
    expect(u.odd.price).toBe(1.8);
    const ms = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'Devon Dotson', value: '10+' } });
    expect(ms.odd.name).toBe('10+');
    expect(ms.market.typeId).toBe(2105);
  });

  it('NBA en Playdoit (2026-11-09): sin mercado de hitos, «14+» = «Más De 13.5» en la escalera 18625 del jugador', async () => {
    const c = new FixtureClient([...LISTINGS, ...MARKET_LISTINGS], [...DETAILS, ...MARKET_DETAILS]);
    type Mk = { typeId: number };
    for (const d of (c as unknown as { details: Array<{ markets?: Mk[]; childMarkets?: Mk[] }> }).details) {
      for (const k of ['markets', 'childMarkets'] as const) {
        if (!d[k]) continue;
        d[k] = d[k]!.filter((m) => m.typeId !== 2105);
        for (const m of d[k]!) if (m.typeId === 768) m.typeId = 18625;
      }
    }
    const r = new MarketResolver(c.asClient(), { detailsTtlMs: 60_000 });
    const ladder = await r.resolve(leg({ sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'Jaylen Nowell', value: '14+' } }), index.get(BJK_VAL)!, 'direct');
    expect(ladder.odd.name).toMatch(/Jaylen Nowell.*M[aá]s De 13\.5/);
    expect(ladder.market.typeId).toBe(18625);
  });

  it('a player line that is not offered lists THAT player\'s lines', async () => {
    const err = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'player_points' }, selection: { player: 'TJ Shorts', side: 'over', line: 30.5 } }).catch((e) => e);
    expect(err.code).toBe('LINE_NOT_FOUND');
    const av = err.details.availability;
    expect(av.reason).toBe('LINE_NOT_OFFERED');
    expect(av.available.every((o: { player?: string }) => o.player === 'TJ Shorts')).toBe(true);
    expect(av.available.map((o: { line?: number }) => o.line)).toContain(15.5);
  });

  it('quarter team totals and handicaps are told apart by the quarter in the market name', async () => {
    const tt = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'team_total', period: 'q1' }, selection: { side: 'over', line: 20.5, team: 'Besiktas' } });
    expect(tt.market.typeId).toBe(756);
    const h = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'handicap', period: 'q1' }, selection: { side: 'home', line: 1.5 } });
    expect(h.market.name).toMatch(/Primer cuarto/i);
    const ht = await resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'total', period: 'second_half' }, selection: { side: 'over', line: 83.5 } });
    expect(ht.market.typeId).toBe(90);
    await expect(resolve(BJK_VAL, { sport: 'basketball', market: { kind: 'total', period: 'q2' }, selection: { side: 'over', line: 40.5 } })).rejects.toMatchObject({ code: 'MARKET_NOT_FOUND' });
  });
});

describe('tenis — sets, games and player markets (Tabilo vs. Mannarino)', () => {
  it('set winner, set total, set handicap and set-1 games handicap', async () => {
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'moneyline', period: 'set_1' }, selection: { side: 'away', team: 'Mannarino' } })).market.typeId).toBe(202);
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'total', period: 'set_1' }, selection: { side: 'over', line: 8.5 } })).odd.name).toBe('Más de 8.5');
    const sh = await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'set_handicap' }, selection: { side: 'home', line: -1.5, team: 'Tabilo' } });
    expect(sh.odd.name).toBe('Alejandro Tabilo (-1.5)');
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'handicap', period: 'set_1' }, selection: { side: 'away', line: 1.5 } })).market.typeId).toBe(203);
    await expect(resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'moneyline', period: 'set_2' }, selection: { side: 'home' } })).rejects.toMatchObject({ code: 'MARKET_NOT_FOUND' });
  });

  it('player total games, "wins a set", correct score in sets, winner & total', async () => {
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'team_total' }, selection: { side: 'over', line: 12.5, team: 'Tabilo' } })).market.typeId).toBe(190);
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'wins_a_set' }, selection: { side: 'yes', team: 'Mannarino' } })).market.typeId).toBe(193);
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'correct_score' }, selection: { value: '2:0' } })).odd.name).toBe('2:0');
    expect((await resolve(TAB_MAN, { sport: 'tennis', market: { kind: 'result_total' }, selection: { value: 'home&over', line: 22.5 } })).odd.name).toBe('Alejandro Tabilo y más de 22.5');
  });
});

describe('hándicap asiático −N.5 sin línea → hándicap europeo (Leganés, 2026-11-09)', () => {
  it('«Italia −3.5» sin asiático −3.5 = ganar por 4+ = «Italia (0:3)» en Hándicap 1x2', async () => {
    const r = await resolver.resolve(leg({ sport: 'soccer', event: { home: 'Italia', away: 'Bélgica' }, market: { kind: 'handicap' }, selection: { side: 'home', team: 'Italia', line: -3.5 } }), index.get(ITA_BEL)!, 'direct').catch((e) => e);
    expect(r.odd.name).toBe('Italia (0:3)');
    expect(r.warnings.join(' ')).toMatch(/misma apuesta en hándicap europeo/);
    // la que sí existe en asiático se queda en asiático
    const ah = await resolver.resolve(leg({ sport: 'soccer', event: { home: 'Italia', away: 'Bélgica' }, market: { kind: 'handicap' }, selection: { side: 'away', team: 'Bélgica', line: -1.5 } }), index.get(ITA_BEL)!, 'direct');
    expect(ah.odd.name).toBe('Bélgica (-1.5)');
  });
});
