import { describe, expect, it } from 'vitest';
import { canTransition, SKIPS_BOOK_CHOICE } from '../../src/approve/ticket.js';

describe('ticket state machine', () => {
  it('allows the normal happy path', () => {
    expect(canTransition('PROPOSED', 'CHOOSING_BOOK')).toBe(true);
    expect(canTransition('CHOOSING_BOOK', 'CHOOSING_AMOUNT')).toBe(true);
    expect(canTransition('CHOOSING_AMOUNT', 'CONFIRMING')).toBe(true);
    expect(canTransition('CONFIRMING', 'EXECUTING')).toBe(true);
    expect(canTransition('EXECUTING', 'EXECUTED')).toBe(true);
  });

  it('allows skipping straight to amount when there is only one book', () => {
    expect(canTransition('PROPOSED', 'CHOOSING_AMOUNT')).toBe(true);
  });

  it('never allows skipping CONFIRMING/EXECUTING (no human tap for those)', () => {
    expect(canTransition('CHOOSING_AMOUNT', 'EXECUTING')).toBe(false);
    expect(canTransition('CHOOSING_AMOUNT', 'EXECUTED')).toBe(false);
  });

  it('EXECUTED and DISMISSED are terminal', () => {
    expect(canTransition('EXECUTED', 'PROPOSED')).toBe(false);
    expect(canTransition('DISMISSED', 'PROPOSED')).toBe(false);
  });

  it('EXPIRED and FAILED can only go back to PROPOSED (regenerate)', () => {
    expect(canTransition('EXPIRED', 'PROPOSED')).toBe(true);
    expect(canTransition('FAILED', 'PROPOSED')).toBe(true);
    expect(canTransition('EXPIRED', 'EXECUTING')).toBe(false);
  });

  it('SKIPS_BOOK_CHOICE', () => {
    expect(SKIPS_BOOK_CHOICE(1)).toBe(true);
    expect(SKIPS_BOOK_CHOICE(0)).toBe(true);
    expect(SKIPS_BOOK_CHOICE(2)).toBe(false);
  });
});
