/** Builds the active books from config and resolves a pick across all of them in parallel (dry-run
 * only — this never touches any cupón). Used by the Telegram ticket flow (Fase 2) to compare odds. */
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import type { BookEngine, BookId } from './types.js';

export function activeBookIds(env: NodeJS.ProcessEnv = process.env): BookId[] {
  const list = (env.QB_BOOKS || 'playdoit').split(',').map((s) => s.trim()).filter(Boolean) as BookId[];
  return list.length ? list : ['playdoit'];
}

export interface BookQuote {
  book: BookId;
  result: BetResult;
}

/** Resolves `bet` in dry-run mode against every engine given, in parallel. A book that errors is
 * simply absent from the result (never throws) — the caller treats "not in the list" as unavailable. */
export async function resolveAcrossBooks(bet: Bet, books: Map<BookId, BookEngine>): Promise<BookQuote[]> {
  const settled = await Promise.allSettled([...books.entries()].map(async ([id, engine]) => ({ book: id, result: await engine.prepareBet(bet, { dryRun: true }) })));
  return settled.filter((s): s is PromiseFulfilledResult<BookQuote> => s.status === 'fulfilled').map((s) => s.value);
}
