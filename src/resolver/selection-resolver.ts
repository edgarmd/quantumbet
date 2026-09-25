/**
 * Picks EXACTLY the requested selection from a market family. Pure functions: no network, no state.
 *
 * Precision rule: the requested (side, line, player, value) must match; if it does not, nothing is
 * returned and the caller reports what is available. There is no "closest line" logic on purpose.
 */
import type { AOdd } from '../altenar/types.js';
import { playerSimilarity } from '../markets/player.js';
import { norm } from '../markets/text.js';
import type { Side } from '../model/market.js';
import type { MarketSpec } from '../markets/catalog/index.js';
import { EngineError } from '../engine/errors.js';

export interface FamilyOption {
  oddId: number;
  odd: AOdd;
  market: { id: number; typeId: number; name: string; sv?: string };
  side?: Side;
  line?: number;
  player?: string;
  /** Odd name as Playdoit shows it ("Más de 2.5", "Xolos (+0.5)", "2:1"). */
  label: string;
  open: boolean;
  milestone?: boolean;
}

export interface Wanted {
  side?: Side;
  line?: number;
  player?: string;
  /** Expected odd names for value markets (already built from the event's team names). */
  values?: string[];
  /** "20+" milestone value for player stats. */
  milestone?: string;
  /** European handicap as Playdoit labels it ("0:1"): matched literally with the side. */
  pair?: string;
}

const EPS = 1e-6;
export const PLAYER_MIN_SCORE = 0.8;
export const PLAYER_MARGIN = 0.08;

/** Exact match of a wanted selection in a family; throws EVENT_AMBIGUOUS-like error for ambiguous players. */
export function selectExact(options: FamilyOption[], spec: MarketSpec, w: Wanted): FamilyOption | undefined {
  let cands = options;
  if (w.milestone) {
    const want = norm(w.milestone).replace(/\s+/g, '');
    cands = cands.filter((o) => o.milestone && norm(o.label).replace(/\s+/g, '') === want);
  } else {
    cands = cands.filter((o) => !o.milestone);
    if (spec.value) {
      const vals = (w.values ?? []).map(normValue);
      return cands.find((o) => vals.includes(normValue(o.label)));
    }
    if (w.side) cands = cands.filter((o) => o.side === w.side);
    if (w.pair) cands = cands.filter((o) => o.label.replace(/\s+/g, '').endsWith(`(${w.pair})`));
    else if (spec.line && w.line !== undefined) cands = cands.filter((o) => o.line !== undefined && Math.abs(o.line - w.line!) < EPS);
    else if (!spec.line && w.line !== undefined && spec.player) cands = cands.filter((o) => o.line !== undefined && Math.abs(o.line - w.line!) < EPS);
  }
  if (spec.player) {
    if (!w.player) return undefined;
    const scored = cands.map((o) => ({ o, s: o.player ? playerSimilarity(w.player!, o.player) : 0 })).filter((x) => x.s >= PLAYER_MIN_SCORE);
    if (!scored.length) return undefined;
    scored.sort((a, b) => b.s - a.s);
    const best = scored[0]!;
    // O/U props need the line the tip gave: never pick one on its behalf
    if (!w.milestone && w.line === undefined && spec.sides.over) return undefined;
    const rival = scored.find((x) => x.o.player !== best.o.player && best.s - x.s < PLAYER_MARGIN - 1e-9);
    if (rival) {
      throw new EngineError('EVENT_AMBIGUOUS', `player "${w.player}" is ambiguous: "${best.o.player}" vs "${rival.o.player}"`, {
        retryable: false,
        details: { candidates: [best, rival].map((x) => ({ player: x.o.player, score: +x.s.toFixed(3) })) },
      });
    }
    return best.o;
  }
  return cands[0];
}

/** Players present in a family that look like the requested one (for error messages). */
export function nearPlayers(options: FamilyOption[], player: string): string[] {
  const seen = new Map<string, number>();
  for (const o of options) if (o.player) seen.set(o.player, Math.max(seen.get(o.player) ?? 0, playerSimilarity(player, o.player)));
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p]) => p);
}

function normValue(s: string): string {
  return norm(s)
    .replace(/\s*[-–]\s*/g, ':')
    .replace(/\s*:\s*/g, ':')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*&\s*/g, ' y ')
    .replace(/\bsi\b/g, 'si')
    .replace(/\s+/g, ' ')
    .trim();
}
