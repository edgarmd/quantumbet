import type { Store } from './db.js';
import { nowIso } from './db.js';

/**
 * Remote confirmation ticket lifecycle (src/approve/ticket.ts has the pure state machine):
 *   PROPOSED → (COMBINE_OFFERED) → CHOOSING_BOOK → CHOOSING_AMOUNT → AWAITING_CUSTOM_AMOUNT
 *            → CONFIRMING → EXECUTING → EXECUTED | FAILED
 *   (any state) → EXPIRED → (tkregen) → PROPOSED again, same row, new expires_at
 *   (any state) → DISMISSED
 */
export type TicketState =
  | 'PROPOSED' | 'COMBINE_OFFERED' | 'CHOOSING_BOOK' | 'CHOOSING_AMOUNT' | 'AWAITING_CUSTOM_AMOUNT'
  | 'CONFIRMING' | 'EXECUTING' | 'EXECUTED' | 'FAILED' | 'EXPIRED' | 'DISMISSED';

export interface TicketRow {
  id: string;
  bet_id: string;
  combined_bet_id: string | null;
  regenerated_from: string | null;
  state: TicketState;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  message_id: string | null;
  chosen_book: string | null;
  chosen_stake: number | null;
  chosen_price: number | null;
  quotes_json: string;
  combine_json: string | null;
  result_detail_json: string | null;
  executed_at: string | null;
}

let seq = 0;
/** `tk` + time-ordered base36 + a per-process counter, so two tickets created in the same millisecond
 * (unlikely, but a parlay fan-out could do it) never collide. */
export function newTicketId(now = Date.now()): string {
  seq = (seq + 1) % 1296; // base36^2
  return `tk${now.toString(36)}${seq.toString(36).padStart(2, '0')}`;
}

export class TicketStore {
  constructor(private readonly store: Store) {}

  create(row: { id: string; betId: string; quotes: unknown; expiresAt?: string; combinedBetId?: string; regeneratedFrom?: string }): TicketRow {
    const now = nowIso();
    this.store.run(
      `INSERT INTO tickets (id, bet_id, combined_bet_id, regenerated_from, state, created_at, updated_at, expires_at, quotes_json)
       VALUES (?, ?, ?, ?, 'PROPOSED', ?, ?, ?, ?)`,
      row.id, row.betId, row.combinedBetId ?? null, row.regeneratedFrom ?? null, now, now, row.expiresAt ?? null, JSON.stringify(row.quotes),
    );
    return this.get(row.id)!;
  }

  get(id: string): TicketRow | undefined {
    return this.store.get<TicketRow>('SELECT * FROM tickets WHERE id = ?', id);
  }

  setState(id: string, state: TicketState, detail?: unknown): void {
    const now = nowIso();
    this.store.run('UPDATE tickets SET state = ?, updated_at = ?' + (detail !== undefined ? ', result_detail_json = ?' : '') + ' WHERE id = ?', ...(detail !== undefined ? [state, now, JSON.stringify(detail), id] : [state, now, id]));
  }

  setMessage(id: string, messageId: string): void {
    this.store.run('UPDATE tickets SET message_id = ?, updated_at = ? WHERE id = ?', messageId, nowIso(), id);
  }

  choose(id: string, choice: { book?: string; stake?: number; price?: number }): void {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (choice.book !== undefined) { sets.push('chosen_book = ?'); vals.push(choice.book); }
    if (choice.stake !== undefined) { sets.push('chosen_stake = ?'); vals.push(choice.stake); }
    if (choice.price !== undefined) { sets.push('chosen_price = ?'); vals.push(choice.price); }
    if (!sets.length) return;
    sets.push('updated_at = ?');
    vals.push(nowIso(), id);
    this.store.run(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`, ...vals);
  }

  setCombine(id: string, combineJson: unknown): void {
    this.store.run('UPDATE tickets SET combine_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(combineJson), nowIso(), id);
  }

  regenerate(id: string, quotes: unknown, expiresAt: string | undefined): void {
    const now = nowIso();
    this.store.run(
      `UPDATE tickets SET state = 'PROPOSED', quotes_json = ?, expires_at = ?, chosen_book = NULL, chosen_stake = NULL, chosen_price = NULL, combine_json = NULL, result_detail_json = NULL, updated_at = ? WHERE id = ?`,
      JSON.stringify(quotes), expiresAt ?? null, now, id,
    );
  }

  setExecuted(id: string, detail: unknown): void {
    const now = nowIso();
    this.store.run("UPDATE tickets SET state = 'EXECUTED', executed_at = ?, result_detail_json = ?, updated_at = ? WHERE id = ?", now, JSON.stringify(detail), now, id);
  }

  /** Tickets whose window passed but are still in a "waiting on the human" state — the sweep moves
   * these to EXPIRED. Terminal states (EXECUTED/FAILED/DISMISSED/EXPIRED) are left alone. */
  expiredOpen(nowIsoStr: string): TicketRow[] {
    return this.store.all<TicketRow>(
      `SELECT * FROM tickets WHERE expires_at IS NOT NULL AND expires_at <= ?
       AND state IN ('PROPOSED','COMBINE_OFFERED','CHOOSING_BOOK','CHOOSING_AMOUNT','AWAITING_CUSTOM_AMOUNT')`,
      nowIsoStr,
    );
  }

  log(ticketId: string, stage: string, detail?: unknown): void {
    this.store.defer(() => this.store.run('INSERT INTO ticket_log (ticket_id, ts, stage, detail_json) VALUES (?, ?, ?, ?)', ticketId, nowIso(), stage, JSON.stringify(detail ?? null)));
  }

  getFlag(key: string): string | undefined {
    return this.store.get<{ value: string }>('SELECT value FROM kv_flags WHERE key = ?', key)?.value;
  }

  setFlag(key: string, value: string): void {
    this.store.run('INSERT INTO kv_flags (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', key, value, nowIso());
  }
}
