/**
 * The decision card for every pick (normal flow, 2026-10-01):
 *
 *   1. comparison of the pick in every book + the channel it came from;
 *   2. "¿Dónde la quieres?"  → Playdoit · Ivibet · Ambas · Dejar pasar
 *   3. the book(s) NOT chosen are released at once (Playdoit's held cupón is emptied);
 *   4. "¿Cuánto?" → fixed amounts, the tip's suggestion, or a typed amount;
 *   5. the chosen cupón(es) are prepared again WITH that amount and a fresh price.
 *
 * The final "Apostar" click stays human (placement is blocked in the engine window; Ivibet's cupón is
 * not automated yet — it says exactly what to enter). Nothing here can place a bet.
 */
import { decimalToAmericanDisplay, formatAmerican } from '../altenar/odds.js';
import type { BookEngine, BookId } from '../books/types.js';
import type { PlaydoitEngine } from '../engine/engine.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { escapeHtml, type Button, type Notifier } from '../notify/notifier.js';
import type { Logger } from '../observability/logger.js';
import { legLabel } from '../present/describe.js';
import type { BetStore } from '../store/bets.js';
import { priceOf, quoteOtherBooks, type BookPrice } from './compare.js';

export type Choice = 'playdoit' | 'ivibet' | 'both' | 'skip';
const STAKES = [50, 100, 200, 300, 500] as const;
const NAMES: Record<string, string> = { playdoit: 'Playdoit', ivibet: 'Ivibet' };
const name = (b: string) => NAMES[b] ?? b;
const am = (d: number) => `${formatAmerican(decimalToAmericanDisplay(d))} (${d.toFixed(2)})`;

export interface DecisionDeps {
  engine: Pick<PlaydoitEngine, 'prepareBet' | 'releaseSlip' | 'clearSlipFor'>;
  otherBooks?: Map<BookId, BookEngine>;
  notifier: Notifier;
  bets: Pick<BetStore, 'log' | 'setStatus'>;
  log: Logger;
  /** Decisions are kept this long; a button pressed later says it expired. */
  ttlMs?: number;
  now?: () => number;
}

interface Pending {
  bet: Bet;
  channel?: string;
  prices: BookPrice[];
  playdoitReady: boolean;
  messageId?: string;
  card: string;
  choice?: Choice;
  awaitingAmount?: boolean;
  at: number;
}

export class PickDecision {
  private readonly pending = new Map<string, Pending>();
  private lastAsked?: string;
  private readonly now: () => number;

  constructor(private readonly d: DecisionDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Sends the comparison card with the choice buttons. `playdoit` is the real preparation already run. */
  async propose(bet: Bet, playdoit: BetResult, ctx: { channel?: string; warnings?: string[] } = {}): Promise<boolean> {
    this.gc();
    const others = this.d.otherBooks?.size ? await quoteOtherBooks(bet, this.d.otherBooks).catch(() => []) : [];
    const prices = [priceOf('playdoit', playdoit), ...others];
    this.d.bets.log(bet.requestId, 'books_compared', { prices });
    const playdoitReady = playdoit.status === 'READY';
    const card = proposalText(bet, playdoit, prices, ctx);
    const available = prices.filter((p) => p.price !== undefined).map((p) => p.book);
    if (!available.length) return false; // no book has it: the caller sends the detailed "not available" report
    const row1: Button[] = available.map((b) => ({ text: `${name(b)} ${prices.find((p) => p.book === b)!.price!.toFixed(2)}`, data: `dc:${b}:${bet.requestId}` }));
    const row2: Button[] = [...(available.length >= 2 ? [{ text: 'Ambas', data: `dc:both:${bet.requestId}` }] : []), { text: 'Dejar pasar', data: `dc:skip:${bet.requestId}` }];
    const messageId = await this.d.notifier.send(`${card}\n\n<b>¿Dónde la quieres?</b>`, [row1, row2]).catch((e) => {
      this.d.log.warn(`decision card failed: ${e instanceof Error ? e.message : e}`);
      return undefined;
    });
    this.pending.set(bet.requestId, { bet, channel: ctx.channel, prices, playdoitReady, messageId, card, at: this.now() });
    return true;
  }

  /** Handles dc:/da:/do: buttons. Returns false when the data is not ours. */
  async button(data: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<boolean> {
    const [action, a, b] = data.split(':');
    if (action !== 'dc' && action !== 'da' && action !== 'do') return false;
    const id = action === 'do' ? a! : b!;
    const p = this.pending.get(id);
    if (!p || this.now() - p.at > this.ttl()) {
      await answer('Este pick ya expiró: las cuotas pueden haber cambiado');
      return true;
    }
    if (action === 'dc') await this.choose(id, p, a as Choice, answer, reply);
    else if (action === 'da') await this.amount(id, p, Number(a), answer, reply);
    else {
      p.awaitingAmount = true;
      this.lastAsked = id;
      await answer('Escribe el monto');
      await reply('Escribe el monto (solo el número), ej: 150');
    }
    return true;
  }

  /** A typed amount after "Otro monto". Returns false when nothing was waiting for one. */
  async text(line: string, reply: (t: string) => Promise<void>): Promise<boolean> {
    const id = this.lastAsked;
    const p = id ? this.pending.get(id) : undefined;
    if (!id || !p?.awaitingAmount) return false;
    const n = Number(line.trim().replace(/[$\s]/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) {
      await reply('Ese monto no es válido: escribe solo el número, ej: 150');
      return true;
    }
    p.awaitingAmount = false;
    this.lastAsked = undefined;
    await this.amount(id, p, n, async () => {}, reply);
    return true;
  }

  private ttl(): number {
    return this.d.ttlMs ?? 30 * 60_000;
  }

  private gc(): void {
    for (const [id, p] of this.pending) if (this.now() - p.at > this.ttl()) this.pending.delete(id);
  }

  private async choose(id: string, p: Pending, choice: Choice, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    if (p.choice) {
      await answer(`Ya elegiste: ${label(p.choice)}`);
      return;
    }
    p.choice = choice;
    // release what was not chosen, right away
    if (choice !== 'playdoit' && choice !== 'both') await this.d.engine.clearSlipFor(id).catch(() => false);
    this.d.bets.log(id, 'decision', { choice });
    const done = `${p.card}\n\n➡️ <b>${label(choice)}</b>${choice !== 'playdoit' && choice !== 'both' && p.playdoitReady ? ' · cupón de Playdoit liberado' : ''}`;
    if (p.messageId) await this.d.notifier.edit(p.messageId, done).catch(() => undefined);
    if (choice === 'skip') {
      this.d.bets.setStatus(id, 'DISMISSED', 'dejado pasar por el usuario');
      this.pending.delete(id);
      await answer('Dejado pasar');
      return;
    }
    await answer(label(choice));
    const suggested = p.bet.stake?.amount;
    const amounts = [...new Set([...(suggested ? [Math.round(suggested)] : []), ...STAKES])];
    const rows: Button[][] = [];
    for (let i = 0; i < amounts.length; i += 3) rows.push(amounts.slice(i, i + 3).map((v) => ({ text: v === suggested ? `$${v} (sugerido)` : `$${v}`, data: `da:${v}:${id}` })));
    rows.push([{ text: 'Otro monto', data: `do:${id}` }]);
    await this.d.notifier.send([`💵 <b>¿Cuánto apostamos?</b> (${escapeHtml(id)})`, ...(p.channel ? [`📢 Canal: ${escapeHtml(p.channel)}`] : []), `En: ${label(choice)}`].join('\n'), rows).catch(() => undefined);
    void reply;
  }

  private async amount(id: string, p: Pending, amount: number, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    if (!p.choice || p.choice === 'skip') {
      await answer('Primero elige dónde');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      await answer('Monto inválido');
      return;
    }
    await answer(`Preparando $${amount}…`);
    const bet: Bet = { ...p.bet, stake: { ...(p.bet.stake ?? {}), amount } };
    const lines = [`✅ <b>Monto $${amount}</b> (${escapeHtml(id)})`, ...(p.channel ? [`📢 Canal: ${escapeHtml(p.channel)}`] : [])];
    if (p.choice === 'playdoit' || p.choice === 'both') {
      // the held slip must be released first, or the new preparation would wait for its hold to expire
      this.d.engine.releaseSlip('RELEASED', { requestId: id });
      const r = await this.d.engine.prepareBet(bet, { hold: true }).catch((e) => ({ status: 'FAILED', error: { message: String(e) } }) as unknown as BetResult);
      const pr = priceOf('playdoit', r);
      lines.push(pr.price ? `🟢 Playdoit: cupón listo con $${amount} @ ${am(pr.price)} · pago $${(amount * pr.price).toFixed(2)}` : `✗ Playdoit: no se pudo preparar — ${escapeHtml(pr.reason ?? '')}`);
    }
    if (p.choice === 'ivibet' || p.choice === 'both') {
      const iv = this.d.otherBooks?.get('ivibet');
      const fresh = iv ? priceOf('ivibet', await iv.prepareBet(bet, { dryRun: true }).catch((e) => ({ status: 'FAILED', error: { message: String(e) } }) as unknown as BetResult)) : undefined;
      if (fresh?.price) lines.push(`📲 Ivibet: métela tú — ${escapeHtml(fresh.label ?? legLabel(bet.legs[0]!))} @ ${am(fresh.price)} · $${amount} · pago $${(amount * fresh.price).toFixed(2)}`);
      else lines.push(`✗ Ivibet: ya no está disponible — ${escapeHtml(fresh?.reason ?? 'sin respuesta')}`);
    }
    lines.push('', '<i>El clic final de “Apostar” es tuyo: la colocación automática sigue desactivada.</i>');
    this.d.bets.log(id, 'amount', { amount, choice: p.choice });
    this.pending.delete(id);
    await this.d.notifier.send(lines.join('\n')).catch(() => undefined);
    void reply;
  }
}

function label(c: Choice): string {
  return c === 'both' ? 'Ambas (Playdoit + Ivibet)' : c === 'skip' ? 'Dejar pasar' : name(c);
}

/** The card text (HTML). Exported for tests. */
export function proposalText(bet: Bet, playdoit: BetResult, prices: BookPrice[], ctx: { channel?: string; warnings?: string[] } = {}): string {
  const lines = [`🎯 <b>${bet.type === 'parlay' ? `Parlay ${bet.legs.length}` : 'Pick'}</b> (${escapeHtml(bet.requestId)})`];
  if (ctx.channel) lines.push(`📢 Canal: <b>${escapeHtml(ctx.channel)}</b>`);
  bet.legs.forEach((leg, i) => {
    const r = playdoit.legs[i]?.resolved;
    lines.push(`• ${escapeHtml(r ? `${r.event.name} — ${r.market.name.replace(/\s+/g, ' ')}: ${r.selection.name}` : legLabel(leg))}`);
  });
  if (bet.stake?.amount) lines.push(`Monto sugerido: $${bet.stake.amount}`);
  const ok = prices.filter((p): p is BookPrice & { price: number } => p.price !== undefined).sort((a, b) => b.price - a.price);
  lines.push('', '⚖️ <b>Cuotas</b>');
  for (const p of ok) lines.push(`${p === ok[0] && ok.length > 1 ? '✅' : '•'} ${name(p.book)}: ${am(p.price)}${p.book === 'playdoit' && playdoit.status === 'READY' ? ' · cupón listo' : ''}`);
  for (const p of prices.filter((x) => x.price === undefined)) lines.push(`✗ ${name(p.book)}: no disponible — ${escapeHtml((p.reason ?? '').slice(0, 110))}`);
  if (ok.length >= 2 && ok[0]!.price !== ok[1]!.price) lines.push(`Conviene <b>${name(ok[0]!.book)}</b> (+${((ok[0]!.price / ok[1]!.price - 1) * 100).toFixed(1)}%)`);
  else if (ok.length >= 2) lines.push('Misma cuota en ambas casas');
  for (const w of ctx.warnings ?? []) lines.push(`⚠ ${escapeHtml(w)}`);
  return lines.join('\n');
}
