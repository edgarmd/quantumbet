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

/**
 * American value as displayed by Playdoit (truncated toward zero): 3.6667 → +266, 1.4 → -250.
 * Display only: a closed/removed selection comes with price 0 — that is 0 here, never an exception
 * (on 2026-10-01 a closed odd reaching this through a prepare timeout crashed the 24/7 process).
 */
export function decimalToAmericanDisplay(decimal: number): number {
  if (!(decimal > 1)) return 0;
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

/**
 * Odds as written by a tipster → decimal. American ("-120", "+105"), decimal ("1.83", "1,83"),
 * fractional ("5/6"). Returns undefined when not interpretable with confidence (never guesses).
 */
export function parseOddsText(raw: string | undefined | null): { decimal: number; format: 'american' | 'decimal' | 'fractional'; american?: number } | undefined {
  if (!raw) return undefined;
  const s = raw.trim().replace(/\s+/g, '').replace(/^@/, '').replace(',', '.');
  let m = s.match(/^([+-])(\d{3,5})$/);
  if (m) {
    const a = Number(`${m[1]}${m[2]}`);
    return { decimal: +americanToDecimal(a).toFixed(4), format: 'american', american: a };
  }
  m = s.match(/^(\d+)\/(\d+)$/);
  if (m && Number(m[2]!) > 0) return { decimal: +(1 + Number(m[1]!) / Number(m[2]!)).toFixed(4), format: 'fractional' };
  m = s.match(/^\d+(\.\d+)?$/);
  if (m) {
    const v = Number(s);
    if (v > 1 && v < 1000) return { decimal: +v.toFixed(4), format: 'decimal' };
    // bare "110"/"150" are American without sign only when ≥ 100 and no decimal point: ambiguous → reject
  }
  return undefined;
}

/**
 * How odds are SHOWN to the person (messages, tickets, comparisons): `QB_ODDS_FORMAT` = decimal (default — the user's choice,
 * 2026-10-16: «siempre en decimal») | american | both. Stored data keeps both (`priceDecimal` / `priceAmerican`); this only
 * affects text.
 */
export type OddsFormat = 'decimal' | 'american' | 'both';
export function oddsFormat(env: NodeJS.ProcessEnv = process.env): OddsFormat {
  const v = (env.QB_ODDS_FORMAT ?? 'decimal').trim().toLowerCase();
  return v === 'american' || v === 'both' ? v : 'decimal';
}

/** 1.77 · 13.25 · 1.001 (three decimals only when the price really has them: «1.001» must not read as «1.00»). */
export function formatDecimal(d: number): string {
  return Math.abs(d * 100 - Math.round(d * 100)) < 1e-6 ? d.toFixed(2) : d.toFixed(3);
}

export function formatOdds(d: number, fmt: OddsFormat = oddsFormat()): string {
  if (!(d > 1)) return '—';
  if (fmt === 'decimal') return formatDecimal(d);
  const a = formatAmerican(decimalToAmericanDisplay(d));
  return fmt === 'american' ? a : `${a} (${formatDecimal(d)})`;
}
