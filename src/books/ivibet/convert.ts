/**
 * Ivibet feed → the shapes the existing (Playdoit) resolvers already understand, so Ivibet is matched
 * with EXACTLY the same team-matching and market rules — no second implementation to drift.
 *
 * Why this works: Ivibet's markets are Sportradar UOF (`vendorMarketId` + `specifiers` + outcome id),
 * and Playdoit/Altenar's market typeIds and selection typeIds are the same UOF numbers (1 = 1X2,
 * 18 = total, 16 = Asian handicap, 29 = BTTS, 219/223/225 basketball, 186–189 tennis…; outcomes 1/2/3,
 * 12/13, 74/76, 9/10/11, 1714/1715 — src/markets/catalog, src/altenar/enums.ts). One exception, handled
 * in `outcomeTypeId`: UOF two-way winners use outcomes 4/5 where Altenar uses 1/3.
 *
 * Lines follow the Altenar conventions MarketResolver expects: `sv` carries the line (handicap from the
 * home side), composite with the period number ("40.5|1", tennis "1|9.5"), and odd names carry the line
 * from the selection's point of view ("Más de 2.5", "Portugal (+1)", "Dinamarca (0:2)").
 */
import { OddStatus, SPORT_IDS } from '../../altenar/enums.js';
import type { ADetailsMarket, AEventDetails, AOdd } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import { normalizeName } from '../../catalog/normalize.js';
import type { SportKey } from '../../model/market.js';
import type { IvibetCategory, IvibetCompetitor, IvibetEvent, IvibetLeague, IvibetMarket } from './feed.js';

/** Where an Altenar-shaped odd came from in Ivibet (needed later to build a real cupón, F3). */
export interface IvibetOddRef {
  /** Ivibet event id (the one coupon/add expects). */
  eventId: number;
  marketId: number;
  vendorMarketId: number;
  specifiers: string | null;
  outcomeId: number;
  outcomeType: number;
}

export type IvibetDetails = AEventDetails & { ivibetRefs: Record<number, IvibetOddRef> };

export const ivibetStartMs = (time: string) => Date.parse(`${time.replace(' ', 'T')}Z`);

export function toIndexedEvent(e: IvibetEvent, sport: SportKey, names: { competitors: Map<number, IvibetCompetitor>; leagues: Map<number, IvibetLeague>; categories: Map<number, IvibetCategory> }, now = Date.now()): IndexedEvent | undefined {
  const c1 = names.competitors.get(e.competitor1Id);
  const c2 = names.competitors.get(e.competitor2Id);
  if (!c1?.name || !c2?.name) return undefined;
  const champName = names.leagues.get(e.leagueId)?.name ?? '';
  const catName = names.categories.get(e.sportCategoryId)?.name ?? '';
  const home = { id: c1.id, name: c1.name, norm: normalizeName(c1.name) };
  const away = { id: c2.id, name: c2.name, norm: normalizeName(c2.name) };
  return {
    id: e.id,
    name: `${c1.name} vs. ${c2.name}`,
    // the Altenar sport id, so EventResolver (which filters by SPORT_IDS[sport]) works unchanged
    sportId: SPORT_IDS[sport],
    champId: e.leagueId,
    catId: e.sportCategoryId,
    champName,
    catName,
    startMs: ivibetStartMs(e.time),
    isLive: false,
    status: e.status,
    isEsport: false,
    home,
    away,
    // same rules as catalog/event-index.ts
    flags: {
      women: home.norm.flags.women || away.norm.flags.women || /femenil|women|mujeres|\(f\)/i.test(champName),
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

export function parseSpecifiers(s: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (s ?? '').split('|')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

const PERIOD_KEYS: Array<[string, string]> = [['quarternr', 'cuarto'], ['setnr', 'set'], ['periodnr', 'periodo'], ['inningnr', 'entrada'], ['halfnr', 'mitad'], ['gamenr', 'juego'], ['mapnr', 'mapa']];

/** Ivibet-only ids for some feeds, same structure as the UOF market (specifier + outcomes): "Asian
 *  Handicap" → 16, "Asian total" → 18 (names from /api/market-descriptions). Validated by price against
 *  Playdoit (tools/debug/ivibet-validate.ts). Listed AFTER the standard markets so UOF wins on a tie. */
export const MARKET_ALIASES: Readonly<Record<number, number>> = { 10015: 16, 10007: 18 };

/** UOF two-way winners (outcomes {4,5}) → Altenar home/away (1/3). Everything else is the same id. */
export function outcomeTypeId(outcomeId: number, siblings: number[]): number {
  const twoWay = siblings.length === 2 && siblings.includes(4) && siblings.includes(5);
  if (twoWay) return outcomeId === 4 ? 1 : outcomeId === 5 ? 3 : outcomeId;
  return outcomeId;
}

const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

/** Display name of a selection, in the format MarketResolver's `parseLine` reads (line from the selection's side). */
export function oddName(typeId: number, spec: Record<string, string>, home: string, away: string): string {
  const total = spec.total;
  const hcp = spec.hcp;
  const hcpNum = hcp !== undefined && /^[+-]?\d+(\.\d+)?$/.test(hcp) ? Number(hcp) : undefined;
  switch (typeId) {
    case 1: return home;
    case 2: return 'Empate';
    case 3: return away;
    case 9: return `${home} o empate`;
    case 10: return `${home} o ${away}`;
    case 11: return `empate o ${away}`;
    case 12: return total !== undefined ? `Más de ${total}` : 'Más';
    case 13: return total !== undefined ? `Menos de ${total}` : 'Menos';
    case 74: return 'Sí';
    case 76: return 'No';
    case 70: return 'Impar';
    case 72: return 'Par';
    case 1714: return hcpNum !== undefined ? `${home} (${signed(hcpNum)})` : home;
    case 1715: return hcpNum !== undefined ? `${away} (${signed(-hcpNum)})` : away;
    case 1711: return hcp !== undefined ? `${home} (${hcp})` : home;
    case 1712: return hcp !== undefined ? `Empate (${hcp})` : 'Empate';
    case 1713: return hcp !== undefined ? `${away} (${hcp})` : away;
    default: return '';
  }
}

/**
 * Converts the markets of one Ivibet event to AEventDetails. Only UOF markets with a numeric id and
 * outcomes with a numeric id are kept (player/variant markets with "sr:…" outcome ids are skipped —
 * they are reported as "not offered", never guessed).
 */
export function toEventDetails(ev: IndexedEvent, markets: IvibetMarket[], marketNames: Map<number, string> = new Map(), sport?: SportKey): IvibetDetails {
  const odds: AOdd[] = [];
  const outMarkets: ADetailsMarket[] = [];
  const refs: Record<number, IvibetOddRef> = {};
  let nextOdd = 1;
  let nextMarket = 1;
  const vendor = (m: IvibetMarket) => Number(m.vendorMarketId);
  const ordered = [...markets.filter((m) => !(vendor(m) in MARKET_ALIASES)), ...markets.filter((m) => vendor(m) in MARKET_ALIASES)];
  for (const m of ordered) {
    const typeId = MARKET_ALIASES[vendor(m)] ?? vendor(m);
    if (!Number.isInteger(typeId)) continue;
    const spec = parseSpecifiers(m.specifiers);
    const period = PERIOD_KEYS.find(([k]) => spec[k] !== undefined);
    const line = spec.total ?? (spec.hcp !== undefined && !spec.hcp.includes(':') ? spec.hcp : undefined);
    const n = period ? spec[period[0]] : undefined;
    const sv = line !== undefined ? (n !== undefined ? (sport === 'tennis' ? `${n}|${line}` : `${line}|${n}`) : line) : n;
    const base = (marketNames.get(m.id) ?? '').replace(/\{[^}]+\}/g, (t) => {
      const k = t.slice(1, -1).replace(/^[!+$-]+/, '');
      return spec[k] ?? '';
    }).replace(/\s+/g, ' ').trim();
    const name = period ? `${n}º ${period[1]}${base ? ` - ${base}` : ''}` : base;
    const siblings = m.outcomes.map((o) => Number(o.vendorOutcomeId ?? o.id)).filter(Number.isInteger);
    const ids: number[] = [];
    for (const o of m.outcomes) {
      const oid = Number(o.vendorOutcomeId ?? o.id);
      if (!Number.isInteger(oid) || !(o.odds > 1)) continue;
      const t = outcomeTypeId(oid, siblings);
      const id = nextOdd++;
      odds.push({ id, typeId: t, name: oddName(t, spec, ev.home.name, ev.away.name), price: o.odds, oddStatus: m.status === 1 && o.active === 1 ? OddStatus.Open : OddStatus.Suspended });
      refs[id] = { eventId: ev.id, marketId: m.id, vendorMarketId: vendor(m), specifiers: m.specifiers, outcomeId: oid, outcomeType: o.type ?? 1 };
      ids.push(id);
    }
    if (ids.length) outMarkets.push({ id: nextMarket++, typeId, name, desktopOddIds: ids, ...(sv !== undefined ? { sv } : {}) });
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
    ivibetRefs: refs,
  };
}
