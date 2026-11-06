/**
 * Odds comparison across books for the NORMAL flow (remote mode has its own, in src/approve/). Playdoit's
 * price comes from the real preparation the orchestrator already ran; every other active book
 * (QB_BOOKS) is resolved in dryRun only — no cupón is touched anywhere. The message says which book
 * pays more; it never moves the bet by itself (Ivibet's cupón is F3, see docs/casas-de-apuestas.md).
 */
import { formatOdds } from '../altenar/odds.js';
import type { BookEngine, BookId } from '../books/types.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { whyNot } from '../present/cards.js';

export interface BookPrice {
  book: BookId;
  /** Combined price for a parlay, the selection price for a single; undefined = not available there. */
  price?: number;
  /** Why it isn't available (not found, not offered, error…). */
  reason?: string;
  /** What was matched in that book (single bets): "Dinamarca vs. Portugal · Más de 2.5". */
  label?: string;
  /** How the house combines it: «Crear apuesta» (Playdoit) / «Bet Builder» (Novibet) for legs of the same match. */
  tag?: string;
  /** When the line is missing: the lines of that side the book does offer («3.5, 4.5, 5.5»). */
  alts?: string;
  /** Only a nearby line was there («línea 8.5 → 9.5»): the price is for that line, not the tipster's. */
  note?: string;
  /** The failure looks transient (red de la casa, HTTP 403/408/429…), no un "no existe" real: vale la pena ofrecer regenerar. */
  retryable?: boolean;
}

const NAMES: Record<string, string> = { playdoit: 'Playdoit', novibet: 'Novibet', ivibet: 'Ivibet', onexbet: '1xBet', betway: 'Betway' };
const bookName = (b: string) => NAMES[b] ?? b;
const am = (d: number) => formatOdds(d);

export function priceOf(book: BookId, r: BetResult): BookPrice {
  if (r.status === 'READY') {
    const price = r.combined?.priceDecimal ?? (r.legs.length === 1 ? r.legs[0]?.resolved?.selection.priceDecimal : undefined);
    const one = r.legs.length === 1 ? r.legs[0]?.resolved : undefined;
    const label = one?.event?.name ? `${one.event.name} · ${one.selection.name || one.market?.name || ''}`.replace(/\s+/g, ' ').replace(/ · $/, '').trim() : undefined;
    if (price && price > 1) return { book, price, ...(label ? { label } : {}) };
  }
  const bad = r.legs.find((l) => l.status !== 'RESOLVED');
  const why = bad?.error?.message ?? r.error?.message ?? r.status;
  const av = bad?.availability;
  const lines = av?.reason === 'LINE_NOT_OFFERED' ? [...new Set(av.available.filter((o) => o.open && o.side === av.requested.side && o.line !== undefined).map((o) => o.line!))].sort((a, b) => a - b) : [];
  const retryable = (bad?.error?.code === 'NETWORK_ERROR' && bad.error.retryable) || (r.error?.code === 'NETWORK_ERROR' && r.error.retryable) || undefined;
  return { book, reason: r.legs.length > 1 && bad && why && !/^leg \d/.test(why) ? `leg ${bad.index + 1}: ${why}` : why, ...(lines.length ? { alts: lines.slice(0, 6).join(', ') } : {}), ...(retryable ? { retryable } : {}) };
}

/** Telegram lines: one per book, best first, and the recommendation with the extra payout for the stake. */
export function comparisonLines(bet: Bet, prices: BookPrice[]): string[] {
  const ok = prices.filter((p): p is BookPrice & { price: number } => !!p.price).sort((a, b) => b.price - a.price);
  const out = ['⚖️ Cuotas en las casas'];
  for (const p of ok) out.push(`${p === ok[0] && ok.length > 1 ? '✅' : '•'} ${bookName(p.book)}: ${am(p.price)}${p.label ? ` — ${p.label}` : ''}`);
  for (const p of prices.filter((x) => !x.price)) out.push(`✗ ${bookName(p.book)}: ${whyNot(p.reason, p.alts)}`);
  if (ok.length >= 2) {
    const [best, second] = ok as [BookPrice & { price: number }, BookPrice & { price: number }];
    if (best.price === second.price) out.push('Misma cuota en ambas casas.');
    else {
      const pct = ((best.price / second.price - 1) * 100).toFixed(1);
      const stake = bet.stake?.amount;
      const extra = stake ? ` · con $${stake.toFixed(2)} pagaría $${(stake * (best.price - second.price)).toFixed(2)} más` : '';
      out.push(`Conviene ${bookName(best.book)}: +${pct}% sobre ${bookName(second.book)}${extra}`);
    }
  } else if (ok.length === 1 && prices.length > 1) out.push(`Solo disponible en ${bookName(ok[0]!.book)}.`);
  if (ok[0] && !['playdoit', 'novibet', 'ivibet', 'betway'].includes(ok[0].book) && ok.length >= 2) out.push(`En ${bookName(ok[0].book)} se mete a mano (no hay cupón automático).`);
  return out;
}

/** Dry-run `bet` in every other book in parallel; errors become "no disponible" with their reason. */
export async function quoteOtherBooks(bet: Bet, books: Map<BookId, BookEngine>): Promise<BookPrice[]> {
  return Promise.all(
    [...books.entries()].map(async ([book, engine]) => {
      try {
        return priceOf(book, await engine.prepareBet(bet, { dryRun: true }));
      } catch (e) {
        return { book, reason: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}
