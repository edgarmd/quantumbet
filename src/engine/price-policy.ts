import { decimalToAmericanDisplay, formatAmerican, priceDeltaPct, samePrice } from '../altenar/odds.js';

export type PricePolicy = { mode: 'any' | 'min_decimal' | 'max_drop_pct'; value?: number };

export interface PriceDecision {
  accept: boolean;
  changed: boolean;
  deltaPct?: number;
  reason: string;
}

/** Decide whether the current price is acceptable against the tip price and the configured policy. */
export function evaluatePrice(current: number, tip: number | undefined, policy: PricePolicy): PriceDecision {
  if (!(current > 1) || !Number.isFinite(current)) return { accept: false, changed: true, reason: `invalid current price ${current}` };
  const fmt = (d: number) => (d > 1 ? `${d.toFixed(3)} (${formatAmerican(decimalToAmericanDisplay(d))})` : String(d));
  if (policy.mode === 'min_decimal') {
    const min = policy.value ?? 1;
    const deltaPct = tip ? priceDeltaPct(tip, current) : undefined;
    return { accept: current >= min - 1e-9, changed: tip ? !samePrice(tip, current) : false, deltaPct, reason: `current ${fmt(current)} vs min ${min}` };
  }
  if (tip === undefined) return { accept: true, changed: false, reason: `current ${fmt(current)} (no tip price)` };
  const deltaPct = priceDeltaPct(tip, current);
  const changed = !samePrice(tip, current);
  if (policy.mode === 'max_drop_pct') {
    const maxDrop = policy.value ?? 0;
    return { accept: deltaPct >= -maxDrop - 1e-9 || !changed, changed, deltaPct, reason: `tip ${fmt(tip)} → ${fmt(current)} (${deltaPct.toFixed(2)}%, max drop ${maxDrop}%)` };
  }
  return { accept: true, changed, deltaPct, reason: `tip ${fmt(tip)} → ${fmt(current)} (${deltaPct.toFixed(2)}%)` };
}
