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

export interface BookPrice {
  book: BookId;
  /** Combined price for a parlay, the selection price for a single; undefined = not available there. */
  price?: number;
  /** Why it isn't available (not found, not offered, error…). */
  reason?: string;
  /** What was matched in that book (single bets): "Dinamarca vs. Portugal · Más de 2.5". */
  label?: string;
  /** Only a nearby line was there («línea 8.5 → 9.5»): the price is for that line, not the tipster's. */
  note?: string;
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
  const why = r.error?.message ?? r.legs.find((l) => l.status !== 'RESOLVED')?.error?.message ?? r.status;
  return { book, reason: why };
}

/** Telegram lines: one per book, best first, and the recommendation with the extra payout for the stake. */
export function comparisonLines(bet: Bet, prices: BookPrice[]): string[] {
  const ok = prices.filter((p): p is BookPrice & { price: number } => !!p.price).sort((a, b) => b.price - a.price);
  const out = [`⚖️ Comparación de cuotas (${bet.requestId})`];
  for (const p of ok) out.push(`${p === ok[0] && ok.length > 1 ? '✅' : '•'} ${bookName(p.book)}: ${am(p.price)}${p.label ? ` — ${p.label}` : ''}`);
  for (const p of prices.filter((x) => !x.price)) out.push(`✗ ${bookName(p.book)}: no disponible — ${(p.reason ?? '').slice(0, 120)}`);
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
  if (ok[0] && ok[0].book !== 'playdoit' && ok.length >= 2) out.push(`El cupón preparado es el de Playdoit; en ${bookName(ok[0].book)} se mete a mano (su cupón automático aún no está activado).`);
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
