import { normalizePeriod, type MarketKind, type Period, type SportKey } from '../../model/market.js';
import { SOCCER } from './soccer.js';
import type { MarketSpec } from './spec.js';
import { TENNIS } from './tennis.js';
import { US_SPORTS } from './us-sports.js';

export * from './spec.js';

export const CATALOG: Record<SportKey, MarketSpec[]> = { soccer: SOCCER, tennis: TENNIS, ...US_SPORTS };

const key = (sport: SportKey, kind: MarketKind, period: Period, team?: 'home' | 'away') => `${sport}|${kind}|${normalizePeriod(period)}|${team ?? ''}`;
const BY_KEY = new Map<string, MarketSpec>();
for (const specs of Object.values(CATALOG)) for (const s of specs) BY_KEY.set(key(s.sport, s.kind, s.period, s.team), s);

/** Look up a market spec. Team-scoped markets need `team` ('home'|'away'). */
export function marketSpec(sport: SportKey, kind: MarketKind, period: Period, team?: 'home' | 'away'): MarketSpec | undefined {
  return BY_KEY.get(key(sport, kind, period, team)) ?? (team ? undefined : undefined);
}

/** true when the market exists for this sport/period only as a home/away pair. */
export function isTeamScoped(sport: SportKey, kind: MarketKind, period: Period): boolean {
  return !BY_KEY.has(key(sport, kind, period)) && BY_KEY.has(key(sport, kind, period, 'home'));
}

export function specsFor(sport: SportKey): MarketSpec[] {
  return CATALOG[sport];
}

/** Every spec whose typeId list contains `typeId` for this sport (used to classify observed odds). */
export function specsByTypeId(sport: SportKey, typeId: number): MarketSpec[] {
  return CATALOG[sport].filter((s) => s.typeIds.includes(typeId) || s.milestoneTypeIds?.includes(typeId));
}
