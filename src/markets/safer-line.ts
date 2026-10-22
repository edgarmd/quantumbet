/**
 * When a tipster's exact line isn't offered, pick the nearest available alternative that gives the
 * backed side EQUAL OR MORE margin than requested — never less, even if that means a worse price. Pure
 * and book-agnostic: works off `AvailabilityReport`/`MarketOption` (src/model/result.ts), which every
 * book's resolver already produces when a line isn't found (see src/resolver/market-resolver.ts for
 * Playdoit and — through the same resolver over converted data — Ivibet, src/books/ivibet/engine.ts).
 *
 * Direction of "more margin": a handicap always gets safer by going higher (the resolver already
 * normalizes the line's sign from the backed side's perspective — see market-resolver.ts `lineOf` —
 * so this holds regardless of which side is the favourite). A total gets safer by moving AWAY from the
 * number being bet past: `under` wants a higher threshold, `over` wants a lower one.
 */
import { OU_KINDS, type MarketKind, type Side } from '../model/market.js';
import type { Bet } from '../model/bet.js';
import type { AvailabilityReport, BetResult, MarketOption } from '../model/result.js';

const EPS = 1e-6;

export interface SaferLineChoice {
  option: MarketOption;
  requestedLine: number;
  /** option.line - requestedLine, signed so its meaning depends on the market (not a plain "better/worse" magnitude). */
  deltaLine: number;
}

function saferIsHigher(kind: MarketKind, side: Side | undefined): boolean {
  if (OU_KINDS.has(kind)) return side === 'under';
  return true; // handicap-family kinds: the resolver already oriented the sign to the backed side
}

/**
 * Only applies when the report says the line itself wasn't offered (`LINE_NOT_OFFERED`) — any other
 * reason (market/selection not offered, suspended, …) isn't something a different line can fix, so this
 * returns undefined and callers should report "not available" as-is, same as today.
 */
export function pickSaferLine(av: AvailabilityReport): SaferLineChoice | undefined {
  if (av.reason !== 'LINE_NOT_OFFERED') return undefined;
  const { side, line, kind } = av.requested;
  if (line === undefined) return undefined;

  const sameSide = av.available.filter((o) => o.open && o.side === side && o.line !== undefined);
  if (!sameSide.length) return undefined;

  const higher = saferIsHigher(kind, side);
  const safer = sameSide.filter((o) => (higher ? o.line! > line + EPS : o.line! < line - EPS));
  if (!safer.length) return undefined; // never substitute a line that gives LESS margin

  safer.sort((a, b) => Math.abs(a.line! - line) - Math.abs(b.line! - line) || b.priceDecimal - a.priceDecimal);
  const best = safer[0]!;
  return { option: best, requestedLine: line, deltaLine: +(best.line! - line).toFixed(3) };
}

const fmtLine = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));
const signed = (n: number) => `${n > 0 ? '+' : ''}${fmtLine(n)}`;

/** In words: «más de 2.5 en vez de 3.5: no tiene 3.5 y esta es más fácil de ganar». */
function explain(side: string | undefined, kind: string, from: number, to: number): string {
  if (side === 'over' || side === 'under') return `${side === 'over' ? 'más' : 'menos'} de ${fmtLine(to)} en vez de ${fmtLine(from)}: no tiene ${fmtLine(from)} y esta es más fácil de ganar`;
  void kind;
  return `${signed(to)} en vez de ${signed(from)}: no tiene ${signed(from)} y esta da más ventaja`;
}

/**
 * The same bet with each leg whose LINE is missing in this book moved to its safer neighbour (pickSaferLine), or undefined
 * when some failed leg cannot be fixed that way (other market, no safer line, event not found…). `note` says what changed.
 */
export function saferBet(bet: Bet, r: BetResult): { bet: Bet; note: string } | undefined {
  const failed = r.legs.filter((l) => l.status !== 'RESOLVED');
  if (r.status === 'READY' || !failed.length) return undefined;
  const legs = [...bet.legs];
  const notes: string[] = [];
  for (const l of failed) {
    const s = l.availability ? pickSaferLine(l.availability) : undefined;
    const leg = legs[l.index];
    if (!s || s.option.line === undefined || !leg) return undefined;
    legs[l.index] = { ...leg, selection: { ...leg.selection, line: s.option.line } };
    notes.push(`${bet.legs.length > 1 ? `pierna ${l.index + 1}: ` : ''}${explain(l.availability!.requested.side, l.availability!.requested.kind, s.requestedLine, s.option.line)}`);
  }
  return { bet: { ...bet, legs }, note: notes.join(' · ') };
}
