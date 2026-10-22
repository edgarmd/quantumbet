/**
 * Novibet → the shapes the existing resolvers read (same pattern as Betway / Ivibet / 1xBet), so a pick means
 * the same thing in every book. The market table lives in markets.ts; this file only assembles events and details.
 */
import { OddStatus, SPORT_IDS } from '../../altenar/enums.js';
import type { ADetailsMarket, AEventDetails, AOdd } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import { normalizeName } from '../../catalog/normalize.js';
import { hashId } from '../betway/convert.js';
import type { MarketFilterAlias, NovibetFeedSport, NovibetMarket, NovibetMatch } from './feed.js';
import { classify } from './markets.js';

/** Where an Altenar-shaped odd came from in Novibet (what the cupón needs to find the selection again). */
export interface NovibetRef {
  eventId: number;
  marketId: number;
  /** Novibet's short selection code inside the market (`1`, `X`, `O`, `Y`, `1X`…). */
  code: string;
  /** Text of the selection as the page shows it (`Más de 2.5`, a team name): how the cupón finds its button. */
  caption: string;
  /** Feed category the market came from = the tab of the match page that renders it (slip.ts TAB_BY_ALIAS). */
  alias: MarketFilterAlias;
  sysname: string;
  /** Decimal price when read. */
  odds: number;
  /** What the betslip's `toggleitem` needs (the Bet Builder pricer adds legs by these). */
  betInstanceId?: string;
  marketInstanceId?: number;
}

export type NovibetEventDetails = AEventDetails & { novibetRefs: Record<number, NovibetRef> };

export function toIndexedEvent(m: NovibetMatch, now = Date.now(), sport: NovibetFeedSport = 'soccer'): IndexedEvent | undefined {
  if (!m.home || !m.away) return undefined;
  const home = { id: hashId(m.home), name: m.home, norm: normalizeName(m.home) };
  const away = { id: hashId(m.away), name: m.away, norm: normalizeName(m.away) };
  const champName = m.competition;
  return {
    id: m.eventId,
    name: `${home.name} vs. ${away.name}`,
    // the Altenar sport id, so EventResolver (which filters by SPORT_IDS[sport]) works unchanged
    sportId: SPORT_IDS[sport],
    champId: m.competitionId,
    catId: hashId(m.region),
    champName,
    catName: m.region,
    startMs: m.startDateTimeUnix > 1e12 ? m.startDateTimeUnix : Date.parse(m.startDateTimeUtc),
    isLive: false,
    status: 0,
    isEsport: false,
    home,
    away,
    flags: {
      women: home.norm.flags.women || away.norm.flags.women || /femenil|women|mujeres|\(f\)|\(w\)/i.test(champName),
      youth: home.norm.flags.youth || away.norm.flags.youth || /\bsub[\s-]?\d{2}|\bu[\s-]?\d{2}\b|juvenil|youth/i.test(champName),
      reserve: home.norm.flags.reserve || away.norm.flags.reserve || /reserv/i.test(champName),
    },
    fetchedAt: now,
    raw: { event: m, competitors: [] } as unknown as IndexedEvent['raw'],
    // no list markets: MarketResolver goes straight to the (converted) event details
    markets: [],
    odds: new Map(),
    partial: false,
  };
}

export function toEventDetails(ev: IndexedEvent, markets: NovibetMarket[]): NovibetEventDetails {
  const odds: AOdd[] = [];
  const outMarkets: ADetailsMarket[] = [];
  const refs: Record<number, NovibetRef> = {};
  const seen = new Set<string>();
  let nextOdd = 1;
  let nextMarket = 1;
  for (const m of markets) {
    const c = classify(m, ev.home.name, ev.away.name);
    if (!c) continue;
    const key = `${c.typeId}|${c.sv ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ids: number[] = [];
    for (const x of c.outcomes) {
      if (!(x.selection.price > 1)) continue;
      const id = nextOdd++;
      odds.push({ id, typeId: x.typeId, name: x.name, price: x.selection.price, oddStatus: x.selection.isAvailable ? OddStatus.Open : OddStatus.Suspended });
      refs[id] = { eventId: ev.id, marketId: m.marketId, code: x.selection.code, caption: x.selection.caption, alias: m.filterAlias, sysname: m.sysname, odds: x.selection.price, ...(x.selection.id ? { betInstanceId: x.selection.id, marketInstanceId: m.marketInstanceId ?? m.marketId } : {}) };
      ids.push(id);
    }
    if (ids.length) outMarkets.push({ id: nextMarket++, typeId: c.typeId, name: m.caption.replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim(), desktopOddIds: ids, ...(c.sv !== undefined ? { sv: c.sv } : {}) });
  }
  return {
    id: ev.id,
    name: ev.name,
    startDate: new Date(ev.startMs).toISOString(),
    sport: { id: ev.sportId, name: '' } as AEventDetails['sport'],
    champ: { id: ev.champId, name: ev.champName } as AEventDetails['champ'],
    category: { id: ev.catId, name: ev.catName } as AEventDetails['category'],
    competitors: [],
    marketGroups: [],
    markets: outMarkets,
    childMarkets: [],
    odds,
    novibetRefs: refs,
  };
}
