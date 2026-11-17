/**
 * The decision card for every pick (normal flow):
 *
 *   1. comparison of the pick in every book + the channel it came from;
 *   2. "¿Dónde la quieres?"  → one button per active book that has the pick (Playdoit · Ivibet · 1xBet ·
 *      Betway…) · Todas · Dejar pasar;
 *   3. the book(s) NOT chosen are released at once (Playdoit's held cupón emptied; the selections this
 *      bot added to Ivibet / Betway are removed — the user's own stay);
 *   4. "¿Cuánto?" → 20…120 or a typed amount, changeable afterwards with "Otro monto";
 *   5. the chosen cupón(es) are prepared with that amount and a fresh price: Playdoit's held cupón; Ivibet's cupón
 *      filled server-side (shows in the phone app); Betway's cupón armed in a browser window on this Mac; 1xBet gets a
 *      ready-to-place ticket (draft: its boleto lives in the page and cannot be preloaded) with the event link;
 *   6. "Apostar" asks for the 2FA code (Google Authenticator) and then places ONCE — guarded so that
 *      repeated taps or a bad connection can never place twice. "Regenerar" when the pick expires.
 *
 * Placing is injected (`placeBet`) and OFF unless the user turns it on; without it "Apostar" verifies
 * the 2FA and reports that the final click is pending — nothing here spends money on its own.
 */
import { formatOdds } from '../altenar/odds.js';
import { betwayInfoOf } from '../books/betway/engine.js';
import type { BetwaySlip } from '../books/betway/slip.js';
import { ivibetRefsOf } from '../books/ivibet/engine.js';
import { novibetInfoOf } from '../books/novibet/engine.js';
import { buildSlip } from '../books/novibet/picks.js';
import type { NovibetBuilderPricer } from '../books/novibet/pricer.js';
import type { NovibetPick, NovibetSlip } from '../books/novibet/slip.js';
import type { IvibetSlip } from '../books/ivibet/slip.js';
import { onexInfoOf } from '../books/onexbet/engine.js';
import type { BookEngine, BookId } from '../books/types.js';
import type { PlaydoitEngine } from '../engine/engine.js';
import type { Bet } from '../model/bet.js';
import { picksBlock, reviewCard, RULE, whyNot } from '../present/cards.js';
import type { BetResult } from '../model/result.js';
import { escapeHtml, type Button, type Notifier } from '../notify/notifier.js';
import type { Logger } from '../observability/logger.js';
import { legLabel } from '../present/describe.js';
import { draftTicket } from '../present/draft-ticket.js';
import type { BetStore } from '../store/bets.js';
import { saferBet } from '../markets/safer-line.js';
import { feedbackRow } from './feedback.js';
import { verifyTotp } from './totp.js';
import { priceOf, type BookPrice } from './compare.js';

/** One house, every house that has the pick, or none. */
export type Choice = BookId | 'all' | 'skip';
export const STAKES = [20, 40, 60, 80, 100, 120] as const;
const NAMES: Record<string, string> = { playdoit: 'Playdoit', novibet: 'Novibet', ivibet: 'Ivibet', onexbet: '1xBet', betway: 'Betway' };
const name = (b: string) => NAMES[b] ?? b;
const am = (d: number) => formatOdds(d);
const failedResult = (e: unknown) => ({ status: 'FAILED', legs: [], error: { message: e instanceof Error ? e.message : String(e) } }) as unknown as BetResult;

/** Result of a single real placement (injected via DecisionDeps.placeBet). */
export interface PlaceResult {
  placed: boolean;
  detail?: string;
}

export interface DecisionDeps {
  engine: Pick<PlaydoitEngine, 'prepareBet' | 'releaseSlip' | 'clearSlipFor'>;
  otherBooks?: Map<BookId, BookEngine>;
  /**
   * Casas «a pedido» (modo ligero, 2026-11-17): no se cotizan solas en cada pick (Cloudflare bloqueó a Novibet tras ~1 300
   * peticiones/día); la tarjeta lleva «🔎 Cotizar en …» y se cotizan al apretarlo o al preparar a mano.
   */
  lazyBooks?: ReadonlySet<BookId>;
  /** Ivibet's real cupón (adds selections server-side). Without it Ivibet stays quote-only ("métela tú"). */
  ivibetSlip?: Pick<IvibetSlip, 'add' | 'remove'>;
  /** Betway's cupón in a visible browser (selections only, never placed). Without it Betway gets a draft ticket + link. */
  betwaySlip?: Pick<BetwaySlip, 'add' | 'remove'> & Partial<Pick<BetwaySlip, 'setStake'>>;
  /** Novibet's cupón in its own browser window (selections, Bet Builder and amount; never placed). Without it Novibet is quote-only. */
  novibetSlip?: Pick<NovibetSlip, 'clear' | 'add' | 'createBetBuilders' | 'setStake' | 'release' | 'panelText' | 'claim'>;
  /** Novibet's real Bet Builder price for legs of the same match (own hidden betslip). Without it the card shows the product, «aprox.». */
  novibetPricer?: Pick<NovibetBuilderPricer, 'price'>;
  notifier: Notifier;
  bets: Pick<BetStore, 'log' | 'setStatus'> & Partial<Pick<BetStore, 'upsert'>>;
  log: Logger;
  /** Base32 TOTP secret; when set, "Apostar" requires the current 6-digit code. */
  totpSecret?: string;
  /** The ONE real placement. Absent = placing is off: "Apostar" verifies 2FA and reports it is pending. */
  placeBet?: (a: { book: BookId; bet: Bet; amount: number }) => Promise<PlaceResult>;
  ttlMs?: number;
  now?: () => number;
}

interface Pending {
  bet: Bet;
  /** ya se cotizaron las casas a pedido (Regenerar las vuelve a incluir) */
  quotedLazy?: boolean;
  channel?: string;
  results: Map<BookId, BetResult>;
  playdoitReady: boolean;
  messageId?: string;
  card: string;
  choice?: Choice;
  amount?: number;
  awaitingAmount?: boolean;
  awaiting2fa?: boolean;
  /** Houses that had the pick when the card was sent (what "Todas" means). */
  available: BookId[];
  /** Houses that only had a nearby (safer) line: the bet to prepare there instead of the tipster's exact one. */
  altBets?: Map<BookId, Bet>;
  /** Ivibet event ids this bot added to the cupón (removed if the choice changes / is skipped). */
  ivibetAdded?: number[];
  /** Betway selections this bot armed in the browser cupón (removed if the choice changes / is skipped). */
  betwayAdded?: Array<{ eventId: number; outcomeId: number }>;
  /** Novibet selections this bot armed (the cupón is emptied if the choice changes / is skipped). */
  novibetAdded?: NovibetPick[];
  /** Idempotency: set the instant "Apostar" is pressed, before any await — blocks double taps. */
  placing?: boolean;
  placed?: boolean;
  at: number;
}

export class PickDecision {
  private readonly pending = new Map<string, Pending>();
  /** «✂️ Elegir patas» de un parlay: qué patas siguen marcadas (todas al principio) y el mensaje de la lista. */
  private readonly legPick = new Map<string, { bet: Bet; ctx: ProposeCtx; on: boolean[]; messageId?: string; at: number }>();
  private lastAsked?: string;
  private readonly now: () => number;

  constructor(private readonly d: DecisionDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Sends the comparison card with the choice buttons. `playdoit` is the real preparation already run. */
  async propose(bet: Bet, playdoit: BetResult, ctx: ProposeCtx = {}): Promise<boolean> {
    this.gc();
    // un parlay se puede recortar: «✂️ Elegir patas» (las que no están o no te gustan se quitan y se cotiza el resto)
    const canPick = bet.legs.length >= 2;
    if (canPick) this.legPick.set(bet.requestId, { bet, ctx: { channel: ctx.channel, feedback: ctx.feedback }, on: bet.legs.map(() => true), at: this.now() });
    const pickBtn: Button[] = canPick ? [{ text: '✂️ Elegir patas', data: `dl:${bet.requestId}` }] : [];
    const results = new Map<BookId, BetResult>([['playdoit', playdoit]]);
    const lazy = this.d.lazyBooks ?? new Set<BookId>();
    const skipped = [...(this.d.otherBooks ?? new Map()).keys()].filter((b) => lazy.has(b) && !ctx.quoteLazy) as BookId[];
    await Promise.all([...(this.d.otherBooks ?? new Map()).entries()].filter(([book]) => !skipped.includes(book)).map(async ([book, engine]) => results.set(book, await (engine as BookEngine).prepareBet(bet, { dryRun: true }).catch(failedResult))));
    // botón para cotizar a pedido las casas ligeras (una petición pequeña solo cuando tú la pides)
    const lazyBtn: Button[] = skipped.map((b) => ({ text: `🔎 Cotizar en ${name(b)}`, data: `dq:${bet.requestId}` })).slice(0, 1);
    // la línea exacta no está en una casa: la vecina que da IGUAL O MÁS margen (nunca menos), marcada con «≈» —
    // salvo que sea un total entero donde esa casa solo maneja medias líneas: ahí es la MISMA apuesta (exact=true, sin «≈»)
    const altBets = new Map<BookId, Bet>();
    const altNotes = new Map<BookId, string>();
    const altExact = new Set<BookId>();
    for (const [book, r] of results) {
      if (priceOf(book, r).price !== undefined) continue;
      const alt = saferBet(bet, r);
      const eng = book === 'playdoit' ? this.d.engine : this.d.otherBooks?.get(book);
      if (!alt || !eng) continue;
      const r2 = await eng.prepareBet(alt.bet, { dryRun: true }).catch(failedResult);
      if (priceOf(book, r2).price === undefined) continue;
      results.set(book, r2);
      altBets.set(book, alt.bet);
      if (alt.exact) altExact.add(book);
      else altNotes.set(book, alt.note);
    }
    // piernas del mismo partido: Playdoit las junta en «Crear apuesta» (cuota de la casa); Novibet en su Bet Builder (la cuota final la fija al armar)
    const sameMatch = bet.legs.length > 1 && new Set(bet.legs.map((l) => `${l.event.home}|${l.event.away}`)).size < bet.legs.length;
    // Novibet: la cuota real del Bet Builder la da su propio cupón (cotizador aparte, nunca tu ventana); sin él, el producto «aprox.»
    let novibetReal: number | undefined;
    const nvr = results.get('novibet');
    if (sameMatch && nvr?.status === 'READY' && this.d.novibetPricer) {
      const refs = novibetInfoOf(nvr).map((x) => x.ref);
      if (refs.length === bet.legs.length && refs.every((x) => x?.betInstanceId && x.marketInstanceId)) {
        novibetReal = await this.d.novibetPricer.price(refs.map((x) => ({ eventId: x!.eventId, betInstanceId: x!.betInstanceId!, marketInstanceId: x!.marketInstanceId!, price: x!.odds }))).catch(() => undefined);
      }
    }
    const tagOf = (book: BookId, r: BetResult) => (r.warnings?.some((w) => w.code === 'BET_BUILDER') ? 'Crear apuesta' : book === 'novibet' && sameMatch ? (novibetReal ? 'Bet Builder' : 'Bet Builder, cuota aprox.') : undefined);
    const prices = [...results.entries()].map(([book, r]) => ({ ...priceOf(book, r), ...(book === 'novibet' && novibetReal ? { price: novibetReal } : {}), ...(altNotes.has(book) ? { note: altNotes.get(book) } : {}), ...(tagOf(book, r) ? { tag: tagOf(book, r) } : {}) }));
    this.d.bets.log(bet.requestId, 'books_compared', { prices });
    const card = proposalText(bet, playdoit, prices, { ...ctx, others: [...results.values()] });
    const available = prices.filter((p) => p.price !== undefined).map((p) => p.book);
    if (!available.length) {
      // ninguna casa lo tiene (ni con una línea vecina): una tarjeta corta con el porqué de cada una
      const notes = prices.map((p) => `• ${name(p.book)}: ${escapeHtml(whyNot(p.reason, p.alts))}`);
      const html = reviewCard({ icon: '🚫', title: `No está en ${prices.map((p) => name(p.book)).join(' ni ')}`, subtitle: 'Reintenta si crees que ya lo publicaron', bet, channel: ctx.channel, notes: [RULE, ...notes] });
      const rows: Button[][] = [[{ text: '🔁 Reintentar', data: `retry:${bet.requestId}` }, { text: '❌ Descartar', data: `drop:${bet.requestId}` }], ...(lazyBtn.length ? [lazyBtn] : []), ...(canPick ? [pickBtn] : []), ...(ctx.feedback ? [feedbackRow(bet.requestId)] : [])];
      if (lazyBtn.length) this.pending.set(bet.requestId, { bet, channel: ctx.channel, results, playdoitReady: playdoit.status === 'READY', available: [], card: html, at: this.now() });
      await this.d.notifier.send(html, rows, ctx.replyTo ? { replyTo: ctx.replyTo } : undefined).catch((e) => this.d.log.warn(`unavailable card failed: ${e instanceof Error ? e.message : e}`));
      return true;
    }
    const pick: Button[] = available.map((b) => ({ text: `${name(b)}${altBets.has(b) && !altExact.has(b) ? ' ≈' : ''} ${prices.find((p) => p.book === b)!.price!.toFixed(2)}`, data: `dc:${b}:${bet.requestId}` }));
    const rows: Button[][] = [];
    for (let i = 0; i < pick.length; i += 2) rows.push(pick.slice(i, i + 2));
    // alguna casa falló con algo que pinta pasajero (red/403/408/429), no un "no existe" real: ofrece volver a buscar
    const hasRetryable = prices.some((p) => p.price === undefined && p.retryable);
    const row2: Button[] = [...(available.length >= 2 ? [{ text: 'Todas', data: `dc:all:${bet.requestId}` }] : []), { text: 'Dejar pasar', data: `dc:skip:${bet.requestId}` }, ...(hasRetryable ? [{ text: '🔄 Regenerar', data: `dreg:${bet.requestId}` }] : [])];
    const messageId = await this.d.notifier.send(`${card}\n\n<b>¿Dónde la metemos?</b>`, [...rows, row2, ...(lazyBtn.length ? [lazyBtn] : []), ...(canPick ? [pickBtn] : []), ...(ctx.feedback ? [feedbackRow(bet.requestId)] : [])], ctx.replyTo ? { replyTo: ctx.replyTo } : undefined).catch((e) => {
      this.d.log.warn(`decision card failed: ${e instanceof Error ? e.message : e}`);
      return undefined;
    });
    this.pending.set(bet.requestId, { bet, channel: ctx.channel, results, playdoitReady: playdoit.status === 'READY', available, ...(altBets.size ? { altBets } : {}), messageId, card, at: this.now() });
    return true;
  }

  /** Handles dc:/da:/do:/dp:/dreg: buttons. Returns false when the data is not ours. */
  async button(data: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<boolean> {
    const parts = data.split(':');
    const action = parts[0];
    if (action === 'dl' || action === 'dlt' || action === 'dlok' || action === 'dlall') { await this.legButton(action, parts, answer); return true; }
    if (!['dc', 'da', 'do', 'dp', 'dreg', 'dq'].includes(action ?? '')) return false;
    const id = action === 'dc' || action === 'da' ? parts[2]! : parts[1]!;
    const p = this.pending.get(id);
    if (!p) {
      await answer('Este pick ya no está disponible');
      return true;
    }
    if (action !== 'dreg' && this.now() - p.at > this.ttl()) {
      await this.expire(id, p, answer);
      return true;
    }
    if (action === 'dc') await this.choose(id, p, parts[1] as Choice, answer);
    else if (action === 'da') await this.amount(id, p, Number(parts[1]), answer);
    else if (action === 'do') { p.awaitingAmount = true; this.lastAsked = id; await answer('Escribe el monto'); await reply('Escribe el monto (solo el número), ej: 150'); }
    else if (action === 'dp') await this.apostar(id, p, answer, reply);
    else if (action === 'dreg') await this.regenerate(id, p, answer);
    else if (action === 'dq') await this.quoteLazy(id, p, answer);
    return true;
  }

  /** Free text: a typed stake after "Otro monto", or the 2FA code after "Apostar". */
  async text(line: string, reply: (t: string) => Promise<void>): Promise<boolean> {
    const id = this.lastAsked;
    const p = id ? this.pending.get(id) : undefined;
    if (!id || !p) return false;
    if (p.awaiting2fa) {
      p.awaiting2fa = false;
      this.lastAsked = undefined;
      await this.place(id, p, line.trim(), reply);
      return true;
    }
    if (p.awaitingAmount) {
      const n = Number(line.trim().replace(/[$\s]/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || n <= 0) { await reply('Ese monto no es válido: escribe solo el número, ej: 150'); return true; }
      p.awaitingAmount = false;
      this.lastAsked = undefined;
      await this.amount(id, p, n, async () => {}, reply);
      return true;
    }
    return false;
  }

  /** The houses a choice means ("Todas" = every house that had the pick). */
  private chosen(p: Pending): BookId[] {
    return p.choice === 'all' ? p.available : p.choice && p.choice !== 'skip' ? [p.choice] : [];
  }

  private ttl(): number {
    return this.d.ttlMs ?? 30 * 60_000;
  }

  private gc(): void {
    for (const [id, p] of this.pending) if (this.now() - p.at > this.ttl() && !p.placing) this.pending.delete(id);
  }

  private async choose(id: string, p: Pending, choice: Choice, answer: (t: string) => Promise<void>): Promise<void> {
    if (p.choice) { await answer(`Ya elegiste: ${label(p.choice)}`); return; }
    p.choice = choice;
    this.d.bets.log(id, 'decision', { choice });
    // release what was NOT chosen, right away
    const keep = this.chosen(p);
    if (!keep.includes('playdoit')) await this.d.engine.clearSlipFor(id).catch(() => false);
    if (!keep.includes('ivibet') && p.ivibetAdded?.length) await this.d.ivibetSlip?.remove(p.ivibetAdded).catch(() => undefined);
    if (!keep.includes('betway') && p.betwayAdded?.length) await this.d.betwaySlip?.remove(p.betwayAdded).catch(() => undefined);
    if (!keep.includes('novibet') && p.novibetAdded?.length) await this.d.novibetSlip?.clear().catch(() => undefined);
    const releasedNote = !keep.includes('playdoit') && p.playdoitReady ? ' · cupón de Playdoit liberado' : '';
    if (p.messageId) await this.d.notifier.edit(p.messageId, `${p.card}\n\n➡️ <b>${label(choice, p.available)}</b>${releasedNote}`).catch(() => undefined);
    if (choice === 'skip') {
      this.d.bets.setStatus(id, 'DISMISSED', 'dejado pasar por el usuario');
      this.pending.delete(id);
      await answer('Dejado pasar');
      return;
    }
    await answer(label(choice, p.available));
    await this.askAmount(id, p);
  }

  private async askAmount(id: string, p: Pending): Promise<void> {
    const rows: Button[][] = [];
    for (let i = 0; i < STAKES.length; i += 3) rows.push(STAKES.slice(i, i + 3).map((v) => ({ text: `$${v}`, data: `da:${v}:${id}` })));
    rows.push([{ text: 'Otro monto', data: `do:${id}` }]);
    await this.d.notifier.send([`💵 <b>¿Cuánto apostamos?</b>`, ...(p.channel ? [`📢 ${escapeHtml(p.channel)}`] : []), `En: ${label(p.choice!, p.available)}`].join('\n'), rows).catch(() => undefined);
  }

  private async amount(id: string, p: Pending, amount: number, answer: (t: string) => Promise<void>, reply?: (t: string) => Promise<void>): Promise<void> {
    if (!p.choice || p.choice === 'skip') { await answer('Primero elige dónde'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { await answer('Monto inválido'); return; }
    await answer(`Preparando $${amount}…`);
    p.amount = amount;
    const bet: Bet = { ...p.bet, stake: { ...(p.bet.stake ?? {}), amount } };
    // en una casa con solo la línea vecina se prepara esa (la tarjeta ya la mostró con «≈»)
    const betFor = (b: BookId): Bet => { const alt = p.altBets?.get(b); return alt ? { ...alt, stake: bet.stake } : bet; };
    const lines = [`💵 <b>Monto $${amount}</b>`, ...(p.channel ? [`📢 ${escapeHtml(p.channel)}`] : [])];
    let anyReady = false;
    const books = this.chosen(p);
    if (books.includes('playdoit')) {
      this.d.engine.releaseSlip('RELEASED', { requestId: id }); // free the hold so the re-preparation doesn't wait
      const r = await this.d.engine.prepareBet(betFor('playdoit'), { hold: true }).catch(failedResult);
      const pr = priceOf('playdoit', r);
      const notLogged = /sesión|session|inicia/i.test(pr.reason ?? '') || /NOT_LOGGED/i.test(r.error?.code ?? '');
      if (pr.price) { anyReady = true; lines.push(`🟢 Playdoit: cupón listo con $${amount} @ ${am(pr.price)} · pago $${(amount * pr.price).toFixed(2)}`); }
      else lines.push(`✗ Playdoit: no se pudo preparar — ${escapeHtml(pr.reason ?? '')}`);
      if (notLogged) lines.push('⚠ Tu cuenta de Playdoit no está con sesión iniciada en la ventana del motor: inicia sesión ahí para poder apostar.');
    }
    if (books.includes('ivibet')) {
      const iv = this.d.otherBooks?.get('ivibet');
      const r = iv ? await iv.prepareBet(betFor('ivibet'), { dryRun: true }).catch(failedResult) : failedResult('ivibet no activo');
      const pr = priceOf('ivibet', r);
      const refs = ivibetRefsOf(r);
      if (pr.price && this.d.ivibetSlip && refs.length) {
        try {
          const view = await this.d.ivibetSlip.add(refs);
          p.ivibetAdded = [...new Set([...(p.ivibetAdded ?? []), ...refs.map((x) => x.eventId)])];
          anyReady = true;
          lines.push(`🟢 Ivibet: ${view.count} selección(es) en tu cupón (se ve en la app) @ ${am(pr.price)} · pago $${(amount * pr.price).toFixed(2)}`, 'Abre y confirma tú en la app: https://ivibettnow.com/mx/');
        } catch (e) {
          lines.push(`✗ Ivibet: no se pudo poner en el cupón — ${escapeHtml(e instanceof Error ? e.message : String(e))}`);
        }
      } else if (pr.price) lines.push(`📲 Ivibet: métela tú — ${escapeHtml(pr.label ?? legLabel(bet.legs[0]!))} @ ${am(pr.price)} · $${amount}`);
      else lines.push(`✗ Ivibet: ya no está disponible — ${escapeHtml(pr.reason ?? 'sin respuesta')}`);
    }
    if (books.includes('novibet')) anyReady = (await this.prepareNovibet(p, betFor('novibet'), amount, lines)) || anyReady;
    if (books.includes('betway')) anyReady = (await this.prepareBetway(id, p, betFor('betway'), amount, lines)) || anyReady;
    if (books.includes('onexbet')) await this.prepareDraft('onexbet', betFor('onexbet'), amount, lines);
    this.d.bets.log(id, 'amount', { amount, choice: p.choice });
    const buttons: Button[][] = [[{ text: '✏️ Otro monto', data: `do:${id}` }, ...(anyReady ? [{ text: '✅ Apostar', data: `dp:${id}` }] : [])]];
    await (reply ? reply : (t: string) => this.d.notifier.send(t, buttons).then(() => undefined))(lines.join('\n'));
    if (reply) await this.d.notifier.send('¿Confirmas?', buttons).catch(() => undefined);
    else void 0;
  }

  /** "Apostar": guarded against double taps, then 2FA, then a single placement. */
  private async apostar(id: string, p: Pending, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    if (p.placed) { await answer('Esta apuesta ya se colocó'); return; }
    if (p.placing) { await answer('Ya la estoy colocando, espera…'); return; }
    if (p.amount === undefined || !p.choice || p.choice === 'skip') { await answer('Primero elige casa y monto'); return; }
    if (this.d.totpSecret) {
      p.awaiting2fa = true;
      this.lastAsked = id;
      await answer('Código de seguridad');
      await reply('🔐 Escribe el código de 6 dígitos de Google Authenticator para confirmar la apuesta.');
      return;
    }
    await this.place(id, p, undefined, reply);
    void answer;
  }

  private async place(id: string, p: Pending, code: string | undefined, reply: (t: string) => Promise<void>): Promise<void> {
    if (p.placed || p.placing) { await reply('Esa apuesta ya está en proceso o colocada.'); return; }
    if (this.d.totpSecret && !verifyTotp(this.d.totpSecret, code ?? '')) {
      await reply('❌ Código incorrecto o vencido. Vuelve a tocar “Apostar” y escribe el código actual.');
      return;
    }
    p.placing = true; // set before any await: a second tap now hits the guard above
    try {
      const books = this.chosen(p);
      // Playdoit, Ivibet and Novibet (its cupón armed by the bot in its window) are placed from the bot; Betway's browser cupón and 1xBet's ticket by hand
      const botBooks: BookId[] = ['playdoit', 'ivibet', ...(p.novibetAdded?.length ? ['novibet' as BookId] : [])];
      const auto = books.filter((b) => botBooks.includes(b));
      const manual = books.filter((b) => !botBooks.includes(b));
      if (!this.d.placeBet || !auto.length) {
        await reply(`🔒 Confirmación verificada. La colocación automática aún no está habilitada: da el clic final de “Apostar” en ${books.map(name).join(', ')} (monto $${p.amount}).`);
        return;
      }
      const bet: Bet = { ...p.bet, stake: { ...(p.bet.stake ?? {}), amount: p.amount! } };
      const out: string[] = [];
      for (const book of auto) {
        const r = await this.d.placeBet({ book, bet, amount: p.amount! });
        this.d.bets.log(id, 'placed_attempt', { book, placed: r.placed, detail: r.detail });
        out.push(r.placed ? `✅ ${name(book)}: apostado $${p.amount}` : `❌ ${name(book)}: ${r.detail ?? 'no se colocó'}`);
      }
      for (const book of manual) out.push(`✋ ${name(book)}: colócala tú (monto $${p.amount})`);
      // «no pude confirmar» (la apuesta salió pero no se vio el resultado): se trata como colocada para que otro toque no la duplique
      p.placed = out.some((l) => l.startsWith('✅') || l.includes('no pude confirmar'));
      await reply(out.join('\n'));
    } catch (e) {
      await reply(`❌ No se pudo colocar: ${escapeHtml(e instanceof Error ? e.message : String(e))}`);
    } finally {
      p.placing = false;
      if (p.placed) this.pending.delete(id);
    }
  }

  /** Novibet: fresh quote, then the cupón armed in its window (Bet Builder per match, amount typed). The final click is the user's. */
  private async prepareNovibet(p: Pending, bet: Bet, amount: number, lines: string[]): Promise<boolean> {
    const nv = this.d.otherBooks?.get('novibet');
    const r = nv ? await nv.prepareBet(bet, { dryRun: true }).catch(failedResult) : failedResult('novibet no activo');
    const pr = priceOf('novibet', r);
    if (!pr.price) { lines.push(`✗ Novibet: ya no está disponible — ${escapeHtml(pr.reason ?? 'sin respuesta')}`); return false; }
    const infos = novibetInfoOf(r);
    const picks: NovibetPick[] = infos.flatMap((x) => (x.ref ? [{ eventId: x.ref.eventId, url: x.url, marketId: x.ref.marketId, caption: x.ref.caption, alias: x.ref.alias }] : []));
    const link = infos[0]?.url;
    if (!this.d.novibetSlip || picks.length !== bet.legs.length) {
      lines.push(`📲 Novibet: métela tú @ ${am(pr.price)} · $${amount}${link ? `\n${link}` : ''}`);
      return false;
    }
    try {
      const b = await buildSlip(this.d.novibetSlip, picks, { stake: amount });
      p.novibetAdded = picks;
      // el cupón es de ESTA apuesta: «Apostar» solo lo coloca si nadie armó otro después (y si el monto tecleado quedó)
      if (b.stakeOk) this.d.novibetSlip.claim(p.bet.requestId);
      const v = b.view;
      const house = v.parleyDecimal ?? (v.betBuilders.length === 1 ? v.betBuilders[0]!.decimal : undefined) ?? pr.price;
      lines.push(`🟢 Novibet: cupón armado en la ventana de tu Mac${b.stakeOk ? ` con $${amount}` : ` (escribe tú $${amount})`} @ ${am(house)} · pago $${(amount * house).toFixed(2)}`);
      if (Math.abs(house / pr.price - 1) > 0.04) lines.push(`⚠ Novibet movió la cuota: cotizada ${am(pr.price)}, el cupón dice ${am(house)}`);
      if (v.redundant) lines.push('⚠ Novibet quitó una pierna redundante del Bet Builder: revisa el cupón');
      if (/Iniciar sesi[oó]n/i.test(await this.d.novibetSlip.panelText().catch(() => ''))) lines.push('⚠ Inicia sesión en la ventana de Novibet (una sola vez) para poder apostar.');
      return true;
    } catch (e) {
      lines.push(`✗ Novibet: no se pudo armar el cupón — ${escapeHtml(e instanceof Error ? e.message : String(e))}${link ? `\n${link}` : ''}`);
      return false;
    }
  }

  /** Betway: arms the cupón in the browser window (when available) and always gives the draft ticket + link. */
  private async prepareBetway(id: string, p: Pending, bet: Bet, amount: number, lines: string[]): Promise<boolean> {
    const bw = this.d.otherBooks?.get('betway');
    const r = bw ? await bw.prepareBet(bet, { dryRun: true }).catch(failedResult) : failedResult('betway no activo');
    const pr = priceOf('betway', r);
    if (!pr.price) { lines.push(`✗ Betway: ya no está disponible — ${escapeHtml(pr.reason ?? 'sin respuesta')}`); return false; }
    const infos = betwayInfoOf(r);
    const picks = infos.flatMap((x) => (x.ref ? [{ eventId: x.ref.eventId, outcomeId: x.ref.outcomeId }] : []));
    let armed = false;
    const notes: string[] = [];
    if (this.d.betwaySlip && picks.length === infos.length && picks.length) {
      try {
        await this.d.betwaySlip.add(picks);
        p.betwayAdded = [...(p.betwayAdded ?? []).filter((x) => !picks.some((y) => y.outcomeId === x.outcomeId)), ...picks];
        const typed = await this.d.betwaySlip.setStake?.(amount, bet.type === 'parlay' ? 'parlay' : 'single').catch(() => false);
        armed = true;
        notes.push(`🟢 Cupón de Betway armado en la ventana de tu Mac${typed ? ` con $${amount}` : ''}: revísalo y pulsa “Apostar” tú.`);
      } catch (e) {
        notes.push(`⚠ No se pudo armar el cupón de Betway (${escapeHtml(e instanceof Error ? e.message : String(e))}); usa el ticket de abajo.`);
      }
    }
    const t = draftTicket({ house: 'Betway', bet, result: r, amount, urls: infos.map((x) => x.url), notes });
    lines.push(...(t ?? [`✗ Betway: sin precio`]));
    return armed;
  }

  /** A house with no cupón we can fill (1xBet): the ticket to place by hand, with the event link. */
  private async prepareDraft(book: 'onexbet', bet: Bet, amount: number, lines: string[]): Promise<void> {
    const eng = this.d.otherBooks?.get(book);
    const r = eng ? await eng.prepareBet(bet, { dryRun: true }).catch(failedResult) : failedResult(`${name(book)} no activo`);
    const pr = priceOf(book, r);
    if (!pr.price) { lines.push(`✗ ${name(book)}: ya no está disponible — ${escapeHtml(pr.reason ?? 'sin respuesta')}`); return; }
    const t = draftTicket({ house: name(book), bet, result: r, amount, urls: onexInfoOf(r).map((x) => x.url) });
    lines.push(...(t ?? [`✗ ${name(book)}: sin precio`]));
  }

  private async expire(id: string, p: Pending, answer: (t: string) => Promise<void>): Promise<void> {
    await answer('Este pick expiró');
    if (p.messageId) await this.d.notifier.edit(p.messageId, `${p.card}\n\n⏱ Expiró (las cuotas pueden haber cambiado).`, [[{ text: '🔄 Regenerar', data: `dreg:${id}` }]]).catch(() => undefined);
  }

  /**
   * «✂️ Elegir patas»: una lista con una casilla por pata (✅/⬜, se tocan para quitar o poner) y «Cotizar N patas», que
   * vuelve a cotizar SOLO esas en las casas y manda su tarjeta normal (casa → monto → Apostar). Pensado para las combinadas
   * largas (Las Benditas, 10–15 patas): quedarte con 6, o quitar la que no está en la casa.
   */
  private async legButton(action: string, parts: string[], answer: (t: string) => Promise<void>): Promise<void> {
    const id = action === 'dlt' ? parts[2]! : parts[1]!;
    const lp = this.legPick.get(id);
    if (!lp || this.now() - lp.at > 6 * 3600_000) { await answer('Esa combinada ya no está disponible: usa /reenviar'); return; }
    if (action === 'dl') {
      await answer('Elige las patas');
      lp.messageId = await this.d.notifier.send(legPickText(lp.bet, lp.on, lp.ctx.channel), legPickButtons(id, lp.on)).catch(() => undefined);
      return;
    }
    if (action === 'dlt' || action === 'dlall') {
      if (action === 'dlt') { const i = Number(parts[1]); if (i >= 0 && i < lp.on.length) lp.on[i] = !lp.on[i]; }
      else { const all = lp.on.every(Boolean); lp.on = lp.on.map(() => !all); }
      await answer(`${lp.on.filter(Boolean).length} de ${lp.on.length}`);
      if (lp.messageId) await this.d.notifier.edit(lp.messageId, legPickText(lp.bet, lp.on, lp.ctx.channel), legPickButtons(id, lp.on)).catch(() => undefined);
      return;
    }
    // dlok: cotizar solo las marcadas
    const legs = lp.bet.legs.filter((_, i) => lp.on[i]);
    if (!legs.length) { await answer('Marca al menos una pata'); return; }
    await answer(`Cotizando ${legs.length} pata(s)…`);
    const mask = lp.on.reduce((m, on, i) => (on ? m + 2 ** i : m), 0).toString(36);
    const bet = subsetBet(lp.bet, lp.on, `${id}-s${mask}`);
    if (lp.messageId) await this.d.notifier.edit(lp.messageId, `${legPickText(lp.bet, lp.on, lp.ctx.channel)}\n\n➡️ <b>Cotizando ${legs.length} de ${lp.on.length}</b>`).catch(() => undefined);
    this.d.bets.upsert?.(bet, 'NEEDS_REVIEW', { source_channel: lp.ctx.channel });
    this.d.bets.log(bet.requestId, 'legs_picked', { from: id, legs: lp.on.map((on, i) => (on ? i + 1 : 0)).filter(Boolean) });
    const r = await this.d.engine.prepareBet(bet, { dryRun: true }).catch(failedResult);
    await this.propose(bet, r, lp.ctx);
  }

  private async regenerate(id: string, p: Pending, answer: (t: string) => Promise<void>): Promise<void> {
    await answer('Actualizando…');
    const r = await this.d.engine.prepareBet(p.bet, { hold: true }).catch(failedResult);
    p.at = this.now();
    p.choice = undefined;
    p.amount = undefined;
    // antes se borraba DESPUÉS de proponer y se llevaba la tarjeta nueva («ya no está disponible» en sus botones)
    this.pending.delete(id);
    await this.propose(p.bet, r, { channel: p.channel, quoteLazy: p.quotedLazy });
  }

  /** «🔎 Cotizar en Novibet»: cotiza ahora las casas a pedido y manda la tarjeta completa (Playdoit ya está cotizado). */
  private async quoteLazy(id: string, p: Pending, answer: (t: string) => Promise<void>): Promise<void> {
    if (p.choice) { await answer(`Ya elegiste: ${label(p.choice)}`); return; }
    await answer('Cotizando…');
    const playdoit = p.results.get('playdoit') ?? (await this.d.engine.prepareBet(p.bet, { dryRun: true }).catch(failedResult));
    this.pending.delete(id);
    await this.propose(p.bet, playdoit, { channel: p.channel, quoteLazy: true });
    const fresh = this.pending.get(id);
    if (fresh) fresh.quotedLazy = true;
  }
}

type ProposeCtx = { channel?: string; warnings?: string[]; replyTo?: string; feedback?: boolean; /** cotizar también las casas a pedido */ quoteLazy?: boolean };

/** The same pick with only the chosen legs (the tipster's combined odds no longer apply). Exported for tests. */
export function subsetBet(bet: Bet, on: boolean[], requestId: string): Bet {
  const legs = bet.legs.filter((_, i) => on[i]);
  const { odds: _combined, ...rest } = bet;
  void _combined;
  return { ...rest, requestId, type: legs.length > 1 ? 'parlay' : 'single', legs } as Bet;
}

/** The checklist message of «✂️ Elegir patas». Exported for tests. */
export function legPickText(bet: Bet, on: boolean[], channel?: string): string {
  const n = on.filter(Boolean).length;
  return [
    `✂️ <b>Elige las patas</b> · ${n} de ${on.length}`,
    ...(channel ? [`📢 ${escapeHtml(channel)}`] : []),
    '',
    ...bet.legs.map((l, i) => {
      const match = [l.event.home, l.event.away].filter(Boolean).join(' vs ') || (l.event.participants ?? []).join(' vs ');
      return `${on[i] ? '✅' : '⬜'} ${i + 1}. <b>${escapeHtml(match || '?')}</b> — ${escapeHtml(legLabel(l))}`;
    }),
    '',
    '<i>Toca una pata para quitarla o ponerla; luego «Cotizar».</i>',
  ].join('\n');
}

export function legPickButtons(id: string, on: boolean[]): Button[][] {
  const rows: Button[][] = [];
  const btn = (i: number): Button => ({ text: `${on[i] ? '✅' : '⬜'} ${i + 1}`, data: `dlt:${i}:${id}` });
  for (let i = 0; i < on.length; i += 5) rows.push(on.slice(i, i + 5).map((_, j) => btn(i + j)));
  const n = on.filter(Boolean).length;
  rows.push([{ text: on.every(Boolean) ? '⬜ Ninguna' : '✅ Todas', data: `dlall:${id}` }, { text: `💰 Cotizar ${n} pata${n === 1 ? '' : 's'}`, data: `dlok:${id}` }]);
  return rows;
}

function label(c: Choice, available: BookId[] = []): string {
  return c === 'all' ? `Todas (${available.map(name).join(' + ')})` : c === 'skip' ? 'Dejar pasar' : name(c);
}

/** The card text (HTML). Exported for tests. */
/**
 * Tarjeta del pick (2026-10-21, estilo limpio): el canal arriba · partido y hora · el pick en grande y su mercado en cursiva · una línea por casa con la
 * mejor marcada (★ y cuánto paga de más) · monto y por qué. Los motivos largos se quedan en el registro.
 */
export function proposalText(bet: Bet, playdoit: BetResult, prices: BookPrice[], ctx: { channel?: string; warnings?: string[]; others?: BetResult[] } = {}): string {
  // la hora del partido sale de la casa que lo encontró (si Playdoit no, la de Novibet…)
  const lines = [...(ctx.channel ? [`📢 <b>${escapeHtml(ctx.channel)}</b>`, ''] : []), ...picksBlock(bet, playdoit, undefined, ctx.others)];
  if (bet.meta?.deal === 'trato') lines.push('🤝 <i>Trato: gratis; si gana, piden pagar la siguiente (esa la decides tú)</i>');
  lines.push(RULE);
  const ok = prices.filter((p): p is BookPrice & { price: number } => p.price !== undefined).sort((a, b) => b.price - a.price);
  // una cuota aproximada (Bet Builder sin cotizar) no compite por la ★: con piernas ligadas el producto puede inflarse mucho
  const firm = ok.filter((p) => !/aprox/.test(p.tag ?? ''));
  const best = firm.length >= 2 && firm[0]!.price > firm[1]!.price ? firm[0] : undefined;
  const quote = (p: BookPrice & { price: number }) => {
    const ready = p.book === 'playdoit' && playdoit.status === 'READY' ? ' ✓' : '';
    // la línea vecina va en su propio renglón, en palabras: qué se apuesta en esa casa y por qué
    const alt = `${p.tag ? ` · <i>${escapeHtml(p.tag)}</i>` : ''}${p.note ? `\n         <i>≈ ${escapeHtml(p.note)}</i>` : ''}`;
    if (p === best) return `★ ${name(p.book)} <b>${p.price.toFixed(2)}</b>  +${((p.price / firm[1]!.price - 1) * 100).toFixed(1)}%${ready}${alt}`;
    return `${name(p.book)} ${/aprox/.test(p.tag ?? '') ? '≈' : ''}${p.price.toFixed(2)}${ready}${alt}`;
  };
  const quotes = [...ok.map(quote), ...prices.filter((x) => x.price === undefined).map((x) => `${name(x.book)} ✗ <i>${escapeHtml(whyNot(x.reason, x.alts))}</i>`)];
  // la ★ primero; las aproximadas al final
  quotes.sort((a, b) => Number(b.startsWith('★')) - Number(a.startsWith('★')) || Number(a.includes('aprox')) - Number(b.includes('aprox')));
  quotes.forEach((q, i) => lines.push(i === 0 ? `💰 ${q}` : `      ${q}`));
  if (ok.length >= 2 && !best) lines.push('      <i>misma cuota en todas</i>');
  const [tier, ...why] = (bet.meta?.stakeWhy ?? '').split(' · ').filter(Boolean);
  if (bet.stake?.amount) lines.push(`💵 <b>$${bet.stake.amount}</b>${tier ? ` · ${escapeHtml(tier)}` : ''}`);
  if (why.length) lines.push(`<i>${escapeHtml(why.join(' · '))}</i>`);
  for (const w of ctx.warnings ?? []) lines.push(`⚠️ <i>${escapeHtml(w)}</i>`);
  return lines.join('\n');
}
