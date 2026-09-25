/**
 * Parlay rules that can be checked BEFORE touching the betslip (pure functions).
 * Source: docs/investigacion/08-parlays-en-playdoit.md — two selections of the same event cannot be
 * combined in Playdoit's Parlay tab (the SDK silently falls back to "System" with 0 bets).
 */
import { decimalToAmericanDisplay } from '../altenar/odds.js';
import { EngineError } from './errors.js';

export const MIN_LEG_PRICE = 1.01;

export interface ParlayLeg {
  index: number;
  eventId: number;
  eventName: string;
  oddId: number;
}

/** Returns one error per incompatible leg (both legs of a same-event pair are reported). */
export function parlayConflicts(legs: ParlayLeg[]): EngineError[] {
  const errors: EngineError[] = [];
  const byEvent = new Map<number, ParlayLeg[]>();
  for (const l of legs) byEvent.set(l.eventId, [...(byEvent.get(l.eventId) ?? []), l]);
  for (const group of byEvent.values()) {
    if (group.length < 2) continue;
    const idx = group.map((g) => g.index + 1).join(', ');
    for (const l of group) {
      errors.push(new EngineError('PARLAY_INCOMPATIBLE', `legs ${idx} are on the same event ("${l.eventName}"): Playdoit cannot combine them in a parlay`, {
        stage: 'parlay.check', retryable: false, leg: l.index, details: { eventId: l.eventId, legs: group.map((g) => g.index) },
      }));
    }
  }
  const byOdd = new Map<number, ParlayLeg[]>();
  for (const l of legs) byOdd.set(l.oddId, [...(byOdd.get(l.oddId) ?? []), l]);
  for (const group of byOdd.values()) {
    if (group.length < 2) continue;
    for (const l of group.slice(1)) {
      if (errors.some((e) => e.leg === l.index)) continue;
      errors.push(new EngineError('PARLAY_INCOMPATIBLE', `leg ${l.index + 1} repeats the selection of leg ${group[0]!.index + 1}`, { stage: 'parlay.check', retryable: false, leg: l.index }));
    }
  }
  return errors;
}

/** Combined decimal price of a parlay = product of the leg prices (verified on Playdoit's betslip). */
export function combinedPrice(prices: number[]): number {
  return prices.reduce((a, p) => a * p, 1);
}

export function combinedView(prices: number[], tip?: number) {
  const priceDecimal = +combinedPrice(prices).toFixed(4);
  const out: { priceDecimal: number; priceAmerican: number; tipDecimal?: number; deltaPct?: number } = { priceDecimal, priceAmerican: decimalToAmericanDisplay(priceDecimal) };
  if (tip !== undefined) {
    out.tipDecimal = +tip.toFixed(4);
    out.deltaPct = +(((priceDecimal - tip) / tip) * 100).toFixed(2);
  }
  return out;
}

/** Parse Playdoit's displayed American total ("+1925", "-150") to decimal. */
export function americanTextToDecimal(text: string | undefined): number | undefined {
  const m = text?.replace(/\s+/g, '').match(/^([+-]\d{3,7})$/);
  if (!m) return undefined;
  const a = Number(m[1]);
  return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
}
