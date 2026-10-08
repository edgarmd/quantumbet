/**
 * Betway → the shapes the existing resolvers read (same pattern as Ivibet / 1xBet), so a pick means the same thing
 * in every book. The market table lives in markets.ts; this file only assembles events and details.
 */
import { OddStatus, SPORT_IDS } from '../../altenar/enums.js';
import type { ADetailsMarket, AEventDetails, AOdd } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import { normalizeName } from '../../catalog/normalize.js';
import type { BetwayDetails, BetwayEvent } from './client.js';
import { classify, type BetwaySport } from './markets.js';

/** Where an Altenar-shaped odd came from in Betway (the outcome id is what its betslip buttons carry, `data-outcomeid`). */
export interface BetwayRef {
  eventId: number;
  marketId: number;
  outcomeId: number;
  marketCName: string;
  /** Decimal price when read. */
  odds: number;
}

export type BetwayEventDetails = AEventDetails & { betwayRefs: Record<number, BetwayRef> };

/** Stable 31-bit id for a name (Betway has no numeric league/country ids). */
export function hashId(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 1) || 1;
}

export const groupKey = (g: { SubCategoryCName: string; GroupCName: string }) => `${g.SubCategoryCName}/${g.GroupCName}`;

export function toIndexedEvent(e: BetwayEvent, sport: BetwaySport, now = Date.now()): IndexedEvent | undefined {
  if (!e.HomeTeamName || !e.AwayTeamName) return undefined;
  const home = { id: hashId(e.HomeTeamCName || e.HomeTeamName), name: e.HomeTeamName, norm: normalizeName(e.HomeTeamName) };
  const away = { id: hashId(e.AwayTeamCName || e.AwayTeamName), name: e.AwayTeamName, norm: normalizeName(e.AwayTeamName) };
  const champName = e.GroupName;
  return {
    id: e.Id,
    name: `${home.name} vs. ${away.name}`,
    // the Altenar sport id, so EventResolver (which filters by SPORT_IDS[sport]) works unchanged
    sportId: SPORT_IDS[sport],
    champId: hashId(groupKey(e)),
    catId: hashId(e.SubCategoryCName),
    champName,
    catName: e.SubCategoryName,
    startMs: e.Milliseconds,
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
    raw: { event: e, competitors: [] } as unknown as IndexedEvent['raw'],
    // no list markets: MarketResolver goes straight to the (converted) event details
    markets: [],
    odds: new Map(),
    partial: false,
  };
}

export function toEventDetails(ev: IndexedEvent, d: BetwayDetails, sport: BetwaySport): BetwayEventDetails {
  const byMarket = new Map<number, BetwayDetails['Outcomes']>();
  for (const o of d.Outcomes) {
    if (!o.IsDisplay && o.IsDisplay !== undefined) continue;
    const list = byMarket.get(o.MarketId);
    if (list) list.push(o); else byMarket.set(o.MarketId, [o]);
  }
  const odds: AOdd[] = [];
  const markets: ADetailsMarket[] = [];
  const refs: Record<number, BetwayRef> = {};
  const seen = new Set<string>();
  let nextOdd = 1;
  let nextMarket = 1;
  for (const m of d.Markets) {
    const os = byMarket.get(m.Id);
    if (!os?.length) continue;
    const c = classify(sport, d.Event, m, os);
    if (!c) continue;
    const key = `${c.typeId}|${c.sv ?? ''}|${c.spec.hcp ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const open = !m.IsSuspended && !d.Event.IsSuspended;
    const ids: number[] = [];
    for (const x of c.outcomes) {
      if (!(x.outcome.OddsDecimal > 1)) continue;
      const id = nextOdd++;
      odds.push({ id, typeId: x.typeId, name: x.name, price: x.outcome.OddsDecimal, oddStatus: open && x.outcome.IsActive ? OddStatus.Open : OddStatus.Suspended });
      refs[id] = { eventId: m.EventId, marketId: m.Id, outcomeId: x.outcome.Id, marketCName: m.MarketCName, odds: x.outcome.OddsDecimal };
      ids.push(id);
    }
    if (ids.length) markets.push({ id: nextMarket++, typeId: c.typeId, name: m.Title, desktopOddIds: ids, ...(c.sv !== undefined ? { sv: c.sv } : {}) });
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
    markets,
    childMarkets: [],
    odds,
    betwayRefs: refs,
  };
}
