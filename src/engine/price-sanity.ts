/**
 * Cuota de la casa MUY lejos de la del pick = casi siempre otra apuesta (auditoría 2026-11-09: MK BETS tarjetas «más de 1.5» @1.90
 * cotizada como «más de 2.5» @3.10; Dm7 «Más 1,5 goles» @1.50 leída como «menos de 1.5» @3.14). Sin IA: se compara con la cuota de la
 * captura y, si se aleja más de MAX_PCT, la alerta va a revisión en vez de salir lista.
 */
import { formatOdds } from '../altenar/odds.js';
import type { BetResult } from '../model/result.js';

export const MAX_PCT = 35;

export function priceFarFromTip(result: BetResult, maxPct = MAX_PCT): string[] {
  if (result.status !== 'READY') return [];
  const out: string[] = [];
  for (const l of result.legs) {
    const t = l.resolved?.tip;
    if (t && Math.abs(t.deltaPct) > maxPct) out.push(`La cuota de la casa (${formatOdds(l.resolved!.selection.priceDecimal)}) está muy lejos de la del pick (${formatOdds(t.priceDecimal)}): puede ser otra línea o mercado`);
  }
  const c = result.combined;
  if (!out.length && c?.tipDecimal && c.deltaPct !== undefined && Math.abs(c.deltaPct) > maxPct) out.push(`La cuota combinada de la casa (${formatOdds(c.priceDecimal)}) está muy lejos de la del pick (${formatOdds(c.tipDecimal)}): puede ser otra línea o mercado`);
  return out;
}
