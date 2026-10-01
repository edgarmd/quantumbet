import { EngineError } from '../engine/errors.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { resolveAcrossBooks } from '../books/registry.js';
import type { BookEngine, BookId } from '../books/types.js';
import type { BookExecutor, BookQuote, MultiBookResolver } from './ports.js';

/** Implements both ports over a live map of book engines (whatever QB_BOOKS configured — see
 * src/books/registry.ts). `confirmPlacement` always throws: Fase 3 isn't wired for any book yet. */
export class BooksAdapter implements MultiBookResolver, BookExecutor {
  constructor(private readonly books: Map<BookId, BookEngine>) {}

  async resolveAll(bet: Bet): Promise<BookQuote[]> {
    return resolveAcrossBooks(bet, this.books);
  }

  async prepareReal(book: BookId, bet: Bet, opts: { hold: boolean }): Promise<BetResult> {
    const engine = this.books.get(book);
    if (!engine) throw new EngineError('INVALID_REQUEST', `book not active: ${book}`, { stage: 'approve.adapter' });
    return engine.prepareBet(bet, { hold: opts.hold });
  }

  async confirmPlacement(book: BookId): Promise<{ placed: boolean; betResult: BetResult }> {
    throw new EngineError('MARKET_NOT_SUPPORTED', `${book}: la colocación real (Fase 3) todavía no está activada — falta identificar su endpoint exacto de colocación`, { stage: 'approve.executor', retryable: false });
  }
}
