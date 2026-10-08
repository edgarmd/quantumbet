/**
 * The ticket of a DRAFT book (1xBet, and Betway when its browser cupón is not available): everything the user needs to
 * place the bet by hand in the house — what to pick, the price, the stake, the expected payout and the link to the event.
 * Pure text (Telegram HTML); nothing here touches a house.
 */
import { decimalToAmericanDisplay, formatAmerican } from '../altenar/odds.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { escapeHtml } from '../notify/notifier.js';

export interface DraftTicketInput {
  /** Display name of the house ("1xBet"). */
  house: string;
  bet: Bet;
  result: BetResult;
  amount: number;
  /** One link per leg's event (de-duplicated here). */
  urls?: string[];
  /** Extra lines (e.g. "cupón armado en tu navegador"). */
  notes?: string[];
}

const am = (d: number) => `${formatAmerican(decimalToAmericanDisplay(d))} (${d.toFixed(2)})`;
const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;

/** Lines of the ticket, or undefined when the result has no price (nothing to place). */
export function draftTicket({ house, bet, result, amount, urls = [], notes = [] }: DraftTicketInput): string[] | undefined {
  const legs = result.legs.map((l) => l.resolved).filter((x): x is NonNullable<typeof x> => !!x);
  const price = result.combined?.priceDecimal ?? (legs.length === 1 ? legs[0]!.selection.priceDecimal : undefined);
  if (!legs.length || !price || price <= 1) return undefined;
  const lines = [`🎫 <b>Ticket ${escapeHtml(house)}</b> · ${bet.type === 'parlay' ? `parlay de ${legs.length}` : 'sencilla'} (borrador: la colocas tú)`];
  for (const r of legs) {
    lines.push(`• ${escapeHtml(r.event.name)} — ${escapeHtml(r.market.name.replace(/\s+/g, ' '))}: <b>${escapeHtml(r.selection.name)}</b> @ ${am(r.selection.priceDecimal)}`);
  }
  if (legs.length > 1) lines.push(`Cuota combinada ${am(price)}`);
  lines.push(`Monto ${money(amount)} · pago estimado ${money(amount * price)} (ganancia ${money(amount * (price - 1))})`);
  for (const u of [...new Set(urls.filter(Boolean))]) lines.push(`🔗 ${escapeHtml(u)}`);
  for (const n of notes) lines.push(n);
  return lines;
}
