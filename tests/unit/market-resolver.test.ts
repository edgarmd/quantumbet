import { describe, expect, it } from 'vitest';
import { parseBetRequest, type BetRequestInput } from '../../src/model/bet.js';
import { MarketResolver, parseLine } from '../../src/resolver/market-resolver.js';
import { FixtureClient, buildIndex } from '../helpers/fixtures.js';

const client = new FixtureClient();
const index = buildIndex();
const resolver = new MarketResolver(client.asClient());

const bet = (b: Partial<BetRequestInput> & Pick<BetRequestInput, 'sport' | 'market' | 'selection'>) =>
  parseBetRequest({ version: 1, requestId: 't', event: { participants: ['x'] }, ...b });
const resolve = (eventId: number, b: Parameters<typeof bet>[0], orientation: 'direct' | 'swapped' | 'single' = 'direct') =>
  resolver.resolve(bet(b), index.get(eventId)!, orientation);

describe('parseLine', () => {
  it('extracts totals and handicaps from odd names', () => {
    expect(parseLine('Más de 2.5', 'total')).toBe(2.5);
    expect(parseLine('Menos de 43', 'total')).toBe(43);
    expect(parseLine('GB Packers\t (-4.5)', 'handicap')).toBe(-4.5);
    expect(parseLine('Xolos de Tijuana (+0)', 'handicap')).toBe(0);
    expect(parseLine('ATL Falcons (+4.5)', 'handicap')).toBe(4.5);
    expect(parseLine('Atlanta United 2', 'handicap')).toBeUndefined();
  });
});

describe('MarketResolver — soccer (Liga MX)', () => {
  it('moneyline / 1X2 / double chance / DNB / BTTS from the index', async () => {
    const away = await resolve(17641964, { sport: 'soccer', market: { kind: 'moneyline' }, selection: { side: 'away' } });
    expect(away.odd.name).toBe('Monterrey');
    expect(away.market.typeId).toBe(1);
    expect(away.source).toBe('index');
    expect((await resolve(17641964, { sport: 'soccer', market: { kind: 'match_result' }, selection: { side: 'draw' } })).odd.name).toBe('Empate');
    expect((await resolve(17641964, { sport: 'soccer', market: { kind: 'double_chance' }, selection: { side: 'draw_or_away' } })).odd.name).toBe('Empate o Monterrey');
    expect((await resolve(17641964, { sport: 'soccer', market: { kind: 'draw_no_bet' }, selection: { side: 'home' } })).odd.name).toBe('Atlante FC');
    expect((await resolve(17641964, { sport: 'soccer', market: { kind: 'btts' }, selection: { side: 'yes' } })).odd.name).toBe('Sí');
  });

  it('main total line from the index, alternative line from event details', async () => {
    const main = await resolve(17641971, { sport: 'soccer', market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } });
    expect(main.source).toBe('index');
    expect(main.odd.name).toBe('Más de 2.5');
    const before = client.calls.eventDetails ?? 0;
    const alt = await resolve(17641971, { sport: 'soccer', market: { kind: 'total' }, selection: { side: 'under', line: 3.5 } });
    expect(alt.source).toBe('details');
    expect(alt.odd.name).toBe('Menos de 3.5');
    expect(client.calls.eventDetails).toBe(before + 1);
  });

  it('asian handicap, team totals and first-half markets', async () => {
    const ah = await resolve(17641971, { sport: 'soccer', market: { kind: 'handicap' }, selection: { side: 'home', line: -0.5 } });
    expect(ah.odd.name).toBe('Xolos de Tijuana (-0.5)');
    const ahAway = await resolve(17641971, { sport: 'soccer', market: { kind: 'handicap' }, selection: { side: 'away', line: 0.5 } });
    expect(ahAway.odd.name).toBe('Atlas (+0.5)');
    const tt = await resolve(17641971, { sport: 'soccer', market: { kind: 'team_total', team: 'home' }, selection: { side: 'over', line: 1.5 } });
    expect(tt.market.typeId).toBe(19);
    const h1 = await resolve(17641971, { sport: 'soccer', market: { kind: 'total', period: 'first_half' }, selection: { side: 'over', line: 1.5 } });
    expect(h1.market.typeId).toBe(68);
    expect(h1.odd.price).toBe(2.65);
    const h1btts = await resolve(17641971, { sport: 'soccer', market: { kind: 'btts', period: 'first_half' }, selection: { side: 'no' } });
    expect(h1btts.market.typeId).toBe(75);
  });

  it('corrects the side from the named team and from swapped orientation', async () => {
    const byTeam = await resolve(17641964, { sport: 'soccer', market: { kind: 'moneyline' }, selection: { side: 'home', team: 'Rayados' } });
    expect(byTeam.odd.name).toBe('Monterrey');
    expect(byTeam.side).toBe('away');
    expect(byTeam.warnings[0]).toMatch(/side corrected/);
    const swapped = await resolve(17641964, { sport: 'soccer', market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } }, 'swapped');
    expect(swapped.odd.name).toBe('Empate o Monterrey');
  });
});

describe('MarketResolver — review regressions', () => {
  it('double chance with a named team in a swapped tip picks "draw or that team"', async () => {
    const r = await resolve(17641971, { sport: 'soccer', market: { kind: 'double_chance' }, selection: { side: 'home_or_draw', team: 'Atlas' } }, 'swapped');
    expect(r.odd.name).toBe('Empate o Atlas');
    const noTeam = await resolve(17641971, { sport: 'soccer', market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } }, 'swapped');
    expect(noTeam.odd.name).toBe('Empate o Atlas');
  });

  it('team total follows the named team, not the tip-relative market.team', async () => {
    const r = await resolve(17641971, { sport: 'soccer', market: { kind: 'team_total', team: 'away' }, selection: { side: 'over', line: 1.5, team: 'Xolos' } });
    expect(r.market.typeId).toBe(19); // Xolos are the actual home side
  });

  it('single-team tip given as home maps onto the actual side', async () => {
    const r = await resolve(16640931, { sport: 'baseball', market: { kind: 'moneyline' }, selection: { side: 'home' } }, 'swapped');
    expect(r.odd.name).toBe('MIA Marlins');
  });
});

describe('MarketResolver — US sports', () => {
  it('NFL spread/total/moneyline respect "Away @ Home"', async () => {
    const ml = await resolve(16551680, { sport: 'american_football', market: { kind: 'moneyline' }, selection: { side: 'home' } });
    expect(ml.odd.name.trim()).toBe('GB Packers');
    const spread = await resolve(16551680, { sport: 'american_football', market: { kind: 'handicap' }, selection: { side: 'home', line: -4.5 } });
    expect(spread.source).toBe('index');
    expect(spread.odd.typeId).toBe(1714);
    const dog = await resolve(16551680, { sport: 'american_football', market: { kind: 'handicap' }, selection: { side: 'away', team: 'Falcons', line: 4.5 } });
    expect(dog.odd.name).toBe('ATL Falcons (+4.5)');
    const tot = await resolve(16551680, { sport: 'american_football', market: { kind: 'total' }, selection: { side: 'under', line: 43 } });
    expect(tot.odd.name).toBe('Menos de 43');
  });

  it('NFL alternative spread and quarter markets (shared typeId disambiguated by name)', async () => {
    const alt = await resolve(16551680, { sport: 'american_football', market: { kind: 'handicap' }, selection: { side: 'away', line: 3.5 } });
    expect(alt.source).toBe('details');
    expect(alt.odd.name).toBe('ATL Falcons (+3.5)');
    const q1 = await resolve(16551680, { sport: 'american_football', market: { kind: 'handicap', period: 'q1' }, selection: { side: 'home', line: -0.5 } });
    expect(q1.market.name).toMatch(/Primer cuarto/);
    expect(q1.odd.price).toBe(2.01);
    const q3 = await resolve(16551680, { sport: 'american_football', market: { kind: 'total', period: 'q3' }, selection: { side: 'over', line: 8.5 } });
    expect(q3.market.name).toMatch(/Tercer Cuarto/);
  });

  it('MLB run line and NHL moneyline / regulation 1X2', async () => {
    const rl = await resolve(16640931, { sport: 'baseball', market: { kind: 'handicap' }, selection: { side: 'home', team: 'Cubs', line: -1.5 } });
    expect(rl.odd.name).toBe('CHI Cubs (-1.5)');
    const nhl = await resolve(17103354, { sport: 'ice_hockey', market: { kind: 'moneyline' }, selection: { side: 'away', team: 'Florida Panthers' } });
    expect(nhl.market.typeId).toBe(406);
    expect(nhl.odd.name).toBe('FLA Panthers');
    const reg = await resolve(17103354, { sport: 'ice_hockey', market: { kind: 'match_result', period: 'regulation' }, selection: { side: 'draw' } });
    expect(reg.market.typeId).toBe(1);
    expect(reg.odd.price).toBe(4.25);
  });

  it('tennis match winner and total games', async () => {
    const w = await resolve(17801891, { sport: 'tennis', market: { kind: 'moneyline' }, selection: { side: 'away', team: 'Selekhmeteva' } });
    expect(w.odd.name).toBe('Oksana Selekhmeteva');
    const g = await resolve(17801891, { sport: 'tennis', market: { kind: 'total' }, selection: { side: 'over', line: 22.5 } });
    expect(g.odd.price).toBe(2.05);
  });
});

describe('MarketResolver — errors', () => {
  it('LINE_NOT_FOUND lists available lines', async () => {
    await expect(resolve(17641971, { sport: 'soccer', market: { kind: 'total' }, selection: { side: 'over', line: 9.5 } })).rejects.toMatchObject({
      code: 'LINE_NOT_FOUND',
      details: { available: expect.arrayContaining([2.5, 3.5]) },
    });
  });

  it('MARKET_NOT_SUPPORTED / MARKET_NOT_FOUND / SELECTION_NOT_FOUND', async () => {
    await expect(resolve(16640931, { sport: 'baseball', market: { kind: 'btts' }, selection: { side: 'yes' } })).rejects.toMatchObject({ code: 'MARKET_NOT_SUPPORTED' });
    await expect(resolve(17365545, { sport: 'basketball', market: { kind: 'handicap', period: 'first_half' }, selection: { side: 'home', line: -1.5 } })).rejects.toMatchObject({ code: 'MARKET_NOT_FOUND' });
    await expect(resolve(17641964, { sport: 'soccer', market: { kind: 'moneyline' }, selection: { side: 'draw' } })).rejects.toMatchObject({ code: 'SELECTION_NOT_FOUND' });
  });
});
