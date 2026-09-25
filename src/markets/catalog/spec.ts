import { SelectionType as S } from '../../altenar/enums.js';
import type { MarketKind, Period, Side, SportKey } from '../../model/market.js';

export type LineKind = 'total' | 'handicap' | 'euro_handicap';
export type ValueKind = 'score' | 'ht_ft' | 'result_btts' | 'result_total' | 'total_btts';
export type Priority = 'P0' | 'P1' | 'P2';

/**
 * One canonical market (sport × kind × period [× team]) and how Playdoit represents it.
 * Built from the live feed (docs/investigacion/09-catalogo-de-mercados.md).
 */
export interface MarketSpec {
  sport: SportKey;
  kind: MarketKind;
  period: Period;
  /** Team-scoped markets split by side (team totals, clean sheet…). */
  team?: 'home' | 'away';
  /** Candidate market.typeId values (first = preferred). */
  typeIds: number[];
  /** Required when several periods share a typeId (quarters, sets). Tested on market.name. */
  namePattern?: RegExp;
  /** side → odd.typeId values. */
  sides: Partial<Record<Side, number[]>>;
  line?: LineKind;
  /** Where the player name is: in the odd name ("TJ Shorts (VAL) Más De 15.5") or in the market name ("Goleador - Raphinha (BRA)"). */
  player?: 'odd' | 'market';
  /** "N+" milestone markets for the same stat (selection.value "20+"). */
  milestoneTypeIds?: number[];
  /** Selection chosen by value instead of side. */
  value?: ValueKind;
  /** Present in list payloads (fast path, no event details needed). */
  inIndex?: boolean;
  priority: Priority;
  /** Playdoit display names (es) and common English names — shown to users and used to seed aliases. */
  labels: string[];
}

export const WIN2 = { home: [S.Home], away: [S.Away] };
export const WIN3 = { home: [S.Home], draw: [S.Draw], away: [S.Away] };
export const DC = { home_or_draw: [S.HomeOrDraw], home_or_away: [S.HomeOrAway], draw_or_away: [S.DrawOrAway] };
export const OU = { over: [S.Over], under: [S.Under] };
export const HCP = { home: [S.HandicapHome], away: [S.HandicapAway] };
export const EHCP = { home: [S.EuroHandicapHome], draw: [S.EuroHandicapDraw], away: [S.EuroHandicapAway] };
export const YN = { yes: [S.Yes], no: [S.No] };
export const OE = { odd: [70], even: [72] };
export const PLAYER_OU = { over: [2501], under: [2502] };
export const SCORER = { first: [2090], last: [2091], anytime: [2092] };

type Base = Pick<MarketSpec, 'sport' | 'period'>;
type Extra = Partial<Omit<MarketSpec, 'sport' | 'period' | 'kind' | 'typeIds' | 'sides'>> & { labels?: string[] };

/** Small builder so catalog tables stay readable. */
export function builder(base: Base) {
  const mk = (kind: MarketKind, typeIds: number[], sides: MarketSpec['sides'], extra: Extra = {}): MarketSpec => ({
    ...base,
    kind,
    typeIds,
    sides,
    priority: extra.priority ?? 'P0',
    labels: extra.labels ?? [],
    ...extra,
  });
  return {
    m: mk,
    total: (kind: MarketKind, typeIds: number[], extra: Extra = {}) => mk(kind, typeIds, OU, { line: 'total', ...extra }),
    hcp: (kind: MarketKind, typeIds: number[], extra: Extra = {}) => mk(kind, typeIds, HCP, { line: 'handicap', ...extra }),
    /** home/away pair of a team-scoped market. */
    pair: (kind: MarketKind, home: number[], away: number[], sides: MarketSpec['sides'], extra: Extra = {}): MarketSpec[] => [
      mk(kind, home, sides, { ...extra, team: 'home' }),
      mk(kind, away, sides, { ...extra, team: 'away' }),
    ],
  };
}

/** Name patterns for periods that share one typeId. */
export const PERIOD_NAME: Partial<Record<Period, RegExp>> = {
  q1: /\b(primer|1(er|º|\.º)?)\s+cuarto\b/i,
  q2: /\b(segundo|2(do|º|\.º)?)\s+cuarto\b/i,
  q3: /\b(tercer|3(er|º|\.º)?)\s+cuarto\b/i,
  set_1: /\b(primer|primero|1(er|º)?)\s+set\b/i,
  set_2: /\b(segundo|2(do|º)?)\s+set\b/i,
  set_3: /\b(tercer|tercero|3(er|º)?)\s+set\b/i,
  set_4: /\b(cuarto|4(to|º)?)\s+set\b/i,
  set_5: /\b(quinto|5(to|º)?)\s+set\b/i,
};
