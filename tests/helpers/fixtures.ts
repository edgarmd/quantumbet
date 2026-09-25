import fs from 'node:fs';
import path from 'node:path';
import type { AltenarClient } from '../../src/altenar/client.js';
import type { AEventDetails, AListResponse, AMarket, AOdd, AOddState, ASportMenu } from '../../src/altenar/types.js';
import { EventIndex } from '../../src/catalog/event-index.js';
import { parseLine } from '../../src/resolver/market-resolver.js';

export const FIX_DIR = path.resolve('tests/fixtures/altenar');
export const fixture = <T = any>(name: string): T => JSON.parse(fs.readFileSync(path.join(FIX_DIR, `${name}.json`), 'utf8')) as T;
export const CAPTURED_AT = Date.parse(fixture<{ capturedAt: string }>('_meta').capturedAt);
export const now = () => CAPTURED_AT;

export const LISTINGS = ['champ-ligamx', 'champ-nfl', 'champ-mlb', 'champ-nba', 'champ-premier', 'champ-nhl', 'upcoming-tennis'];
export const DETAILS = ['details-soccer', 'details-american_football', 'details-baseball', 'details-basketball', 'details-ice_hockey', 'details-tennis'];
/** Market-catalog fixtures (captured with tools/capture-market-fixtures.ts). */
export const MARKET_LISTINGS = ['champ-soccer-big', 'champ-basketball-props', 'champ-tennis-sets'];
export const MARKET_DETAILS = ['details-soccer-big', 'details-basketball-props', 'details-tennis-sets'];

export function buildIndex(names = LISTINGS): EventIndex {
  const idx = new EventIndex();
  for (const n of names) idx.ingest(fixture<AListResponse>(n), CAPTURED_AT);
  return idx;
}

/** Serves the recorded fixtures through the AltenarClient interface. Counts calls per endpoint. */
export class FixtureClient {
  calls: Record<string, number> = {};
  /** Override prices/status returned by eventsByOdds: oddId → partial odd. */
  oddOverrides = new Map<number, Partial<AOdd>>();
  private listings: AListResponse[];
  private details: AEventDetails[];

  constructor(listings = LISTINGS, details = DETAILS) {
    this.listings = listings.map((n) => fixture<AListResponse>(n));
    this.details = details.map((n) => fixture<AEventDetails>(n));
  }

  private hit(name: string) {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
  }

  asClient(): AltenarClient {
    return this as unknown as AltenarClient;
  }

  async searchEvents(term: string): Promise<AListResponse> {
    this.hit('searchEvents');
    const file = `search-${term.toLowerCase().replace(/\s+/g, '-')}`;
    return fs.existsSync(path.join(FIX_DIR, `${file}.json`)) ? fixture<AListResponse>(file) : { events: [] };
  }

  async eventsByChamp(champId: number): Promise<AListResponse> {
    this.hit('eventsByChamp');
    return this.listings.find((l) => l.events.some((e) => e.champId === champId)) ?? { events: [] };
  }

  async eventDetails(eventId: number): Promise<AEventDetails> {
    this.hit('eventDetails');
    const d = this.details.find((x) => x.id === eventId);
    if (!d) return { id: eventId, name: '', startDate: '', sport: { id: 0, typeId: 0, name: '' }, champ: { id: 0, name: '' }, category: { id: 0, name: '' }, competitors: [], marketGroups: [], markets: [], childMarkets: [], odds: [] };
    return d;
  }

  async sportMenu(): Promise<ASportMenu> {
    this.hit('sportMenu');
    return fixture<ASportMenu>('sport-menu');
  }

  async liveNow(): Promise<AListResponse> {
    this.hit('liveNow');
    return { events: [] };
  }

  async upcoming(): Promise<AListResponse> {
    this.hit('upcoming');
    return { events: [] };
  }

  async oddsStates(): Promise<AOddState[]> {
    this.hit('oddsStates');
    return [];
  }

  /** Emulates GetEventsByOdds: one per-line market (with sv) + event + entities for each odd. */
  async eventsByOdds(oddIds: number[]): Promise<AListResponse> {
    this.hit('eventsByOdds');
    const out: Required<Pick<AListResponse, 'events' | 'markets' | 'odds' | 'sports' | 'categories' | 'champs' | 'competitors'>> = { events: [], markets: [], odds: [], sports: [], categories: [], champs: [], competitors: [] };
    for (const oddId of oddIds) {
      for (const l of this.listings) {
        const odd = l.odds?.find((o) => o.id === oddId);
        if (!odd) continue;
        const market = l.markets!.find((m) => m.oddIds.includes(oddId))!;
        const ev = l.events.find((e) => e.marketIds.includes(market.id))!;
        push(out, l, { ...ev, marketIds: [market.id] }, { ...market, oddIds: [oddId] }, { ...odd, ...this.oddOverrides.get(oddId) });
      }
      for (const d of this.details) {
        const odd = d.odds.find((o) => o.id === oddId);
        if (!odd || out.odds.some((o) => o.id === oddId)) continue;
        const dm = [...d.markets, ...d.childMarkets].find((m) => (m.desktopOddIds ?? []).flat().includes(oddId))!;
        const line = parseLine(odd.name, dm.typeId === 16 || /h[aá]ndicap/i.test(dm.name) ? 'handicap' : 'total');
        const market: AMarket = { id: dm.id * 10 + 1, typeId: dm.typeId, name: dm.name, oddIds: [oddId], sv: line !== undefined ? String(line) : undefined };
        const listing = this.listings.find((l) => l.events.some((e) => e.id === d.id));
        const ev = listing?.events.find((e) => e.id === d.id) ?? { id: d.id, name: d.name, sportId: d.sport.id, catId: d.category.id, champId: d.champ.id, startDate: d.startDate, status: 0, competitorIds: d.competitors.map((c) => c.id), marketIds: [] };
        push(out, listing ?? { events: [], sports: [d.sport], categories: [d.category], champs: [d.champ], competitors: d.competitors }, { ...ev, marketIds: [market.id] }, market, { ...odd, ...this.oddOverrides.get(oddId) });
      }
    }
    return out;
  }
}

function push(out: any, src: AListResponse, ev: any, market: AMarket, odd: AOdd) {
  out.events.push(ev);
  out.markets.push(market);
  out.odds.push(odd);
  const add = (arr: any[], item: any) => item && !arr.some((x) => x.id === item.id) && arr.push(item);
  add(out.sports, src.sports?.find((s) => s.id === ev.sportId));
  add(out.categories, src.categories?.find((c) => c.id === ev.catId));
  add(out.champs, src.champs?.find((c) => c.id === ev.champId));
  for (const id of ev.competitorIds) add(out.competitors, src.competitors?.find((c) => c.id === id));
}
