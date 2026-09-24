/** Odds conversions. The feed always sends decimal prices; Playdoit displays American (truncated). */

export function americanToDecimal(american: number): number {
  if (Math.abs(american) < 100) throw new RangeError(`invalid American odds ${american}`);
  return american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
}

/** Exact American value (not rounded). */
export function decimalToAmerican(decimal: number): number {
  if (!(decimal > 1)) throw new RangeError(`invalid decimal odds ${decimal}`);
  return decimal >= 2 ? (decimal - 1) * 100 : -100 / (decimal - 1);
}

/** American value as displayed by Playdoit (truncated toward zero): 3.6667 → +266, 1.4 → -250. */
export function decimalToAmericanDisplay(decimal: number): number {
  return Math.trunc(Number(decimalToAmerican(decimal).toFixed(6)));
}

export function formatAmerican(american: number): string {
  return american > 0 ? `+${american}` : `${american}`;
}

export function toDecimal(odds: { format: 'american' | 'decimal'; value: number }): number {
  return odds.format === 'decimal' ? odds.value : americanToDecimal(odds.value);
}

/** Signed % change from `from` to `to` in decimal odds (negative = worse for the bettor). */
export function priceDeltaPct(from: number, to: number): number {
  return ((to - from) / from) * 100;
}

/**
 * Two decimal prices are "the same" when their American display is identical or they differ by less
 * than 0.2%. Tips quote truncated American values, so exact equality in decimal is too strict.
 */
export function samePrice(a: number, b: number): boolean {
  return decimalToAmericanDisplay(a) === decimalToAmericanDisplay(b) || Math.abs(priceDeltaPct(a, b)) < 0.2;
}
