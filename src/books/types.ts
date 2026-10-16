/**
 * Minimal structural contract so a future multi-book caller (the Telegram ticket flow) can ask
 * "resolve this in every active book" without depending on each engine's concrete class. Deliberately
 * small: `PlaydoitEngine` already satisfies this today, with zero changes (TypeScript structural
 * typing) — see docs/casas-de-apuestas.md §3 for the fuller `Bookmaker` contract this is a safe subset
 * of. The full contract (feed/markets/slip split, ids-with-book, SQLite migration) is deferred until a
 * second real integration (this one) proves what shape it actually needs.
 */
import type { EventEmitter } from 'node:events';
import type { BetResult } from '../model/result.js';

export type BookId = 'playdoit' | 'ivibet' | 'onexbet' | 'betway' | 'novibet';

export interface PrepareOpts {
  hold?: boolean;
  dryRun?: boolean;
}

/** No `id` field on purpose: a book's identity is the key it's stored under in the registry's
 * `Map<BookId, BookEngine>` (see registry.ts) — requiring an own `id` property would force a change to
 * `PlaydoitEngine` just to satisfy this interface, which the project deliberately avoids (see
 * docs/casas-de-apuestas.md §3/F0: no touching PlaydoitEngine's shape until a second real integration
 * shows what's actually needed). */
export interface BookEngine {
  readonly events: EventEmitter;
  prepareBet(input: unknown, opts?: PrepareOpts): Promise<BetResult>;
  health(): Promise<Record<string, unknown>>;
  start(opts?: { browser?: boolean; index?: boolean }): Promise<void>;
  stop(): Promise<void>;
}
