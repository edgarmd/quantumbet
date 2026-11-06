/**
 * One extraction → the bets it really is. Usually one; «separate_singles» = one single per leg; and, since 2026-11-06, legs with
 * different `bet_group` = one bet per group (a single X2 and a 3-leg «Crear apuesta» posted together by Rey Analista came out
 * as ONE 4-leg parlay). Each piece keeps the message-level fields; a group's combined odds are not known (the house prices it).
 */
import type { Extraction } from './schema.js';

export function splitExtraction(x: Extraction): Extraction[] {
  const groups = [...new Set(x.legs.map((l) => l.bet_group ?? 0))];
  if (x.legs.length > 1 && groups.length > 1) {
    return groups.sort((a, b) => a - b).map((g) => {
      const legs = x.legs.filter((l) => (l.bet_group ?? 0) === g);
      return { ...x, legs, bet_type: legs.length > 1 ? 'parlay' : 'single', separate_singles: false, combined_odds_raw: null };
    });
  }
  if (x.separate_singles && x.legs.length > 1) return x.legs.map((l) => ({ ...x, bet_type: 'single', separate_singles: false, legs: [l], combined_odds_raw: null }));
  return [x];
}
