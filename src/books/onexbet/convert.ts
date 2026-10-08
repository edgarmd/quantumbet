/**
 * 1xBet feed → the shapes the existing (Playdoit) resolvers already understand, exactly as Ivibet does
 * (src/books/ivibet/convert.ts), so a pick means the same thing in every book: same team scoring, orientation,
 * flags, ambiguity margin and line rules, no second matcher to drift.
 *
 * 1xBet describes a market by (group id, selection type, parameter). The table below translates the groups
 * we can read reliably into the Altenar/UOF market and selection ids of src/markets/catalog. Verified on
 * live data (2026-10-07): double chance is exactly the price implied by the 1X2 (1.52 vs 1/(1/2.877+1/3.24) =
 * 1.524), totals rise with the line for "over", handicaps pair T7 (home) with T8 (away, opposite line).
 * Anything not in the table (player markets, periods, corners…) is simply not offered here — reported as
 * unavailable, never guessed.
 *
 *   soccer      G1  1X2 (T1/T2/T3)            → 1   | G8 double chance (T4/T5/T6) → 10 | G19 BTTS (T180/T181) → 29
 *   all         G17 total (T9 over/T10 under) → 18 · 225 · 189 · 258 (soccer/basketball/tennis/baseball)
 *   all         G2  handicap (T7 home/T8 away)→ 16 · 223 · 187 · 256
 *   soccer/bsk/baseball  G15/G62 team totals (T11/T12, T13/T14) → 19/20 · 227/228 · 260/261
 *   basketball  G101 winner incl. OT (T401/T402) → 219 | tennis G1 (T1/T3) → 186 | baseball G1 (T1/T3) → 251
 */
import { OddStatus, SPORT_IDS } from '../../altenar/enums.js';
import type { ADetailsMarket, AEventDetails, AOdd } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import { normalizeName } from '../../catalog/normalize.js';
import type { SportKey } from '../../model/market.js';
import { oddName } from '../ivibet/convert.js';
import type { OneXEvent, OneXGameEvents, OneXGroup, OneXOutcome, OneXSportKey } from './feed.js';

/** Where an Altenar-shaped odd came from in 1xBet (what a future real cupón needs to add exactly this selection). */
export interface OneXBetRef {
  /** Feed id of the event (`gameEvents` / cupón expect this one). */
  gameId: number;
  groupId: number;
  type: number;
  parameter?: number;
  /** Decimal price when read. */
  cf: number;
}

export type OneXDetails = AEventDetails & { onexRefs: Record<number, OneXBetRef> };

const TOTAL: Record<OneXSportKey, number> = { soccer: 18, basketball: 225, tennis: 189, baseball: 258 };
const HANDICAP: Record<OneXSportKey, number> = { soccer: 16, basketball: 223, tennis: 187, baseball: 256 };
const TEAM_TOTAL: Partial<Record<OneXSportKey, [number, number]>> = { soccer: [19, 20], basketball: [227, 228], baseball: [260, 261] };
const WINNER: Record<OneXSportKey, number> = { soccer: 1, basketball: 219, tennis: 186, baseball: 251 };

const NAMES: Record<number, string> = {
  1: 'Resultado Final (Tiempo Regular)', 10: 'Doble oportunidad', 29: 'Ambos equipos marcan', 18: 'Total', 16: 'Hándicap Asiatico', 19: 'Total de goles', 20: 'Total de goles',
  60: '1ª mitad - 1x2', 63: '1ª mitad - Doble oportunidad', 66: '1ª mitad - Hándicap Asiatico', 68: '1ª mitad - total', 69: '1ª mitad - total', 70: '1ª mitad - total', 75: '1ª mitad - Ambos equipos marcan',
  83: '2ª mitad - 1x2', 85: '2ª mitad - Doble oportunidad', 88: '2ª mitad - Hándicap Asiatico', 90: '2ª mitad - total', 91: '2ª mitad - total', 92: '2ª mitad - total', 95: '2ª mitad - Ambos equipos marcan',
  166: 'Total Tiros De Esquina', 177: '1ª mitad - Total Tiros De Esquina',
  219: 'Ganador (incl. prórroga)', 225: 'Totales (incl. prórroga)', 223: 'Hándicap (incl. prórroga)', 227: 'Totales (incl. prórroga)', 228: 'Totales (incl. prórroga)',
  186: 'Ganador', 189: 'Total juegos', 187: 'Hándicap de juego', 251: 'Ganador (incl. extra innings)', 258: 'Total de carreras', 256: 'Run line', 260: 'Team Total', 261: 'Team Total',
};

interface Pick {
  typeId: number;
  cf: number;
  ref: { groupId: number; type: number; parameter?: number };
}
interface Built {
  typeId: number;
  sv?: string;
  odds: Pick[];
}

/** `-0` → `0`, so a 0 line prints "0". */
const num = (n: number) => (n === 0 ? 0 : n);

function byLine(group: OneXGroup, overType: number, underType: number): Array<{ line: number; over?: OneXOutcome; under?: OneXOutcome }> {
  const lines = new Map<number, { line: number; over?: OneXOutcome; under?: OneXOutcome }>();
  for (const o of group.events.flat()) {
    if (o.type !== overType && o.type !== underType) continue;
    const line = num(o.parameter ?? 0);
    const cur = lines.get(line) ?? { line };
    if (o.type === overType) cur.over = o;
    else cur.under = o;
    lines.set(line, cur);
  }
  return [...lines.values()];
}

type Period = 'full' | 'h1' | 'h2';
/** Soccer market type ids by period (src/markets/catalog/soccer.ts): the same group semantics hold inside a half. */
const SOC_BY_PERIOD: Record<'winner' | 'dc' | 'btts' | 'total' | 'hcp', Record<Period, number>> & { teamTotal: [Record<Period, number>, Record<Period, number>] } = {
  winner: { full: 1, h1: 60, h2: 83 },
  dc: { full: 10, h1: 63, h2: 85 },
  btts: { full: 29, h1: 75, h2: 95 },
  total: { full: 18, h1: 68, h2: 90 },
  hcp: { full: 16, h1: 66, h2: 88 },
  teamTotal: [{ full: 19, h1: 69, h2: 91 }, { full: 20, h1: 70, h2: 92 }],
};
/** Corner totals (G17 inside the "Tiros de esquina" sub-games): full match / first half; no catalog entry for the second half. */
const CORNERS: Record<Period, number> = { full: 166, h1: 177, h2: 0 };

export interface MarketContext {
  period?: Period;
  /** The groups belong to a corners sub-game: only the total (G17) is read. */
  corners?: boolean;
}

/** Translates the groups of one event (or one sub-game) into resolver-ready markets (only the ones in the table above). */
export function buildMarkets(sport: OneXSportKey, groups: OneXGroup[], ctx: MarketContext = {}): Built[] {
  const period: Period = ctx.period ?? 'full';
  // other sports: full game only (their halves/quarters are not in the verified table)
  if (period !== 'full' && sport !== 'soccer') return [];
  if (ctx.corners) {
    if (sport !== 'soccer' || !CORNERS[period]) return [];
    const out: Built[] = [];
    for (const g of groups.filter((x) => x.groupId === 17)) {
      for (const l of byLine(g, 9, 10)) {
        const odds: Pick[] = [];
        if (l.over && l.over.cf > 1) odds.push({ typeId: 12, cf: l.over.cf, ref: { groupId: 17, type: 9, parameter: l.line } });
        if (l.under && l.under.cf > 1) odds.push({ typeId: 13, cf: l.under.cf, ref: { groupId: 17, type: 10, parameter: l.line } });
        if (odds.length) out.push({ typeId: CORNERS[period], sv: String(l.line), odds });
      }
    }
    return out;
  }
  const out: Built[] = [];
  const seen = new Set<string>();
  const add = (key: string, b: Built) => { if (b.odds.length && !seen.has(key)) { seen.add(key); out.push(b); } };
  const single = (g: OneXGroup, map: Record<number, number>, typeId: number) => {
    const odds: Pick[] = [];
    for (const o of g.events.flat()) {
      const sel = map[o.type];
      if (sel !== undefined && o.cf > 1) odds.push({ typeId: sel, cf: o.cf, ref: { groupId: g.groupId, type: o.type } });
    }
    add(`${g.groupId}`, { typeId, odds });
  };
  for (const g of groups) {
    switch (g.groupId) {
      case 1:
        if (sport === 'soccer') single(g, { 1: 1, 2: 2, 3: 3 }, SOC_BY_PERIOD.winner[period]);
        else single(g, { 1: 1, 3: 3 }, WINNER[sport]);
        break;
      case 101:
        if (sport === 'basketball') single(g, { 401: 1, 402: 3 }, WINNER.basketball);
        break;
      case 8:
        if (sport === 'soccer') single(g, { 4: 9, 5: 10, 6: 11 }, SOC_BY_PERIOD.dc[period]);
        break;
      case 19:
        if (sport === 'soccer') single(g, { 180: 74, 181: 76 }, SOC_BY_PERIOD.btts[period]);
        break;
      case 17:
        for (const l of byLine(g, 9, 10)) {
          const odds: Pick[] = [];
          if (l.over && l.over.cf > 1) odds.push({ typeId: 12, cf: l.over.cf, ref: { groupId: 17, type: 9, parameter: l.line } });
          if (l.under && l.under.cf > 1) odds.push({ typeId: 13, cf: l.under.cf, ref: { groupId: 17, type: 10, parameter: l.line } });
          add(`17|${l.line}`, { typeId: sport === 'soccer' ? SOC_BY_PERIOD.total[period] : TOTAL[sport], sv: String(l.line), odds });
        }
        break;
      case 15:
      case 62: {
        const pair = sport === 'soccer' ? ([SOC_BY_PERIOD.teamTotal[0][period], SOC_BY_PERIOD.teamTotal[1][period]] as [number, number]) : TEAM_TOTAL[sport];
        if (!pair) break;
        const home = g.groupId === 15;
        for (const l of byLine(g, home ? 11 : 13, home ? 12 : 14)) {
          const odds: Pick[] = [];
          if (l.over && l.over.cf > 1) odds.push({ typeId: 12, cf: l.over.cf, ref: { groupId: g.groupId, type: l.over.type, parameter: l.line } });
          if (l.under && l.under.cf > 1) odds.push({ typeId: 13, cf: l.under.cf, ref: { groupId: g.groupId, type: l.under.type, parameter: l.line } });
          add(`${g.groupId}|${l.line}`, { typeId: pair[home ? 0 : 1], sv: String(l.line), odds });
        }
        break;
      }
      case 2: {
        // T7 = home with its own line, T8 = away with ITS line (the opposite one): key both by the home line
        const lines = new Map<number, { home?: OneXOutcome; away?: OneXOutcome }>();
        for (const o of g.events.flat()) {
          if (o.type !== 7 && o.type !== 8) continue;
          const own = o.parameter ?? 0;
          const line = num(o.type === 7 ? own : 0 - own);
          const cur = lines.get(line) ?? {};
          if (o.type === 7) cur.home = o; else cur.away = o;
          lines.set(line, cur);
        }
        for (const [line, v] of lines) {
          const odds: Pick[] = [];
          if (v.home && v.home.cf > 1) odds.push({ typeId: 1714, cf: v.home.cf, ref: { groupId: 2, type: 7, parameter: v.home.parameter } });
          if (v.away && v.away.cf > 1) odds.push({ typeId: 1715, cf: v.away.cf, ref: { groupId: 2, type: 8, parameter: v.away.parameter } });
          add(`2|${line}`, { typeId: sport === 'soccer' ? SOC_BY_PERIOD.hcp[period] : HANDICAP[sport], sv: String(line), odds });
        }
        break;
      }
      default:
    }
  }
  return out;
}

const SPORT_TO_ALTENAR: Record<OneXSportKey, SportKey> = { soccer: 'soccer', basketball: 'basketball', tennis: 'tennis', baseball: 'baseball' };

export function toIndexedEvent(e: OneXEvent, sport: OneXSportKey, now = Date.now()): IndexedEvent | undefined {
  const n1 = e.opponent1?.fullName;
  const n2 = e.opponent2?.fullName;
  if (!n1 || !n2) return undefined;
  const champName = e.liga.nameEng ?? e.liga.name;
  const catName = e.liga.countryName ?? '';
  const home = { id: e.opponent1.opps?.[0]?.id ?? 0, name: n1, norm: normalizeName(n1) };
  const away = { id: e.opponent2.opps?.[0]?.id ?? 0, name: n2, norm: normalizeName(n2) };
  return {
    id: e.id,
    name: `${n1} vs. ${n2}`,
    // the Altenar sport id, so EventResolver (which filters by SPORT_IDS[sport]) works unchanged
    sportId: SPORT_IDS[SPORT_TO_ALTENAR[sport]],
    champId: e.liga.id,
    catId: e.countryId ?? 0,
    champName,
    catName,
    startMs: e.startTs * 1000,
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

/** Sub-games whose name says what they are: halves ("1.ª mitad") and corners ("Tiros de esquina[. 1.ª mitad]"). */
export function subGameContext(s: { period?: number; subGameName?: string }): MarketContext | undefined {
  const name = (s.subGameName ?? '').toLowerCase();
  const period: Period = s.period === 1 ? 'h1' : s.period === 2 ? 'h2' : 'full';
  if (/esquina/.test(name)) return { period, corners: true };
  if (s.period === 1 && /^1\.?\s*ª\s*mitad$/.test(name)) return { period: 'h1' };
  if (s.period === 2 && /^2\.?\s*ª\s*mitad$/.test(name)) return { period: 'h2' };
  return undefined;
}

export function toEventDetails(ev: IndexedEvent, game: OneXGameEvents, sport: OneXSportKey): OneXDetails {
  const odds: AOdd[] = [];
  const markets: ADetailsMarket[] = [];
  const refs: Record<number, OneXBetRef> = {};
  let nextOdd = 1;
  let nextMarket = 1;
  const sets: Built[] = [
    ...buildMarkets(sport, game.eventGroups),
    ...(game.subGamesForMainGame ?? []).flatMap((s) => {
      const c = subGameContext(s);
      return c ? buildMarkets(sport, s.eventGroups, c) : [];
    }),
  ];
  for (const m of sets) {
    const spec: Record<string, string> = m.sv === undefined ? {} : m.typeId === HANDICAP[sport] || (sport === 'soccer' && [16, 66, 88].includes(m.typeId)) ? { hcp: m.sv } : { total: m.sv };
    const ids: number[] = [];
    for (const p of m.odds) {
      const id = nextOdd++;
      odds.push({ id, typeId: p.typeId, name: oddName(p.typeId, spec, ev.home.name, ev.away.name), price: p.cf, oddStatus: OddStatus.Open });
      refs[id] = { gameId: game.id, groupId: p.ref.groupId, type: p.ref.type, ...(p.ref.parameter !== undefined ? { parameter: p.ref.parameter } : {}), cf: p.cf };
      ids.push(id);
    }
    markets.push({ id: nextMarket++, typeId: m.typeId, name: NAMES[m.typeId] ?? '', desktopOddIds: ids, ...(m.sv !== undefined ? { sv: m.sv } : {}) });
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
    onexRefs: refs,
  };
}
