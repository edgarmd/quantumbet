/**
 * TicketFlow: the remote-confirmation ticket, end to end. Same shape of responsibility as
 * Orchestrator (src/app/orchestrator.ts) — deps by constructor, reacts to notifier buttons/text, logs
 * every step. `executor.confirmPlacement` always throws today (Fase 3 gated per book — see
 * ports.ts) — that's expected, not a bug: the ticket still reaches CONFIRMING/EXECUTING for real, logs
 * the attempt, and surfaces a clear "no se pudo colocar" + Regenerar, exactly the failure path a real
 * price-moved rejection would also take.
 */
import type { Logger } from '../observability/logger.js';
import { evaluatePrice, type PricePolicy } from '../engine/price-policy.js';
import type { Bet, Leg } from '../model/bet.js';
import type { Button, Notifier } from '../notify/notifier.js';
import type { RiskBlocked, Staking } from '../risk/staking.js';
import type { TicketStore } from '../store/tickets.js';
import { nowIso } from '../store/db.js';
import { pickSaferLine } from '../markets/safer-line.js';
import { amountCard, awaitingAmountCard, executedCard, executionFailedCard, expiredCard, proposalCard, tipsterTitle, withTicketId } from './format.js';
import type { BookExecutor, BookQuote, MultiBookResolver } from './ports.js';
import { canTransition } from './ticket.js';

export type TicketStorePort = Pick<TicketStore, 'create' | 'get' | 'setState' | 'setMessage' | 'choose' | 'regenerate' | 'setExecuted' | 'expiredOpen' | 'log'>;

export interface TicketFlowDeps {
  tickets: TicketStorePort;
  resolver: MultiBookResolver;
  executor: BookExecutor;
  staking: Pick<Staking, 'checkGates'>;
  notifier: Notifier;
  log: Logger;
  ticketWindowMs?: number;
  pricePolicy?: PricePolicy;
}

const DEFAULT_WINDOW_MS = 10 * 60_000;
const DEFAULT_PRICE_POLICY: PricePolicy = { mode: 'max_drop_pct', value: 1.5 };

interface Pending {
  bet: Bet;
  leg: Leg;
  channel?: string;
  quotes: BookQuote[];
}

export class TicketFlow {
  /** Bets/quotes referenced by a ticket id, kept in memory for the process lifetime (the persisted row
   * has everything needed to show state across restarts; re-resolving on `tkregen` after a restart
   * works the same as a fresh propose). */
  private pending = new Map<string, Pending>();
  private awaitingAmount = new Set<string>();

  /**
   * Does NOT self-register with `notifier.onButton`/`onText` — a `Notifier` only holds one handler of
   * each at a time (see notify/notifier.ts), and `Orchestrator` is already the one real registrant so
   * its own buttons (`prep:`/`drop:`/…) keep working. Orchestrator dispatches `tk*`-prefixed button
   * data and admin free-text to `ticketFlow.button()`/`.text()` explicitly instead — see
   * src/app/orchestrator.ts. Standalone use (tests, or a future non-Telegram admin channel) wires the
   * same two calls directly.
   */
  constructor(private readonly d: TicketFlowDeps) {}

  private windowMs(): number {
    return this.d.ticketWindowMs ?? DEFAULT_WINDOW_MS;
  }

  async propose(bet: Bet, channel?: string): Promise<string> {
    const leg = bet.legs[0]!; // multi-leg (parlay-across-tipsters combine) handled by combine.ts on top of this
    const quotes = await this.d.resolver.resolveAll(bet);
    const title = tipsterTitle(leg, channel);
    const saferNotes = new Map<string, ReturnType<typeof pickSaferLine>>();
    for (const q of quotes) {
      const av = q.result.legs[0]?.availability;
      if (av) {
        const safer = pickSaferLine(av);
        if (safer) saferNotes.set(q.book, safer);
      }
    }
    const expiresAt = new Date(Date.now() + this.windowMs()).toISOString();
    const row = this.d.tickets.create({ id: newId(), betId: bet.requestId, quotes, expiresAt });
    this.pending.set(row.id, { bet, leg, channel, quotes });
    this.d.tickets.log(row.id, 'proposed', { quotes: quotes.length, title });

    const resolved = quotes.filter((q) => q.result.legs[0]?.status === 'RESOLVED');
    if (resolved.length === 1) {
      // exactly one book has it: skip "which casa" entirely and go straight to the amount — the user
      // still needs to approve stake + see the balance + do the real click.
      const only = resolved[0]!;
      this.d.tickets.choose(row.id, { book: only.book, price: only.result.legs[0]?.resolved?.selection.priceDecimal });
      this.d.tickets.setState(row.id, 'CHOOSING_AMOUNT');
      const card = withTicketId(amountCard(title, only.book, only.result.legs[0]?.resolved?.selection.priceDecimal, only.balance), row.id);
      const messageId = await this.d.notifier.send(card.html, card.buttons);
      if (messageId) this.d.tickets.setMessage(row.id, messageId);
      return row.id;
    }

    const card = proposalCard(title, quotes, saferNotes as Map<string, NonNullable<ReturnType<typeof pickSaferLine>>>);
    this.d.tickets.setState(row.id, 'CHOOSING_BOOK');
    const sent = withTicketId(card, row.id);
    const messageId = await this.d.notifier.send(sent.html, sent.buttons);
    if (messageId) this.d.tickets.setMessage(row.id, messageId);
    return row.id;
  }

  async button(data: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    const [action, id] = data.split(':');
    if (!action?.startsWith('tk') || !id) return;
    const ticket = this.d.tickets.get(id);
    if (!ticket) { await answer('No encontré ese ticket'); return; }

    if (action === 'tkbook') {
      const book = data.split(':')[2];
      if (!book || !canTransition(ticket.state, 'CHOOSING_AMOUNT')) { await answer('Ese ticket ya no acepta esto'); return; }
      const pending = this.pending.get(id);
      const q = pending?.quotes.find((x) => x.book === book);
      this.d.tickets.choose(id, { book, price: q?.result.legs[0]?.resolved?.selection.priceDecimal });
      this.d.tickets.setState(id, 'CHOOSING_AMOUNT');
      const title = pending ? tipsterTitle(pending.leg, pending.channel) : '';
      const card = withTicketId(amountCard(title, book, q?.result.legs[0]?.resolved?.selection.priceDecimal, q?.balance), id);
      await answer('Casa elegida');
      if (ticket.message_id) await this.d.notifier.edit(ticket.message_id, card.html, card.buttons);
      else await this.d.notifier.send(card.html, card.buttons);
      return;
    }

    if (action === 'tkamt') {
      const amount = Number(data.split(':')[2]);
      if (!Number.isFinite(amount) || amount <= 0) { await answer('Monto inválido'); return; }
      await answer('Confirmando…');
      await this.confirmAndExecute(id, amount, reply);
      return;
    }

    if (action === 'tkoth') {
      this.d.tickets.setState(id, 'AWAITING_CUSTOM_AMOUNT');
      this.awaitingAmount.add(id);
      await answer('Escribe el monto');
      await reply(awaitingAmountCard());
      return;
    }

    if (action === 'tkdrop') {
      this.d.tickets.setState(id, 'DISMISSED');
      this.pending.delete(id);
      await answer('Descartado');
      return;
    }

    if (action === 'tkregen') {
      await answer('Actualizando…');
      await this.regenerate(id);
      return;
    }
  }

  async text(line: string, reply: (t: string) => Promise<void>): Promise<void> {
    const id = [...this.awaitingAmount][this.awaitingAmount.size - 1]; // single admin chat: last one asked is the one answered
    if (!id) return;
    const amount = Number(line.trim().replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) { await reply('Ese monto no es válido — escribe solo el número, ej: 45'); return; }
    this.awaitingAmount.delete(id);
    await this.confirmAndExecute(id, amount, reply);
  }

  private async confirmAndExecute(id: string, stake: number, reply: (t: string) => Promise<void>): Promise<void> {
    const ticket = this.d.tickets.get(id);
    const pending = this.pending.get(id);
    if (!ticket || !pending || !ticket.chosen_book) return;
    this.d.tickets.choose(id, { stake });
    this.d.tickets.setState(id, 'CONFIRMING');
    this.d.tickets.log(id, 'confirming', { stake });

    if (ticket.expires_at && Date.parse(ticket.expires_at) < Date.now()) {
      await this.expireNow(id);
      return;
    }
    try {
      this.d.staking.checkGates(ticket.chosen_book);
    } catch (e) {
      await this.executionFailed(id, (e as RiskBlocked).reason ?? 'pausado', reply);
      return;
    }

    this.d.tickets.setState(id, 'EXECUTING');
    this.d.tickets.log(id, 'executing', { book: ticket.chosen_book, stake });
    try {
      const fresh = await this.d.executor.prepareReal(ticket.chosen_book as never, pending.bet, { hold: false });
      const freshPrice = fresh.legs[0]?.resolved?.selection.priceDecimal;
      const decision = evaluatePrice(freshPrice ?? 0, ticket.chosen_price ?? undefined, this.d.pricePolicy ?? DEFAULT_PRICE_POLICY);
      if (fresh.status !== 'READY' || !decision.accept) {
        await this.executionFailed(id, `La cuota cambió (${decision.reason})`, reply);
        return;
      }
      const result = await this.d.executor.confirmPlacement(ticket.chosen_book as never, pending.bet.requestId, { ticketId: id });
      if (!result.placed) { await this.executionFailed(id, 'el clic no se confirmó', reply); return; }
      this.d.tickets.setExecuted(id, { price: freshPrice, stake });
      const title = tipsterTitle(pending.leg, pending.channel);
      await reply(executedCard(title, ticket.chosen_book, freshPrice ?? ticket.chosen_price ?? 0, stake));
      this.pending.delete(id);
    } catch (e) {
      await this.executionFailed(id, e instanceof Error ? e.message : String(e), reply);
    }
  }

  private async executionFailed(id: string, reason: string, reply: (t: string) => Promise<void>): Promise<void> {
    this.d.tickets.setState(id, 'FAILED', { reason });
    this.d.tickets.log(id, 'execution_failed', { reason });
    const ticket = this.d.tickets.get(id);
    const card = withTicketId(executionFailedCard(ticket?.chosen_book ?? '?', reason), id);
    if (ticket?.message_id) await this.d.notifier.edit(ticket.message_id, card.html, card.buttons);
    else await reply(card.html);
  }

  private async expireNow(id: string): Promise<void> {
    const ticket = this.d.tickets.get(id);
    const pending = this.pending.get(id);
    if (!ticket || !canTransition(ticket.state, 'EXPIRED')) return;
    this.d.tickets.setState(id, 'EXPIRED');
    this.d.tickets.log(id, 'expired', {});
    const title = pending ? tipsterTitle(pending.leg, pending.channel) : '(ticket)';
    const card = withTicketId(expiredCard(title), id);
    if (ticket.message_id) await this.d.notifier.edit(ticket.message_id, card.html, card.buttons);
  }

  /** Call periodically (and once at boot) — moves overdue open tickets to EXPIRED. */
  async sweepExpired(): Promise<number> {
    const due = this.d.tickets.expiredOpen(nowIso());
    for (const t of due) await this.expireNow(t.id);
    return due.length;
  }

  private async regenerate(id: string): Promise<void> {
    const ticket = this.d.tickets.get(id);
    const pending = this.pending.get(id);
    if (!ticket || !pending) return;
    const quotes = await this.d.resolver.resolveAll(pending.bet);
    this.pending.set(id, { ...pending, quotes });
    const expiresAt = new Date(Date.now() + this.windowMs()).toISOString();
    this.d.tickets.regenerate(id, quotes, expiresAt);
    this.d.tickets.log(id, 'regenerated', {});
    const title = tipsterTitle(pending.leg, pending.channel);
    const saferNotes = new Map<string, NonNullable<ReturnType<typeof pickSaferLine>>>();
    for (const q of quotes) {
      const av = q.result.legs[0]?.availability;
      const safer = av && pickSaferLine(av);
      if (safer) saferNotes.set(q.book, safer);
    }
    const card = withTicketId(proposalCard(title, quotes, saferNotes), id);
    if (ticket.message_id) await this.d.notifier.edit(ticket.message_id, card.html, card.buttons);
  }
}

let seq = 0;
function newId(): string {
  seq = (seq + 1) % 46656;
  return `tk${Date.now().toString(36)}${seq.toString(36).padStart(3, '0')}`;
}

