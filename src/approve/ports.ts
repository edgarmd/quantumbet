/**
 * Two small ports so the ticket flow (flow.ts) never imports a concrete engine directly. `adapter.ts`
 * implements both over whichever books are configured (src/books/registry.ts) — today that can
 * already be both Playdoit and Ivibet (QB_BOOKS=playdoit,ivibet), not just Playdoit, since Ivibet's F1
 * (dryRun) landed the same night as this. `confirmPlacement` is Fase 3: deliberately unimplemented
 * (throws) until a book's real placement endpoint is identified and explicitly wired — see
 * docs/casas-de-apuestas.md §1.1.1 and docs/archivo/PROGRESO-hasta-2026-10-02.md 2026-10-01.
 */
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import type { BookId } from '../books/types.js';

export interface BookQuote {
  book: BookId;
  result: BetResult;
  /** Real account balance for this book, when known. Never a config fallback — undefined means "not
   * read yet for this book", shown to the user as such instead of a made-up number. */
  balance?: number;
}

export interface MultiBookResolver {
  /** Dry-run resolve `bet` against every active book, in parallel. Never touches any cupón. */
  resolveAll(bet: Bet): Promise<BookQuote[]>;
}

export interface BookExecutor {
  /** Leaves the real cupón READY+retained for a human to click — today's behaviour, unchanged. */
  prepareReal(book: BookId, bet: Bet, opts: { hold: boolean }): Promise<BetResult>;
  /** Fase 3: the one real click, gated behind a fresh ticket approval. Not implemented yet for any
   * book — see the file header. */
  confirmPlacement(book: BookId, requestId: string, approval: { ticketId: string }): Promise<{ placed: boolean; betResult: BetResult }>;
}
