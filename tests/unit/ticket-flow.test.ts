import { describe, expect, it, vi } from 'vitest';
import { TicketFlow } from '../../src/approve/flow.js';
import { RiskBlocked } from '../../src/risk/staking.js';
import { parseAnyBet, type Bet } from '../../src/model/bet.js';
import type { BetResult } from '../../src/model/result.js';
import { MemoryNotifier } from '../../src/notify/notifier.js';
import { FakeTicketStore } from '../helpers/fake-ticket-store.js';
import type { BookExecutor, BookQuote, MultiBookResolver } from '../../src/approve/ports.js';

function bet(overrides: Record<string, unknown> = {}): Bet {
  return parseAnyBet({
    version: 1,
    requestId: 'bet-1',
    sport: 'tennis',
    event: { home: 'Alcaraz, Carlos', away: 'Michelsen, Alex' },
    market: { kind: 'handicap' },
    selection: { side: 'away', line: 5.5 },
    raw: { event: 'Alcaraz/Michelsen', market: 'Hándicap de juego', selection: '+5.5' },
    ...overrides,
  });
}

function readyResult(price: number): BetResult {
  return {
    requestId: 'bet-1', type: 'single', status: 'READY',
    legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { id: 1, name: 'A vs B', league: '', category: '', sportId: 3, startTime: '', isLive: false, home: 'A', away: 'B', confidence: 1 }, market: { id: 1, typeId: 1, name: 'handicap', period: 'full_game' }, selection: { oddId: 1, name: 'B +5.5', side: 'away', priceDecimal: price, priceAmerican: 0, oddStatus: 0 }, source: { event: 'search', market: 'details' } } }],
    failedLegs: [], warnings: [], timings: { totalMs: 1, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: new Date().toISOString(),
  };
}

class FakeResolver implements MultiBookResolver {
  constructor(public quotes: BookQuote[]) {}
  async resolveAll(): Promise<BookQuote[]> {
    return this.quotes;
  }
}

class FakeExecutor implements BookExecutor {
  placedOk = true;
  freshPrice?: number;
  constructor() {}
  async prepareReal(): Promise<BetResult> {
    return readyResult(this.freshPrice ?? 1.9);
  }
  async confirmPlacement(): Promise<{ placed: boolean; betResult: BetResult }> {
    return { placed: this.placedOk, betResult: readyResult(this.freshPrice ?? 1.9) };
  }
}

function setup(quotes: BookQuote[], opts: { staking?: { checkGates: () => void }; windowMs?: number } = {}) {
  const tickets = new FakeTicketStore();
  const resolver = new FakeResolver(quotes);
  const executor = new FakeExecutor();
  const notifier = new MemoryNotifier();
  const staking = opts.staking ?? { checkGates: () => {} };
  const log = { debug() {}, info() {}, warn(_m?: unknown) {}, error() {}, line() {} };
  const flow = new TicketFlow({ tickets, resolver, executor, staking, notifier, log, ticketWindowMs: opts.windowMs });
  // standalone wiring — Orchestrator does the equivalent dispatch-by-prefix in production (see its own
  // onButton/onText registration), since a Notifier only holds one handler of each at a time.
  notifier.onButton((b) => flow.button(b.data, b.answer, b.reply).catch((e) => log.warn(String(e))));
  notifier.onText((t) => flow.text(t.text, t.reply).catch((e) => log.warn(String(e))));
  return { tickets, resolver, executor, notifier, staking, flow };
}

describe('TicketFlow', () => {
  it('single book: proposes, skips book choice, asks amount, executes on a fixed amount button', async () => {
    const { tickets, notifier, flow } = setup([{ book: 'playdoit', result: readyResult(1.9), balance: 1240 }]);
    const id = await flow.propose(bet(), 'Rey Analista');
    expect(tickets.get(id)?.state).toBe('CHOOSING_AMOUNT'); // only one book resolved -> skip CHOOSING_BOOK
    expect(notifier.last()).toContain('¿Cuánto apostamos?');

    await notifier.press(`tkamt:${id}:50`);
    expect(notifier.last()).toContain('Apostado de verdad');
    expect(tickets.get(id)?.state).toBe('EXECUTED');
  });

  it('two books: asks which book first, then amount', async () => {
    const { tickets, notifier, flow } = setup([
      { book: 'playdoit', result: readyResult(1.95), balance: 1240 },
      { book: 'ivibet', result: readyResult(1.9), balance: 372.35 },
    ]);
    const id = await flow.propose(bet(), 'Rey Analista');
    expect(tickets.get(id)?.state).toBe('CHOOSING_BOOK');
    expect(notifier.last()).toContain('Casas activas');

    await notifier.press(`tkbook:${id}:ivibet`);
    expect(tickets.get(id)?.chosen_book).toBe('ivibet');
    expect(tickets.get(id)?.state).toBe('CHOOSING_AMOUNT');

    await notifier.press(`tkamt:${id}:20`);
    expect(tickets.get(id)?.state).toBe('EXECUTED');
    expect(notifier.last()).toContain('Ivibet');
  });

  it('"Otro monto": asks for free text, then executes on the typed amount', async () => {
    const { tickets, notifier, flow } = setup([{ book: 'playdoit', result: readyResult(1.9) }]);
    const id = await flow.propose(bet());
    await notifier.press(`tkoth:${id}`);
    expect(notifier.last()).toContain('Escribe el monto');
    expect(tickets.get(id)?.state).toBe('AWAITING_CUSTOM_AMOUNT');

    await notifier.text('45');
    expect(tickets.get(id)?.state).toBe('EXECUTED');
    expect(tickets.get(id)?.chosen_stake).toBe(45);
  });

  it('kill switch: /pausar (RiskBlocked) stops before any placement attempt', async () => {
    const staking = { checkGates: () => { throw new RiskBlocked('pausado por el usuario'); } };
    const { tickets, notifier, executor, flow } = setup([{ book: 'playdoit', result: readyResult(1.9) }], { staking });
    const confirmSpy = vi.spyOn(executor, 'confirmPlacement');
    const id = await flow.propose(bet());
    await notifier.press(`tkamt:${id}:50`);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(tickets.get(id)?.state).toBe('FAILED');
    expect(notifier.byId(tickets.get(id)!.message_id!)?.buttons?.[0]?.[0]?.text).toBe('🔄 Regenerar');
  });

  it('price moved beyond policy: aborts before confirmPlacement, offers Regenerar', async () => {
    const { tickets, notifier, executor, flow } = setup([{ book: 'playdoit', result: readyResult(2.0) }]);
    executor.freshPrice = 1.5; // big drop vs the 2.0 quoted at proposal time
    const confirmSpy = vi.spyOn(executor, 'confirmPlacement');
    const id = await flow.propose(bet());
    await notifier.press(`tkamt:${id}:50`);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(tickets.get(id)?.state).toBe('FAILED');
    expect(notifier.last()).toContain('cuota cambió');
  });

  it('sweepExpired moves an overdue ticket to EXPIRED and edits the message with only Regenerar', async () => {
    const { tickets, notifier, flow } = setup([{ book: 'playdoit', result: readyResult(1.9) }], { windowMs: -1 }); // already expired on creation
    const id = await flow.propose(bet());
    const n = await flow.sweepExpired();
    expect(n).toBe(1);
    expect(tickets.get(id)?.state).toBe('EXPIRED');
    expect(notifier.byId(tickets.get(id)!.message_id!)?.text).toContain('expiró');
    expect(notifier.byId(tickets.get(id)!.message_id!)?.buttons?.[0]?.[0]?.text).toBe('🔄 Regenerar');
  });

  it('tkregen re-resolves and reopens the same ticket, even long after it expired', async () => {
    const { tickets, resolver, notifier, flow } = setup([{ book: 'playdoit', result: readyResult(1.9) }], { windowMs: -1 });
    const id = await flow.propose(bet());
    await flow.sweepExpired();
    resolver.quotes = [{ book: 'playdoit', result: readyResult(2.1) }]; // fresh odds
    await notifier.press(`tkregen:${id}`);
    expect(tickets.get(id)?.state).toBe('PROPOSED');
    expect(notifier.byId(tickets.get(id)!.message_id!)?.text).toContain('Casas activas');
  });

  it('shows "saldo no disponible aún" instead of a fabricated balance when balance is unknown', async () => {
    const { notifier, flow } = setup([{ book: 'ivibet', result: readyResult(1.9) }]); // no balance field
    await flow.propose(bet());
    expect(notifier.last()).toContain('saldo no disponible aún');
  });
});
