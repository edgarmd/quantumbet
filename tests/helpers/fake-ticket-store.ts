import type { TicketStorePort } from '../../src/approve/flow.js';
import { newTicketId, type TicketRow, type TicketState } from '../../src/store/tickets.js';

const OPEN_STATES: TicketState[] = ['PROPOSED', 'COMBINE_OFFERED', 'CHOOSING_BOOK', 'CHOOSING_AMOUNT', 'AWAITING_CUSTOM_AMOUNT'];

/** In-memory stand-in for TicketStore (which needs real SQLite) — same public shape (TicketStorePort),
 * so flow.ts can't tell the difference. Used by tests only. */
export class FakeTicketStore implements TicketStorePort {
  rows = new Map<string, TicketRow>();

  create(row: { id: string; betId: string; quotes: unknown; expiresAt?: string; combinedBetId?: string; regeneratedFrom?: string }): TicketRow {
    const now = new Date().toISOString();
    const full: TicketRow = {
      id: row.id, bet_id: row.betId, combined_bet_id: row.combinedBetId ?? null, regenerated_from: row.regeneratedFrom ?? null,
      state: 'PROPOSED', created_at: now, updated_at: now, expires_at: row.expiresAt ?? null, message_id: null,
      chosen_book: null, chosen_stake: null, chosen_price: null, quotes_json: JSON.stringify(row.quotes),
      combine_json: null, result_detail_json: null, executed_at: null,
    };
    this.rows.set(row.id, full);
    return full;
  }

  get(id: string) {
    return this.rows.get(id);
  }

  setState(id: string, state: TicketState, detail?: unknown): void {
    const r = this.rows.get(id);
    if (!r) return;
    r.state = state;
    r.updated_at = new Date().toISOString();
    if (detail !== undefined) r.result_detail_json = JSON.stringify(detail);
  }

  setMessage(id: string, messageId: string): void {
    const r = this.rows.get(id);
    if (r) r.message_id = messageId;
  }

  choose(id: string, choice: { book?: string; stake?: number; price?: number }): void {
    const r = this.rows.get(id);
    if (!r) return;
    if (choice.book !== undefined) r.chosen_book = choice.book;
    if (choice.stake !== undefined) r.chosen_stake = choice.stake;
    if (choice.price !== undefined) r.chosen_price = choice.price;
  }

  regenerate(id: string, quotes: unknown, expiresAt: string | undefined): void {
    const r = this.rows.get(id);
    if (!r) return;
    r.state = 'PROPOSED';
    r.quotes_json = JSON.stringify(quotes);
    r.expires_at = expiresAt ?? null;
    r.chosen_book = null;
    r.chosen_stake = null;
    r.chosen_price = null;
    r.combine_json = null;
    r.result_detail_json = null;
  }

  setExecuted(id: string, detail: unknown): void {
    const r = this.rows.get(id);
    if (!r) return;
    r.state = 'EXECUTED';
    r.executed_at = new Date().toISOString();
    r.result_detail_json = JSON.stringify(detail);
  }

  expiredOpen(nowIso: string): TicketRow[] {
    return [...this.rows.values()].filter((r) => r.expires_at && r.expires_at <= nowIso && OPEN_STATES.includes(r.state));
  }

  log(): void {}
}

export { newTicketId };
