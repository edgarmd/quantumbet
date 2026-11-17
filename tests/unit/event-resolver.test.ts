import { describe, expect, it } from 'vitest';
import type { AListResponse } from '../../src/altenar/types.js';
import { EngineError } from '../../src/engine/errors.js';
import { parseBetRequest, type BetRequestInput } from '../../src/model/bet.js';
import { EventResolver } from '../../src/resolver/event-resolver.js';
import { FixtureClient, buildIndex, fixture, now, LISTINGS } from '../helpers/fixtures.js';

const bet = (b: Partial<BetRequestInput> & Pick<BetRequestInput, 'sport' | 'event'>) =>
  parseBetRequest({ version: 1, requestId: 't', market: { kind: 'moneyline' }, selection: { side: 'home' }, ...b });

function setup(listings = LISTINGS) {
  const client = new FixtureClient();
  const index = buildIndex(listings);
  const refresher = { ingestChamp: async (id: number) => index.ingest(await client.eventsByChamp(id)) };
  const resolver = new EventResolver(index, client.asClient(), refresher, { now });
  return { client, index, resolver };
}

describe('EventResolver — warm index', () => {
  it('resolves a soccer pair (direct orientation) without network', async () => {
    const { resolver, client } = setup();
    const m = await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Atlante', away: 'Monterrey' } }));
    expect(m.event.id).toBe(17641964);
    expect(m.orientation).toBe('direct');
    expect(m.source).toBe('index');
    expect(client.calls).toEqual({});
  });

  it('detects swapped orientation', async () => {
    const { resolver } = setup();
    const m = await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Monterrey', away: 'Atlante' } }));
    expect(m.event.id).toBe(17641964);
    expect(m.orientation).toBe('swapped');
  });

  it('handles nicknames, accents and single-team tips', async () => {
    const { resolver } = setup();
    expect((await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Chivas', away: 'Querétaro' } }))).event.id).toBe(17641973);
    expect((await resolver.resolve(bet({ sport: 'soccer', event: { participants: ['Rayados'] } }))).event.id).toBe(17641964);
    expect((await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Xolos', away: 'Atlas' } }))).event.id).toBe(17641971);
  });

  it('uses authoritative home/away for US sports ("Away @ Home")', async () => {
    const { resolver, index } = setup();
    const ev = index.get(16551680)!;
    expect(ev.name).toBe('ATL Falcons @ GB Packers');
    expect(ev.home.name).toBe('GB Packers');
    expect(ev.away.name).toBe('ATL Falcons');
    const direct = await resolver.resolve(bet({ sport: 'american_football', event: { home: 'Green Bay Packers', away: 'Atlanta Falcons' } }));
    expect(direct.event.id).toBe(16551680);
    expect(direct.orientation).toBe('direct');
    // tipster writes "Falcons vs Packers" with the away team first
    const swapped = await resolver.resolve(bet({ sport: 'american_football', event: { home: 'Falcons', away: 'Packers' } }));
    expect(swapped.orientation).toBe('swapped');
  });

  it('resolves city-abbreviated names (MLB/NHL)', async () => {
    const { resolver } = setup();
    expect((await resolver.resolve(bet({ sport: 'baseball', event: { participants: ['Chicago Cubs'] } }))).event.id).toBe(16640931);
    expect((await resolver.resolve(bet({ sport: 'ice_hockey', event: { participants: ['Vegas Golden Knights'] } }))).event.id).toBe(17103415);
  });

  it('never matches a different sport', async () => {
    const { resolver } = setup();
    await expect(resolver.resolve(bet({ sport: 'basketball', event: { home: 'Atlante', away: 'Monterrey' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });
});

describe('EventResolver — disambiguation', () => {
  it('penalizes women/U21 fixtures unless the tip asks for them', () => {
    const { resolver, index } = setup(['champ-ligamx']);
    index.ingest(fixture<AListResponse>('search-monterrey'), now()); // adds "Puebla (F) vs. Monterrey (F)" and U21 fixture
    const c = resolver.candidates(bet({ sport: 'soccer', event: { participants: ['Monterrey'] } }));
    expect(c[0]!.event.id).toBe(17641964);
    const women = c.find((x) => x.event.id === 17792708);
    expect(women === undefined || women.score < 0.7).toBe(true);
    const fem = resolver.candidates(bet({ sport: 'soccer', league: 'Liga MX Femenil', event: { participants: ['Monterrey (F)'] } }));
    expect(fem[0]!.event.id).toBe(17792708);
  });

  it('ignores e-sports homonyms and throws EVENT_AMBIGUOUS instead of guessing', async () => {
    const { resolver, index } = setup(['champ-premier']);
    index.ingest(fixture<AListResponse>('search-manchester-city'), now());
    const cands = resolver.candidates(bet({ sport: 'soccer', event: { participants: ['Manchester City'] } }));
    expect(cands.every((x) => x.event.sportId === 66)).toBe(true);
    let err: unknown;
    try {
      await resolver.resolve(bet({ sport: 'soccer', event: { participants: ['Manchester City'] } }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).code).toBe('EVENT_AMBIGUOUS');
  });

  it('resolves the ambiguity with both teams or a start time', async () => {
    const { resolver, index } = setup(['champ-premier']);
    index.ingest(fixture<AListResponse>('search-manchester-city'), now());
    const byPair = await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Man City', away: 'PSG' } }));
    expect(byPair.event.name).toBe('Manchester City vs. PSG');
    const target = index.all().find((e) => e.name === 'Liverpool vs. Manchester City')!;
    const byTime = await resolver.resolve(bet({ sport: 'soccer', event: { participants: ['Manchester City'], startTime: new Date(target.startMs).toISOString() } }));
    expect(byTime.event.id).toBe(target.id);
  });
});

describe('EventResolver — review regressions', () => {
  it('home-and-away fixtures of the same teams: orientation, then start time decide (not "earliest")', async () => {
    const { resolver } = setup();
    // EDM@VAN (Oct 2) is the fixture where Vancouver is home; VAN@EDM (Sep 30) is earlier but swapped
    const direct = await resolver.resolve(bet({ sport: 'ice_hockey', event: { home: 'Vancouver Canucks', away: 'Edmonton Oilers' } }));
    expect(direct.event.id).toBe(17103464);
    expect(direct.orientation).toBe('direct');
    const byTime = await resolver.resolve(bet({ sport: 'ice_hockey', event: { participants: ['Canucks', 'Oilers'], startTime: '2026-09-30T02:00:00Z' } }));
    expect(byTime.event.id).toBe(17103405);
    const unordered = await resolver.resolve(bet({ sport: 'ice_hockey', event: { participants: ['Canucks', 'Oilers'] } }));
    expect(unordered.event.id).toBe(17103405); // no orientation, no time → earliest
    expect(unordered.orientation).toBe('single');
  });

  it('single team given in a slot keeps the tip frame; unordered lists never flip', async () => {
    const { resolver } = setup();
    const m = await resolver.resolve(bet({ sport: 'baseball', event: { home: 'Marlins' } }));
    expect(m.event.id).toBe(16640931); // MIA Marlins @ CHI Cubs
    expect(m.orientation).toBe('swapped'); // tip says Marlins home, feed says away
    const u = await resolver.resolve(bet({ sport: 'soccer', event: { participants: ['Atlas', 'Xolos'] } }));
    expect(u.orientation).toBe('single');
  });

  it('does not match a different franchise of the same city', async () => {
    const { resolver } = setup();
    await expect(resolver.resolve(bet({ sport: 'baseball', event: { home: 'Seattle Mariners', away: 'Los Angeles Dodgers' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
    const ok = await resolver.resolve(bet({ sport: 'baseball', event: { home: 'Seattle Mariners', away: 'Los Angeles Angels' } }));
    expect(ok.event.id).toBe(16643412);
  });
});

describe('EventResolver — secondary-team flags', () => {
  it('computes flags per team (trailing " B" reserve marker is not lost)', () => {
    const { resolver, index } = setup(['champ-ligamx']);
    index.ingest({
      events: [{ id: 1, name: 'Grorud Sub-19 vs. Valerenga U19 B', sportId: 66, catId: 9, champId: 9, startDate: new Date(now() + 3600_000).toISOString(), status: 0, competitorIds: [11, 12], marketIds: [] }],
      competitors: [{ id: 11, name: 'Grorud Sub-19' }, { id: 12, name: 'Valerenga U19 B' }],
      champs: [{ id: 9, name: 'U19 Elite League' }],
    }, now());
    const c = resolver.candidates(bet({ sport: 'soccer', league: 'U19 Elite League', event: { home: 'Grorud Sub-19', away: 'Valerenga U19 B' } }));
    expect(c[0]!.event.id).toBe(1);
    expect(c[0]!.score).toBeGreaterThan(0.95);
    expect(c[0]!.reasons.join(' ')).not.toMatch(/reserve|youth/);
  });
});

describe('EventResolver — fallbacks', () => {
  it('falls back to SearchEvents and indexes the discovered league', async () => {
    const { resolver, client, index } = setup(['champ-nfl']);
    expect(index.get(17641964)).toBeUndefined();
    const m = await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Atlante', away: 'Monterrey' } }));
    expect(m.event.id).toBe(17641964);
    expect(m.source).toBe('search');
    expect(client.calls.searchEvents).toBeGreaterThan(0);
    expect(client.calls.eventsByChamp).toBeGreaterThan(0);
    expect(index.get(17641964)?.partial).toBe(false);
  });

  it('reports EVENT_NOT_FOUND with context', async () => {
    const { resolver } = setup();
    await expect(resolver.resolve(bet({ sport: 'soccer', event: { home: 'Real Madrid', away: 'Barcelona' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', stage: 'unknown' });
  });

  it('honours an explicit eventId hint', async () => {
    const { resolver } = setup();
    const m = await resolver.resolve(bet({ sport: 'soccer', event: {}, hints: { eventId: 17641971 } }));
    expect(m.event.name).toBe('Xolos de Tijuana vs. Atlas');
    expect(m.source).toBe('hint');
  });
});

import { teamSimilarity } from '../../src/catalog/normalize.js';
describe('regression: a short prefix is not a team (found by the Telegram dry-run on the live feed)', () => {
  it('"Packers" never matches "Nevada Wolf Pack"; real abbreviations still match', () => {
    expect(teamSimilarity('Packers', 'Nevada Wolf Pack')).toBe(0);
    expect(teamSimilarity('Packers', 'GB Packers')).toBeGreaterThan(0.8);
    expect(teamSimilarity('Atleti', 'Atletico de Madrid')).toBeGreaterThan(0.8);
  });
});

describe('EventResolver — one team named: its live game is not an ambiguity (2026-10-22, «Philadelphia handicap +8.5» en vivo)', () => {
  const ev = (id: number, home: number, away: number, name: string, startMs: number, isLive: boolean) => ({ event: { id, name, startMs, isLive, home: { id: home }, away: { id: away } }, score: 0.9, teamScore: 0.9, orientation: 'direct', reasons: [] }) as never;
  it('takes the live CLE @ PHI over the future MIA @ PHI; two future games of the team stay ambiguous', () => {
    const { resolver } = setup(['champ-premier']);
    const t = Date.now();
    const live = ev(1, 10, 20, 'CLE Cavaliers @ PHI 76ers', t - 3600_000, true);
    const later = ev(2, 30, 20, 'MIA Heat @ PHI 76ers', t + 3 * 86400_000, false);
    expect(resolver.pick([live, later], { oriented: false, single: true })!.best).toBe(live);
    const a = ev(3, 10, 20, 'A @ PHI', t + 2 * 86400_000, false);
    const b = ev(4, 30, 20, 'B @ PHI', t + 3 * 86400_000, false);
    expect(() => resolver.pick([a, b], { oriented: false, single: true })).toThrow(/ambiguous/);
  });
});

describe('EventResolver — un 403 no es «no existe» (auditoría 2026-11-17)', () => {
  const blocked = () => new EngineError('NETWORK_ERROR', 'widget/SearchEvents → HTTP 403', { details: { status: 403 } });

  it('todas las búsquedas fallaron por 403 → NETWORK_ERROR con la causa (antes EVENT_NOT_FOUND)', async () => {
    const { resolver, client } = setup(['champ-nfl']);
    client.searchEvents = async () => { throw blocked(); };
    const e = (await resolver.resolve(bet({ sport: 'soccer', event: { home: 'Atlante', away: 'Monterrey' } })).then(() => undefined, (x: unknown) => x)) as EngineError;
    expect(e).toBeInstanceOf(EngineError);
    expect(e.code).toBe('NETWORK_ERROR');
    expect(e.message).toMatch(/could not look up Atlante \/ Monterrey \(soccer\): widget\/SearchEvents → HTTP 403/);
    expect(e.retryable).toBe(true);
  });

  it('la búsqueda encontró la liga pero leerla falló (403) → NETWORK_ERROR', async () => {
    const client = new FixtureClient();
    const index = buildIndex(['champ-nfl']);
    const refresher = { ingestChamp: async () => { throw new EngineError('NETWORK_ERROR', 'widget/GetEvents → HTTP 403'); } };
    const resolver = new EventResolver(index, client.asClient(), refresher, { now });
    await expect(resolver.resolve(bet({ sport: 'soccer', event: { home: 'Atlante', away: 'Monterrey' } }))).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringMatching(/GetEvents → HTTP 403/) });
  });

  it('solo algunas búsquedas fallaron y ninguna lo trae → sigue siendo EVENT_NOT_FOUND', async () => {
    const { resolver, client } = setup();
    let n = 0;
    const orig = client.searchEvents.bind(client);
    client.searchEvents = async (t: string) => (n++ === 0 ? Promise.reject(blocked()) : orig(t));
    await expect(resolver.resolve(bet({ sport: 'soccer', event: { home: 'Real Madrid', away: 'Barcelona' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

  it('índice congelado (>2 h sin actualizar) → el «no encontré» lo dice', async () => {
    const client = new FixtureClient();
    const index = buildIndex();
    const resolver = new EventResolver(index, client.asClient(), undefined, { now: () => now() + 5 * 3600_000 });
    await expect(resolver.resolve(bet({ sport: 'soccer', event: { home: 'Real Madrid', away: 'Barcelona' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', message: expect.stringMatching(/index stale since/) });
  });

  it('lista vacía para ese deporte (Novibet con 0 eventos por 403) → el «no encontré» lo dice', async () => {
    const { resolver } = setup(['champ-nfl']);
    await expect(resolver.resolve(bet({ sport: 'tennis', event: { home: 'Mirra Andreeva', away: 'Aryna Sabalenka' } }))).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', message: expect.stringMatching(/index empty for this sport/) });
  });
});
