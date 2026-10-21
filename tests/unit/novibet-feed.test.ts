import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eventMarkets, eventMarketsAll, listMatches, listPopularMatches, popularCompetitions, type MarketFilterAlias } from '../../src/books/novibet/feed.js';
import type { NovibetSession } from '../../src/books/novibet/session.js';

/** Payloads reales (recortados) capturados 2026-10-16 — ver docs/novibet.md §7. */
const LOCATION = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/location-2026-10-16.json', import.meta.url), 'utf8'));
const EVENT = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/event-48494037.json', import.meta.url), 'utf8'));

function fakeSession(opts: { location?: unknown; eventByAlias?: Record<string, unknown> } = {}): NovibetSession {
  return {
    fetchJson: async (path: string) => {
      if (path.includes('/location/v2/')) return opts.location ?? LOCATION;
      const alias = new URL(`http://x${path}`).searchParams.get('filterAlias') as MarketFilterAlias;
      return opts.eventByAlias?.[alias] ?? { marketCategories: [] };
    },
  } as unknown as NovibetSession;
}

describe('novibet/feed listMatches', () => {
  it('aplana los betViews y normaliza cada partido', async () => {
    const matches = await listMatches(fakeSession(), 0);
    expect(matches).toHaveLength(3);
    const necaxa = matches.find((m) => m.home === 'Club Necaxa');
    expect(necaxa).toMatchObject({ eventId: 48494037, away: 'Atlas FC', competition: 'Liga MX', region: 'México', competitionOrdering: 3 });
  });

  it('no duplica un mismo eventId si aparece más de una vez', async () => {
    const dup = JSON.parse(JSON.stringify(LOCATION));
    dup[0].betViews[0].items.push(dup[0].betViews[0].items[0]);
    const matches = await listMatches(fakeSession({ location: dup }), 0);
    expect(matches).toHaveLength(3);
  });
});

describe('novibet/feed eventMarkets / eventMarketsAll', () => {
  it('extrae mercados con su caption y selecciones desde una categoría', async () => {
    const { markets } = await eventMarkets(fakeSession({ eventByAlias: { CORNERS: EVENT.CORNERS } }), 48494037, 'CORNERS');
    expect(markets.length).toBeGreaterThan(0);
    const handicap = markets.find((m) => m.sysname === 'SOCCER_CORNERS_HANDICAP');
    expect(handicap?.caption).toContain('Córners');
    expect(handicap?.selections.length).toBeGreaterThan(0);
  });

  it('conserva el título completo (jugador) y el «Prom.» de Novibet; sin estadística → null', async () => {
    const bv = (marketId: number, caption: string, marketStatistic?: unknown) => ({
      marketId,
      marketSysname: 'SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER',
      caption,
      ...(marketStatistic === undefined ? {} : { marketStatistic }),
      betItems: [{ code: '27', caption: '1+', instanceCaption: null, price: 2.15, oddsText: '+115', isAvailable: true }],
    });
    const payload = { marketCategories: [{ sysname: 'X', caption: 'X', items: [{ caption: 'G', betViews: [bv(1, 'Frank Boya - Remates a puerta', { value: '1.4' }), bv(2, 'Goles Más/Menos de', { value: 2.8 }), bv(3, 'Sin dato', { value: 'n/d' }), bv(4, 'Sin campo')] }] }] };
    const { markets } = await eventMarkets(fakeSession({ eventByAlias: { PLAYER_SPECIALS: payload } }), 1, 'PLAYER_SPECIALS');
    expect(markets.map((m) => [m.rawCaption, m.statistic])).toEqual([
      ['Frank Boya - Remates a puerta', 1.4],
      ['Goles Más/Menos de', 2.8],
      ['Sin dato', null],
      ['Sin campo', null],
    ]);
  });

  it('fusiona varias categorías sin duplicar por marketId', async () => {
    const { markets, tournamentRound } = await eventMarketsAll(fakeSession({ eventByAlias: { MAIN: EVENT.MAIN, CORNERS: EVENT.CORNERS, GOALS: EVENT.GOALS } }), 48494037, ['MAIN', 'CORNERS', 'GOALS']);
    const ids = markets.map((m) => m.marketId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(tournamentRound).toBe(EVENT.MAIN.metadata?.tournamentRound);
  });
});

describe('novibet/feed «principales»: carrusel de populares y competiciones populares (payloads reales 2026-10-21)', () => {
  const POPULARES = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/principales/populares_4807908.json', import.meta.url), 'utf8'));
  const NAV = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/principales/coupon_nav_4372606.json', import.meta.url), 'utf8'));
  const session = { fetchJson: async (path: string) => (path.includes('/4807908/') ? POPULARES : path.includes('/navigation/coupon/v2/4324/4372606') ? NAV : []) } as unknown as NovibetSession;

  it('el carrusel trae los 12 partidos que Novibet destaca, aunque no traiga competitionId ni ordering', async () => {
    const ms = await listPopularMatches(session);
    expect(ms).toHaveLength(12);
    expect(ms[0]).toMatchObject({ eventId: 48592565, home: 'Atlas FC', away: 'CF América', region: 'México', competition: 'Liga MX', competitionOrdering: 32767 });
    expect(ms.every((m) => m.startDateTimeUnix > 0)).toBe(true);
  });

  it('competiciones populares: las de isPopular con región (sin «Anticipadas», que son futuros)', async () => {
    const cs = await popularCompetitions(session);
    expect(cs).toContainEqual({ region: 'México', competition: 'Liga MX' });
    expect(cs).toContainEqual({ region: 'Inglaterra', competition: 'Premier League' });
    expect(cs.some((c) => c.competition === 'Europa League')).toBe(false); // no es popular en el menú
    expect(cs.some((c) => c.competition === 'Anticipadas')).toBe(false);
  });
});
