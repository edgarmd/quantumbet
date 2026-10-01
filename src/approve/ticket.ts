/** Pure state machine for a remote confirmation ticket. No I/O — see flow.ts for the orchestration
 * and store/tickets.ts for the persisted row. */
export type { TicketState, TicketRow } from '../store/tickets.js';
import type { TicketState } from '../store/tickets.js';

const TRANSITIONS: Record<TicketState, TicketState[]> = {
  PROPOSED: ['COMBINE_OFFERED', 'CHOOSING_BOOK', 'CHOOSING_AMOUNT', 'EXPIRED', 'DISMISSED'],
  COMBINE_OFFERED: ['CHOOSING_BOOK', 'CHOOSING_AMOUNT', 'EXPIRED', 'DISMISSED'],
  CHOOSING_BOOK: ['CHOOSING_AMOUNT', 'EXPIRED', 'DISMISSED'],
  CHOOSING_AMOUNT: ['AWAITING_CUSTOM_AMOUNT', 'CONFIRMING', 'EXPIRED', 'DISMISSED'],
  AWAITING_CUSTOM_AMOUNT: ['CONFIRMING', 'CHOOSING_AMOUNT', 'EXPIRED', 'DISMISSED'],
  CONFIRMING: ['EXECUTING', 'FAILED', 'EXPIRED'],
  EXECUTING: ['EXECUTED', 'FAILED'],
  EXECUTED: [],
  FAILED: ['PROPOSED'], // "🔄 Regenerar" after a failed execution (e.g. price moved) restarts the ticket
  EXPIRED: ['PROPOSED'], // "🔄 Regenerar", possibly hours later
  DISMISSED: [],
};

export function canTransition(from: TicketState, to: TicketState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** Only the amount button is a human "yes" — CONFIRMING/EXECUTING are system-driven, never a tap. */
export const SKIPS_BOOK_CHOICE = (bookCount: number): boolean => bookCount <= 1;
