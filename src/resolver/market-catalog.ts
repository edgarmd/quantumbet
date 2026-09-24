import { SelectionType as S } from '../altenar/enums.js';
import type { MarketKind, Period, Side, SportKey } from '../model/bet.js';

export type LineKind = 'total' | 'handicap';

export interface MarketSpec {
  /** Candidate market.typeId values (first = preferred). */
  typeIds: number[];
  /** Required when several periods share a typeId (e.g. quarters 303/236). Tested on market.name. */
  namePattern?: RegExp;
  /** Allowed sides → odd.typeId values. */
  sides: Partial<Record<Side, number[]>>;
  lineKind?: LineKind;
}

const WIN2 = { home: [S.Home], away: [S.Away] };
const WIN3 = { home: [S.Home], draw: [S.Draw], away: [S.Away] };
const DC = { home_or_draw: [S.HomeOrDraw], home_or_away: [S.HomeOrAway], draw_or_away: [S.DrawOrAway] };
const OU = { over: [S.Over], under: [S.Under] };
const HCP = { home: [S.HandicapHome], away: [S.HandicapAway] };
const YN = { yes: [S.Yes], no: [S.No] };

const m = (typeIds: number[], sides: MarketSpec['sides'], extra: Partial<MarketSpec> = {}): MarketSpec => ({ typeIds, sides, ...extra });
const total = (typeIds: number[], extra: Partial<MarketSpec> = {}) => m(typeIds, OU, { lineKind: 'total', ...extra });
const hcp = (typeIds: number[], extra: Partial<MarketSpec> = {}) => m(typeIds, HCP, { lineKind: 'handicap', ...extra });

type PeriodTable = Partial<Record<Period, Partial<Record<MarketKind, MarketSpec | { home: MarketSpec; away: MarketSpec }>>>>;

const Q = {
  q1: /\b(primer|1(er|º|\.º)?)\s+cuarto\b/i,
  q2: /\b(segundo|2(do|º|\.º)?)\s+cuarto\b/i,
  q3: /\b(tercer|3(er|º|\.º)?)\s+cuarto\b/i,
};

const soccerFull = {
  moneyline: m([1], WIN2),
  match_result: m([1], WIN3),
  double_chance: m([10], DC),
  draw_no_bet: m([11], WIN2),
  total: total([18]),
  handicap: hcp([16]),
  btts: m([29], YN),
  team_total: { home: total([19]), away: total([20]) },
};

const usQuarter = (p: RegExp) => ({
  moneyline: m([302], WIN2, { namePattern: p }),
  draw_no_bet: m([302], WIN2, { namePattern: p }),
  match_result: m([235], WIN3, { namePattern: p }),
  handicap: hcp([303], { namePattern: p }),
  total: total([236], { namePattern: p }),
});

const usHalfAndQuarters: PeriodTable = {
  first_half: {
    moneyline: m([64], WIN2),
    draw_no_bet: m([64], WIN2),
    match_result: m([60], WIN3),
    handicap: hcp([66]),
    total: total([68]),
    team_total: { home: total([69]), away: total([70]) },
  },
  q1: usQuarter(Q.q1),
  q2: usQuarter(Q.q2),
  q3: usQuarter(Q.q3),
  q4: { moneyline: m([613], WIN2), draw_no_bet: m([613], WIN2), handicap: hcp([614]), total: total([615]) },
};

export const MARKET_CATALOG: Record<SportKey, PeriodTable> = {
  soccer: {
    full_game: soccerFull,
    regulation: soccerFull,
    first_half: {
      moneyline: m([60], WIN2),
      match_result: m([60], WIN3),
      double_chance: m([63], DC),
      draw_no_bet: m([64], WIN2),
      handicap: hcp([66]),
      total: total([68]),
      btts: m([75], YN),
      team_total: { home: total([69]), away: total([70]) },
    },
    second_half: {
      moneyline: m([83], WIN2),
      match_result: m([83], WIN3),
      double_chance: m([85], DC),
      draw_no_bet: m([86], WIN2),
      handicap: hcp([88]),
      total: total([90]),
      btts: m([95], YN),
      team_total: { home: total([91]), away: total([92]) },
    },
  },
  american_football: {
    full_game: { moneyline: m([219], WIN2), handicap: hcp([223]), total: total([225]), team_total: { home: total([227]), away: total([228]) } },
    ...usHalfAndQuarters,
  },
  basketball: {
    full_game: { moneyline: m([219], WIN2), handicap: hcp([223]), total: total([225]), team_total: { home: total([227]), away: total([228]) } },
    ...usHalfAndQuarters,
  },
  baseball: {
    full_game: { moneyline: m([251], WIN2), handicap: hcp([256]), total: total([258]), team_total: { home: total([260]), away: total([261]) } },
  },
  ice_hockey: {
    full_game: {
      moneyline: m([406], WIN2),
      handicap: hcp([410]),
      total: total([412]),
      team_total: { home: total([414]), away: total([415]) },
      match_result: m([1], WIN3),
      draw_no_bet: m([11], WIN2),
      double_chance: m([10], DC),
      btts: m([29], YN),
    },
    regulation: { match_result: m([1], WIN3), moneyline: m([1], WIN2), draw_no_bet: m([11], WIN2), total: total([18]), double_chance: m([10], DC), btts: m([29], YN) },
    first_period: { match_result: m([443], WIN3), handicap: hcp([460]), total: total([446]), btts: m([452], YN), double_chance: m([529], DC) },
  },
  tennis: {
    full_game: { moneyline: m([186], WIN2), handicap: hcp([187]), total: total([189]) },
    first_set: { moneyline: m([202], WIN2), handicap: hcp([203]), total: total([204]) },
  },
};

/** Look up the market spec. `team` selects home/away variants for team_total. */
export function marketSpec(sport: SportKey, kind: MarketKind, period: Period, team?: 'home' | 'away'): MarketSpec | undefined {
  const entry = MARKET_CATALOG[sport]?.[period]?.[kind];
  if (!entry) return undefined;
  if ('typeIds' in entry) return entry;
  return team ? entry[team] : undefined;
}
