import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eventMarkets, eventMarketsAll, listMatches, type MarketFilterAlias } from '../../src/books/novibet/feed.js';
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

  it('fusiona varias categorías sin duplicar por marketId', async () => {
    const { markets, tournamentRound } = await eventMarketsAll(fakeSession({ eventByAlias: { MAIN: EVENT.MAIN, CORNERS: EVENT.CORNERS, GOALS: EVENT.GOALS } }), 48494037, ['MAIN', 'CORNERS', 'GOALS']);
    const ids = markets.map((m) => m.marketId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(tournamentRound).toBe(EVENT.MAIN.metadata?.tournamentRound);
  });
});
