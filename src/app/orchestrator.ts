/**
 * Telegram → interpretation → normalization → risk → engine → notification (ported and extended
 * from betbot/orchestrator.py). Each message unit is processed in isolation: an error stops THAT
 * bet at the stage where it happened and never the monitoring of the others.
 *
 * Latency: extraction is the only LLM call on the critical path; the adversarial verification runs
 * in parallel with the engine (QB_VERIFY_MODE=parallel) and the READY card is sent only when both
 * finished — a failed verification empties the slip and asks for review.
 */
import { runPlan, type PlanDeps } from './plan-commands.js';
import type { StakeSuggestion } from '../risk/channel-stakes.js';
import type { TicketFlow } from '../approve/flow.js';
import type { BookEngine, BookId } from '../books/types.js';
import { ComparisonMemo, comparisonLines, priceOf, quoteOtherBooks } from './compare.js';
import { allChannelStats, channelStats, detailText, gradeText, lastPicksText, listText, toGrade } from '../verify/channel-stats.js';
import type { PickRow } from '../verify/pick-ledger.js';
import type { PickDecision } from './decision.js';
import type { AppConfig } from '../config/app-config.js';
import type { PlaydoitEngine, SlipEvent } from '../engine/engine.js';
import { InterpretationError, type Interpreter, type TipImage, type TipInput } from '../interpret/interpreter.js';
import type { Extraction } from '../interpret/schema.js';
import { extractionToBet, type InterpretedBet } from '../interpret/to-bet.js';
import type { MarketNormalizer } from '../markets/normalizer.js';
import { BetSchema, type Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { escapeHtml, type Button, type Notifier } from '../notify/notifier.js';
import type { Logger } from '../observability/logger.js';
import { dayLog } from '../present/day-log.js';
import { dayListCard, menuCard, rangeListCard } from '../present/bet-list.js';
import { reviewCard } from '../present/cards.js';
import { normalizeName } from '../catalog/normalize.js';
import { feedbackRow, type FeedbackStore } from './feedback.js';
import { resultLines, reviewLines } from '../present/describe.js';
import { parseStake, RiskBlocked, type Staking } from '../risk/staking.js';
import { localDay } from '../store/db.js';
import { priceFarFromTip } from '../engine/price-sanity.js';
import { equivalentLineOnly } from '../interpret/equivalent-line.js';
import { focusPiece, slipChunks, splitExtraction, withOnlyChunk } from '../interpret/split.js';
import type { BetRow, BetStore } from '../store/bets.js';
import type { TicketStore } from '../store/tickets.js';
import { looksLikeBetText } from '../telegram/bet-text.js';
import type { TipUnit } from '../telegram/listener.js';

export interface OrchestratorDeps {
  engine: PlaydoitEngine;
  bets: BetStore;
  normalizer: MarketNormalizer;
  staking: Staking;
  notifier: Notifier;
  interpreter?: Interpreter;
  cfg: AppConfig;
  log: Logger;
  status?: () => Promise<string[]>;
  /** Remote-confirmation tickets (Fase 2, 2026-10-01) — both optional so existing callers/tests that
   * don't pass them see zero behaviour change. With both set, `/remoto on` routes every pick through
   * TicketFlow.propose() instead of the auto-prepare/NEEDS_REVIEW tree below. */
  ticketFlow?: TicketFlow;
  tickets?: TicketStore;
  /** Other active books (QB_BOOKS minus playdoit), quoted in dryRun after each pick to say where it
   * pays more. Optional: without it the normal flow is Playdoit-only, as before. */
  otherBooks?: Map<BookId, BookEngine>;
  /** Casas a pedido (modo ligero): fuera de la comparación automática; se cotizan al preparar a mano o con «🔎 Cotizar». */
  lazyBooks?: ReadonlySet<BookId>;
  /** Decision card per pick (comparison → which book → amount). Without it: the old two messages. */
  decision?: PickDecision;
  /** Settles non-bot bets whose event ended (web lookup). Optional. */
  verifier?: { run: (o?: { limit?: number }) => Promise<{ checked: number; settled: number }> };
  /** Plan del día por el bot (/plan, /casas, /carpeta, /silenciar, /activar). Optional. */
  plan?: PlanDeps;
  /** Trazabilidad: lista de picks con resultado y verificación con SofaScore (`/picks`, botón «🔎 Verificar resultados»). Optional. */
  picks?: { lines(limit: number): string[]; verify(): Promise<string>; mark(id: string, verdict: string): string; rows?(): PickRow[]; setResult?(id: string, v: 'won' | 'lost' | 'void'): void };
  /** Monto por pick según el nivel del stake y el canal (src/risk/channel-stakes.ts); `/canales`. Optional. */
  /** `/practicar`: vuelve a leer de Telegram un mensaje ya recibido (texto + fotos). Optional. */
  practiceSource?: { fetch(chatId: string, messageId: number): Promise<{ text?: string; photos: TipImage[] } | undefined> };
  /** `/reenviar`: relee de Telegram todos los mensajes desde `sinceIso` y los repite como práctica (src/app/system.ts). Optional. */
  replay?: (sinceIso: string, say: (t: string) => Promise<void>, only?: string[]) => Promise<{ messages: number; picks: number }>;
  /** Calificaciones 👍/👎 de las alertas y correcciones que entran al prompt (src/app/feedback.ts). Optional. */
  feedback?: FeedbackStore;
  channelStakes?: { suggest(channel: string, text: string, stakeRaw: string | null | undefined): StakeSuggestion; lines(): string[] };
  /** Reintentos con la IA saturada (tests): esperas entre rondas y cuánto se juntan los picks antes del aviso único. */
  llmRetry?: { delaysMs?: number[]; noticeDelayMs?: number };
}

const REMOTE_FLAG = 'remote_mode';
/** Picks recovered after downtime are announced (not prepared) while younger than this. */
const STALE_NOTIFY_MAX_MIN = 90;
/**
 * IA saturada (429 por minuto, 503 «high demand», sin respuesta): el pick no se pierde, vuelve a intentarse a los 2, 5, 10 y 20 min
 * (o lo que pida la API, si es más). 16–17 nov 2026: 34 picks se perdieron así sin ningún aviso.
 */
const LLM_RETRY_DELAYS_MS = [2, 5, 10, 20].map((m) => m * 60_000);
/** Un pick leído tarde (reintento o recuperado) pasado esto ya no se prepara solo: va como «🕒 Pick atrasado», igual que el catch-up. */
const FRESH_MIN = 15;
/** Más de esto en RECEIVED («Interpretando…» o a medio preparar) sin moverse = atorado. */
const STUCK_MIN = 10;
/** Una preparación en vuelo desde hace más de esto (la Mac se suspendió a media llamada) también cuenta como atorada. */
const STUCK_INFLIGHT_MIN = 20;
/** Cada cuánto se buscan picks atorados, y cuántos se reprocesan como mucho por pasada. */
const RECOVER_EVERY_MS = 5 * 60_000;
const RECOVER_LIMIT = 10;

const hhmm = (t: number) => new Date(t).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });

/** Falla pasajera de la IA (saturada, límite por minuto, sin respuesta): el pick va a la cola de reintento en vez de perderse. */
export function llmTransient(e: unknown): boolean {
  if (!(e instanceof InterpretationError) || e.kind !== 'api') return false;
  return e.transient || /\b(408|429|500|502|503|504|529)\b|abort|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(e.message);
}

/** Huella de una apuesta: partidos (sin acentos, en cualquier orden), mercado, lado y línea de cada pierna. */
export function betSignature(bet: Bet): string {
  // cada equipo por su palabra más distintiva («RB Leipzig» = «Leipzig»); ganador y 1X2 al mismo equipo son la misma apuesta
  const f = (t?: string) => (t ? normalizeName(t).tokens.reduce((a, b) => (b.length > a.length ? b : a), '') : '');
  const kind = (l: Bet['legs'][number]) => (l.market.kind === 'match_result' && l.selection.side !== 'draw' ? 'moneyline' : l.market.kind);
  return bet.legs.map((l) => [[f(l.event.home), f(l.event.away), ...(l.event.participants ?? []).map(f)].filter(Boolean).sort().join('/'), kind(l), l.market.period, l.selection.side ?? '', l.selection.line ?? '', l.selection.value ?? ''].join('|')).sort().join(' + ');
}

const card = (lines: string[]) => {
  const [head, ...rest] = lines;
  return [`<b>${escapeHtml(head ?? '')}</b>`, ...rest.map(escapeHtml)].join('\n');
};

/**
 * Canales cuyas listas de pronósticos son UNA combinada (`QB_PARLAY_LIST_CHANNELS`, palabras separadas por coma; por defecto
 * «benditas»). Si el mensaje dice «simples», «sencillas», «sueltas» o «individuales», se respeta.
 */
/**
 * «QUINIELA … RESULTADO EXACTO» con las casillas vacías: la tabla de partidos sin marcadores (todavía no es apuesta). Por el OCR
 * local, sin IA. Con marcadores («Sevilla 2-1 Alavés») NO entra aquí: la lee la IA (una sencilla a marcador exacto por fila).
 */
export function emptyQuiniela(text: string): boolean {
  const t = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (!/quiniela/.test(t) || !/resultado exacto|marcador exacto/.test(t)) return false;
  const ocr = t.split(/texto leido por ocr/).slice(1).join(' ') || t;
  // marcadores escritos: «2-1», «2 - 1», «2:1» (sin contar fechas tipo 06.11)
  return !/(^|[^\d.])\d{1,2}\s*[-–:]\s*\d{1,2}(?![\d.])/.test(ocr.replace(/\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/g, ' ').replace(/\b\d{1,2}:\d{2}\s*h?\b/g, ' '));
}

export function listIsParlay(channel: string, text: string, env = process.env.QB_PARLAY_LIST_CHANNELS ?? 'benditas'): boolean {
  const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = env.split(',').map((w) => fold(w.trim())).filter(Boolean);
  if (!words.some((w) => fold(channel).includes(w))) return false;
  return !/\b(simples?|sencillas?|sueltas?|individuales?)\b/.test(fold(text));
}

export class Orchestrator {
  private recent = new Map<string, { betId: string; at: number; unit: TipUnit }>();
  readonly timings = new Map<string, Record<string, number>>();
  private warnedNoInterpreter = false;

  constructor(private readonly d: OrchestratorDeps) {
    d.engine.events.on('slip', (e: SlipEvent) => void this.onSlip(e).catch((err) => d.log.warn(`slip event handling failed: ${err}`)));
    d.notifier.onCommand((c) => this.command(c.command, c.args, c.reply));
    d.notifier.onButton((b) => this.button(b.data, b.answer, b.reply));
    d.notifier.onText(async (t) => {
      try {
        // a pending amount / 2FA code is consumed first; then a correction after 👎; otherwise bare words open the menu
        if (d.decision && (await d.decision.text(t.text, t.reply))) return;
        if (await this.feedbackNote(t.text, t.reply)) return;
        const word = t.text.trim().toLowerCase();
        if (word === 'apuestas' || word === 'menu' || word === 'menú') { const m = menuCard(); await d.notifier.send(m.html, m.buttons); return; }
        await d.ticketFlow?.text(t.text, t.reply);
      } catch (e) {
        d.log.warn(`[approve] text handler failed: ${e}`);
      }
    });
  }

  private remoteModeOn(): boolean {
    return !!this.d.ticketFlow && this.d.tickets?.getFlag(REMOTE_FLAG) === '1';
  }

  /** Every message about a pick says which channel it came from (second line, under the title). */
  private async notify(lines: string[], buttons?: Button[][], ctx: { betId?: string; channel?: string; replyTo?: string } = {}): Promise<void> {
    const channel = ctx.channel ?? (ctx.betId ? this.d.bets.get(ctx.betId)?.bet.source_channel ?? undefined : undefined);
    if (channel && lines.length) lines = [lines[0]!, `📢 ${channel}`, ...lines.slice(1)];
    try {
      await this.d.notifier.send(card(lines), buttons, ctx.replyTo ? { replyTo: ctx.replyTo } : undefined);
    } catch (e) {
      this.d.log.warn(`notification failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private mutedAsked = new Set<string>();

  /**
   * Aprende por canal: si casi todo lo que manda un canal no se puede apostar (de pago, sin partido, de otro deporte o
   * irreconocible), lo dice UNA vez con un botón para silenciarlo (plan del día). No silencia nada por su cuenta.
   */
  private async suggestMute(u: TipUnit): Promise<void> {
    const channel = u.channelName ?? u.channelId;
    if (!this.d.plan || this.mutedAsked.has(u.channelId)) return;
    const last = this.d.bets.channelRecent(channel, 12);
    if (last.length < 8) return;
    const why = (r: (typeof last)[number]): string | undefined => (r.summary?.startsWith('Pick de pago') ? 'de pago' : r.summary?.startsWith('Pick incompleto') ? 'sin partido' : r.summary?.startsWith('Deporte no soportado') ? 'otro deporte' : r.error_code === 'MARKET_UNRECOGNIZED' ? 'irreconocible' : undefined);
    const bad = last.map(why).filter((x): x is string => !!x);
    if (bad.length < Math.ceil(last.length * 0.8)) return;
    this.mutedAsked.add(u.channelId);
    const count = Object.entries(bad.reduce<Record<string, number>>((a, k) => ({ ...a, [k]: (a[k] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(', ');
    await this.d.notifier.send(`🔇 <b>${escapeHtml(channel)}</b>: ${bad.length} de sus últimos ${last.length} picks no se podían apostar (${count}). ¿Lo silencio?`, [[{ text: '🔇 Silenciar', data: `mute:${u.channelId}` }, { text: 'Seguir oyéndolo', data: `keep:${u.channelId}` }]]).catch(() => undefined);
  }

  /** «Preparar» busca en TODAS las casas del día (Playdoit + las demás): el botón lo dice para que no parezca solo Playdoit. */
  private prepButtons(id: string, anyway = false): Button[][] {
    const NAMES: Record<string, string> = { playdoit: 'Playdoit', novibet: 'Novibet', ivibet: 'Ivibet', onexbet: '1xBet', betway: 'Betway' };
    const prep = anyway ? '✅ Preparar igual' : '✅ Preparar';
    const drop = { text: '❌ Descartar', data: `drop:${id}` };
    if (!this.d.otherBooks?.size) return [[{ text: prep, data: `prep:${id}` }, drop]];
    const books = ['playdoit', ...this.d.otherBooks.keys()].map((b) => NAMES[b] ?? b).join(' + ');
    return [[{ text: `${prep} · ${books}`, data: `prep:${id}` }], [drop]];
  }

  /**
   * Tarjeta ya armada en HTML (src/present/cards.ts). Con `betId`: va como respuesta al pick original del canal y lleva los
   * botones para calificar la lectura (👍/👎).
   */
  private async card(html: string, buttons?: Button[][], betId?: string): Promise<void> {
    try {
      const rows = betId && this.d.feedback ? [...(buttons ?? []), feedbackRow(betId)] : buttons;
      const mid = await this.d.notifier.send(html, rows, betId ? { replyTo: this.replyFor.get(betId) } : undefined);
      if (betId && mid) {
        this.cardFor.set(betId, mid);
        if (this.cardFor.size > 300) this.cardFor.delete(this.cardFor.keys().next().value!);
      }
    } catch (e) {
      this.d.log.warn(`notification failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  static betId(u: Pick<TipUnit, 'channelId' | 'messageIds'>): string {
    return `tg${u.channelId.replace(/^-100/, '').replace(/^-/, '')}-${u.messageIds[0]}`;
  }

  /**
   * Entry point for every message unit. Units from the Telegram pipeline are already classified as
   * a pick (context window + OCR); raw units (tests, other sources) go through the text pre-filter.
   * Returns what the interpretation concluded (for pattern learning).
   */
  async handleUnit(u: TipUnit): Promise<InterpretedBet['status'] | 'IGNORED' | 'FAILED'> {
    const id = u.betId ?? Orchestrator.betId(u);
    const t0 = performance.now();
    if (!u.practice) this.maybeRecover();
    const mark = Date.now();
    this.inFlight.set(id, mark);
    try {
      if (!u.classified && !u.images.length) {
        // a short text right after a bet under review completes it ("el momio es +100", "1u")
        const rec = this.recent.get(u.channelId);
        const row = rec ? this.d.bets.get(rec.betId)?.bet : undefined;
        if (rec && u.text && isSupplement(u.text) && Date.now() - rec.at <= this.d.cfg.telegram.supplementWindowMs && row && ['NEEDS_REVIEW', 'UNRECOGNIZED'].includes(row.status)) {
          this.d.log.info(`[orchestrator] supplementing ${rec.betId} with a follow-up message`);
          const merged: TipUnit = { ...rec.unit, text: [rec.unit.text, u.text].filter(Boolean).join('\n'), messageIds: [...rec.unit.messageIds, ...u.messageIds] };
          return await this.interpretAndRun(rec.betId, merged, t0);
        }
        if (!looksLikeBetText(u.text)) {
          this.d.bets.upsertRaw(id, { status: 'IGNORED', summary: 'Mensaje sin apuesta', rawText: u.text, channel: u.channelName ?? u.channelId, receivedAt: u.receivedAt });
          return 'IGNORED';
        }
      }
      return await this.interpretAndRun(id, u, t0);
    } catch (e) {
      this.d.log.error(`[orchestrator] unexpected error on ${id}: ${e instanceof Error ? e.stack : e}`);
      this.d.bets.upsertRaw(id, { status: 'FAILED', summary: 'Error procesando mensaje', rawText: u.text, error: { code: 'INTERNAL', message: String(e) }, receivedAt: u.receivedAt });
      await this.notify([`✗ Error procesando un mensaje (${id})`, String(e instanceof Error ? e.message : e)], undefined, { channel: u.channelName ?? u.channelId });
      return 'FAILED';
    } finally {
      if (this.inFlight.get(id) === mark) this.inFlight.delete(id);
    }
  }

  private async interpretAndRun(id: string, u: TipUnit, t0: number): Promise<InterpretedBet['status'] | 'FAILED'> {
    const channel = u.channelName ?? u.channelId;
    this.d.bets.upsertRaw(id, { status: 'RECEIVED', summary: 'Interpretando…', rawText: u.text, channel, receivedAt: u.receivedAt });
    if (!this.d.interpreter) {
      this.d.bets.upsertRaw(id, { status: 'FAILED', summary: 'Intérprete no configurado', rawText: u.text, channel, error: { code: 'INTERNAL', message: 'LLM provider not configured (GEMINI_API_KEY / ANTHROPIC_API_KEY)' }, receivedAt: u.receivedAt });
      // one notice (not one per channel message): without an interpreter every bet-looking message would repeat it
      if (!this.warnedNoInterpreter) {
        this.warnedNoInterpreter = true;
        await this.notify(['✗ Llegan picks pero el intérprete no está configurado (GEMINI_API_KEY, QWEN_API_KEY o ANTHROPIC_API_KEY): no se interpretarán hasta configurarlo. Aviso único; los demás quedan en el log.'], undefined, { channel });
      } else this.d.log.warn(`[orchestrator] ${id}: intérprete no configurado`);
      return 'FAILED';
    }
    // quiniela de marcador exacto SIN marcadores (Dm7, 2026-11-06): se ve en el OCR local, gratis — no se gasta la IA en ella
    if (emptyQuiniela(u.transcript ?? u.text ?? '')) {
      this.d.bets.upsertRaw(id, { status: 'IGNORED', summary: 'Quiniela sin marcadores todavía (no se avisa)', rawText: u.text, channel, receivedAt: u.receivedAt });
      this.d.log.info(`[orchestrator] ${id}: quiniela sin marcadores (sin llamar a la IA)`);
      if (u.practice) await this.practiceSilent(id, u, 'Quiniela sin marcadores todavía');
      return 'NOT_A_BET';
    }
    const input: TipInput = { text: u.text, images: u.images, transcript: u.transcript, lessons: this.d.feedback?.lessons() };
    let extraction: Extraction;
    try {
      const x = await this.d.interpreter.extract(input);
      extraction = x.extraction;
      this.timing(id, 'extract', x.ms);
    } catch (e) {
      const msg = e instanceof InterpretationError ? `${e.kind}: ${e.message}` : String(e);
      // IA saturada (429/503/sin respuesta): a la cola de reintento, con UN aviso para todos, en vez de perderlo sin decir nada
      if (llmTransient(e) && this.queueLlmRetry(id, u, msg, (e as InterpretationError).retryAfterMs)) return 'FAILED';
      this.d.bets.upsertRaw(id, { status: 'FAILED', summary: 'No se pudo interpretar', rawText: u.text, channel, error: { code: 'INTERPRETATION', message: msg }, receivedAt: u.receivedAt });
      // Fallas de la API del modelo (p. ej. saldo agotado) y tope de presupuesto alcanzado: solo al log, sin
      // avisar por Telegram en cada mensaje (el aviso del presupuesto lo envía una sola vez el BudgetGuard).
      if (e instanceof InterpretationError && (e.kind === 'api' || e.kind === 'budget')) this.d.log.error(`[orchestrator] ${id}: ${msg}`);
      else await this.notify([`✗ No se pudo interpretar un mensaje (${id})`, msg], undefined, { channel });
      return 'FAILED';
    }
    this.llmRead(id);
    const base = { receivedAt: u.receivedAt, channel, messageIds: u.messageIds.map(String), rawText: u.transcript ?? u.text, imagePaths: u.imagePaths, stakeFor: (x: Extraction) => this.stakeFor(x, channel, u.transcript ?? u.text ?? ''), sourceText: u.transcript ?? u.text };
    // canales cuyas listas son UNA combinada (Las Benditas, 2026-11-06): la lista no se parte en sencillas, salvo que lo diga
    if (extraction.separate_singles && extraction.legs.length > 1 && listIsParlay(channel, u.transcript ?? u.text ?? '')) {
      extraction = { ...extraction, separate_singles: false, bet_type: 'parlay' };
      this.d.log.info(`[orchestrator] ${id}: lista de ${extraction.legs.length} en «${channel}» = una combinada (QB_PARLAY_LIST_CHANNELS)`);
    }
    const pieces = splitExtraction(extraction);
    if (pieces.length > 1) {
      // several bets in one message (independent singles, or different slips posted together): one alert per bet
      this.d.bets.upsertRaw(id, { status: 'IGNORED', summary: `Varias apuestas: ${pieces.length} alertas (${id}-1…-${pieces.length})`, rawText: u.text, channel, receivedAt: u.receivedAt });
      const statuses: string[] = [];
      const src = u.transcript ?? u.text ?? '';
      for (const [i, piece0] of pieces.entries()) {
        // cada apuesta con SU cupón: su cuota impresa y, para el verificador, solo su texto (y su foto si hay una por cupón)
        const focus = focusPiece(src, piece0);
        const piece = focus?.odds && !piece0.combined_odds_raw ? { ...piece0, combined_odds_raw: focus.odds } : piece0;
        const pieceInput: TipInput = focus
          ? { ...input, transcript: withOnlyChunk(src, focus.chunk), text: input.transcript ? input.text : withOnlyChunk(src, focus.chunk), images: input.images.length === slipChunks(src).length ? [input.images[focus.index]!] : input.images }
          : input;
        const ib = extractionToBet(piece, this.d.normalizer, { ...base, requestId: `${id}-${i + 1}` });
        await this.route(`${id}-${i + 1}`, u, ib, pieceInput, piece);
        statuses.push(ib.status);
      }
      this.recent.set(u.channelId, { betId: `${id}-1`, at: Date.now(), unit: u });
      return statuses.includes('OK') ? 'OK' : (statuses[0] as InterpretedBet['status']);
    }
    const interpreted = extractionToBet(extraction, this.d.normalizer, { ...base, requestId: id });
    const why = this.lastStakeWhy.get(channel);
    if (interpreted.bet && why) interpreted.bet.meta = { ...interpreted.bet.meta, stakeWhy: why };
    this.timing(id, 'normalize', performance.now() - t0 - (this.timings.get(id)?.extract ?? 0));
    this.recent.set(u.channelId, { betId: id, at: Date.now(), unit: u });
    this.d.bets.log(id, 'interpreted', { extraction, status: interpreted.status, reasons: interpreted.reasons, warnings: interpreted.warnings });
    await this.route(id, u, interpreted, input, extraction);
    return interpreted.status;
  }

  private lastStakeWhy = new Map<string, string>();
  /** Último pick de cada canal (para no avisar dos veces el mismo pick mandado como captura y como texto). */
  /** Últimos picks de cada canal (varios, no solo uno): el mismo pick mandado como captura y como texto, aunque haya otro en medio. */
  private readonly lastPick = new Map<string, Array<{ sig: string; id: string; at: number }>>();
  /** betId → id del mensaje con el pick original en el chat del bot (las alertas cuelgan de él). */
  private readonly replyFor = new Map<string, string>();
  /** Picks que TÚ mandaste preparar (botón): ahí sí se cotizan las casas a pedido. */
  private readonly humanPrep = new Set<string>();
  /** Id del mensaje de la tarjeta de cada pick: el ⚖️ de cuotas va como respuesta a ella (antes salía suelto). */
  private readonly cardFor = new Map<string, string>();
  /** No repetir un ⚖️ idéntico para el mismo pick (49967/49968 salieron dos iguales seguidos). */
  private readonly compared = new ComparisonMemo();
  /**
   * Un original por mensaje del canal (las revisiones y las sencillas separadas lo comparten). Se guarda la PROMESA del envío, no el id:
   * dos alertas del mismo mensaje que llegan juntas comparten el mismo envío, y si el envío falla (p. ej. se agotó el tiempo pero
   * Telegram sí lo entregó) no se vuelve a mandar la foto.
   */
  private readonly sourceSent = new Map<string, Promise<string | undefined>>();
  /** 👎 pulsado: la siguiente línea de texto libre es la corrección de esta alerta. */
  private awaitingNote?: { betId: string; at: number };

  /** Reenvía al chat del bot el pick tal como lo mandó el canal (foto(s) + texto), una sola vez, para comparar con la alerta. */
  private async showSource(id: string, u: TipUnit): Promise<void> {
    if (!this.d.notifier.sendSource || !u.original || process.env.QB_SHOW_SOURCE === '0') return;
    const key = u.betId ?? `${u.channelId}:${u.messageIds[0]}`;
    let sent = this.sourceSent.get(key);
    if (!sent) {
      sent = this.d.notifier.sendSource({ channel: u.channelName ?? u.channelId, text: u.original.text, photos: u.original.photos }).catch((e: unknown) => {
        this.d.log.warn(`[orchestrator] ${id}: no pude reenviar el original: ${e instanceof Error ? e.message : e}`);
        return undefined;
      });
      this.sourceSent.set(key, sent);
      if (this.sourceSent.size > 300) this.sourceSent.delete(this.sourceSent.keys().next().value!);
    }
    const msg = await sent;
    if (!msg) return;
    this.replyFor.set(id, msg);
    if (this.replyFor.size > 300) this.replyFor.delete(this.replyFor.keys().next().value!);
  }

  private stakeFor(x: Extraction, channel?: string, text = ''): number | undefined {
    try {
      if (this.d.channelStakes && channel) {
        // montos fijos del plan (normal / alto / stakazo) que solo bajan con mala racha; las compuertas de riesgo siguen mandando
        this.d.staking.checkGates();
        const s = this.d.channelStakes.suggest(channel, text, x.stake_raw);
        this.lastStakeWhy.set(channel, s.why);
        return this.d.cfg.risk.maxStakeAbs > 0 ? Math.min(s.amount, this.d.cfg.risk.maxStakeAbs) : s.amount;
      }
      return this.d.staking.stake(parseStake(x.stake_raw, x.units));
    } catch {
      return undefined; // gates are checked (and reported) before preparing
    }
  }

  private async route(id: string, u: TipUnit, ib: InterpretedBet, input: TipInput, extraction: Extraction): Promise<void> {
    const channel = u.channelName ?? u.channelId;
    if (ib.status === 'NOT_A_BET') {
      // de pago, incompleto o deporte no soportado: queda en el registro (qb bets) pero NO se avisa por Telegram
      const why0 = ib.reasons[0] ?? '';
      const summary = ib.ignore === 'paid' ? 'Pick de pago (no se avisa)'
        : ib.ignore === 'incomplete' ? `Pick incompleto (no se avisa): ${why0.replace(/^pick incompleto: /, '')}`
        : ib.ignore === 'postponed' ? 'Partido aplazado (no se avisa)'
        : ib.ignore === 'settled' ? 'Resultado de un pick ya jugado (no se avisa)'
        // «mercado que no se puede armar: «Jugador - Ace - Logros…»» no es un deporte: que la etiqueta diga cuál es
        : ib.ignore === 'unsupported' ? (/^mercado/.test(why0) ? `Mercado no soportado (no se avisa): ${why0.replace(/^mercado que no se puede armar: /, '')}` : /^publicidad/.test(why0) ? 'Publicidad de una casa (no se avisa)' : 'Deporte no soportado (no se avisa)')
        : 'Mensaje sin apuesta';
      this.d.bets.upsertRaw(id, { status: 'IGNORED', summary, rawText: u.text, channel, receivedAt: u.receivedAt, ...(ib.ignore ? { data: { extraction, ignore: ib.ignore } } : {}) });
      if (ib.ignore) { this.d.log.info(`[orchestrator] ${id}: ${summary}`); await this.suggestMute(u); }
      if (u.practice) await this.practiceSilent(id, u, summary.replace(/ \(no se avisa\)/, ''));
      return;
    }
    if (ib.status === 'UNRECOGNIZED' || !ib.bet) {
      this.d.bets.upsertRaw(id, { status: ib.status === 'UNRECOGNIZED' ? 'UNRECOGNIZED' : 'NEEDS_REVIEW', type: extraction.legs.length > 1 ? 'parlay' : 'single', legs: extraction.legs.length, summary: `${extraction.legs.length > 1 ? `Parlay ${extraction.legs.length} selecciones` : 'Single'} — no reconocida`, rawText: u.text, channel, error: { code: 'MARKET_UNRECOGNIZED', message: ib.reasons.join('; ') }, receivedAt: u.receivedAt, data: { extraction } });
      // no se puede apostar algo que no se reconoce: queda en `qb failed`, sin ruido en el chat (QB_NOTIFY_UNRECOGNIZED=1 lo devuelve)
      if (process.env.QB_NOTIFY_UNRECOGNIZED === '1') await this.notify(reviewLines(undefined, ib.reasons, '✗ No se reconoció la apuesta'), undefined, { channel });
      else { this.d.log.info(`[orchestrator] ${id}: no reconocida (no se avisa): ${ib.reasons.slice(0, 2).join('; ')}`); await this.suggestMute(u); }
      if (u.practice) await this.practiceSilent(id, u, 'No reconocí la apuesta', ib.reasons);
      return;
    }
    const bet = ib.bet;
    // el mismo pick dos veces (la captura y luego el texto, minutos después): una sola alerta
    {
      // en práctica / reenvío también (2026-11-06: la captura y el texto del mismo pick llegaban como dos alertas): ahí cuenta la
      // hora ORIGINAL del mensaje, porque el reenvío los repite seguidos; en vivo, la de llegada. Prácticas y vivo no se mezclan.
      const sig = betSignature(bet);
      const key = `${u.practice ? 'pr:' : ''}${u.channelId}`;
      const at = u.practice ? Date.parse(u.receivedAt) || Date.now() : Date.now();
      // 90 min (antes 20): SM Apuestas mandó el mismo parlay a los 20 min 22 s (68723/68724, 2026-11-09)
      const recent = (this.lastPick.get(key) ?? []).filter((p) => Math.abs(at - p.at) < 90 * 60_000);
      const prev = recent.find((p) => p.sig === sig && p.id !== id);
      if (prev) {
        this.d.bets.upsertRaw(id, { status: 'IGNORED', summary: `Repetido de ${prev.id} (no se avisa)`, rawText: u.text, channel, receivedAt: u.receivedAt });
        this.d.log.info(`[orchestrator] ${id}: mismo pick que ${prev.id}, no se avisa otra vez`);
        return;
      }
      this.lastPick.set(key, [...recent.slice(-9), { sig, id, at }]);
    }
    if (!u.stale || Date.now() - Date.parse(u.receivedAt) <= STALE_NOTIFY_MAX_MIN * 60_000) await this.showSource(id, u);
    if (u.stale) {
      // catch-up after downtime: too old to prepare automatically; kept for review and statistics, and
      // announced (with buttons) while it may still be actionable — the human decides, never automatic
      this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'STALE', error_message: 'mensaje antiguo (recuperado al reconectar): no se prepara automáticamente' });
      await this.announceStale(id, bet, channel, u.receivedAt);
      return;
    }
    if (this.remoteModeOn()) {
      // the whole point of remote mode is that nobody is at the browser to click "Preparar" — every
      // pick goes straight to a Telegram ticket (choose book → choose monto → the real click), instead
      // of the auto-prepare/NEEDS_REVIEW tree below.
      this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'REMOTE_PENDING', error_message: 'esperando confirmación remota por Telegram' });
      await this.d.ticketFlow!.propose(bet, channel);
      return;
    }
    try {
      this.d.staking.checkGates();
      // no stake from the tip → flat stake; a stake that cannot be computed blocks the bet
      if (!bet.stake) bet.stake = { amount: this.d.staking.stake() };
    } catch (e) {
      if (!(e instanceof RiskBlocked)) throw e;
      this.d.bets.upsert(bet, 'RISK_BLOCKED', { error_code: 'RISK_BLOCKED', error_message: e.reason });
      await this.card(reviewCard({ icon: '⛔', title: 'No se preparó', subtitle: `Gestión de riesgo: ${e.reason}`, bet, channel }), undefined, id);
      return;
    }
    const auto = ib.status === 'OK' && this.d.cfg.risk.autoPrepare && ib.confidence >= this.d.cfg.risk.minConfidenceAuto;
    if (!auto) {
      const reasons = ib.status === 'OK' ? [`confianza ${(ib.confidence * 100).toFixed(0)}% < ${(this.d.cfg.risk.minConfidenceAuto * 100).toFixed(0)}% o preparación automática desactivada`] : ib.reasons;
      this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'NEEDS_REVIEW', error_message: reasons.join('; ').slice(0, 500) });
      await this.card(reviewCard({ icon: '🟡', title: 'Revísala antes de prepararla', subtitle: 'La lectura tiene dudas', bet, reasons: [...reasons, ...ib.warnings], channel }), this.prepButtons(id), id);
      this.compareLater(bet);
      return;
    }
    await this.prepare(bet, { input, extraction, warnings: ib.warnings, practice: u.practice });
  }

  /** Prepare a bet in Playdoit (optionally verifying the interpretation in parallel). */
  async prepare(bet: Bet, v?: { input: TipInput; extraction: Extraction; warnings?: string[]; practice?: boolean }, opts: { quiet?: boolean } = {}): Promise<BetResult> {
    // en proceso: la recuperación de atorados no lo toca (salvo que pase de STUCK_INFLIGHT_MIN colgado)
    const mark = Date.now();
    if (!this.inFlight.has(bet.requestId)) this.inFlight.set(bet.requestId, mark);
    try {
      return await this.prepareNow(bet, v, opts);
    } finally {
      if (this.inFlight.get(bet.requestId) === mark) this.inFlight.delete(bet.requestId);
    }
  }

  private async prepareNow(bet: Bet, v?: { input: TipInput; extraction: Extraction; warnings?: string[]; practice?: boolean }, opts: { quiet?: boolean } = {}): Promise<BetResult> {
    this.d.bets.upsert(bet, 'RECEIVED');
    const mode = v && this.d.interpreter ? this.d.cfg.llm.verifyMode : 'off';
    let verification: { ok: boolean; discrepancies: string[] } | undefined;
    const verify = async () => {
      try {
        const r = await this.d.interpreter!.verify(v!.input, v!.extraction);
        this.timing(bet.requestId, 'verify', r.ms);
        // «Más de 4» ↔ 4.5 y «20+» ↔ 19.5 son la misma apuesta: si solo hay eso, no es discrepancia
        const real = r.verification.discrepancies.filter((d) => !equivalentLineOnly(d));
        const onlyEquivalent = r.verification.discrepancies.length > 0 && real.length === 0;
        return { ok: onlyEquivalent || (r.verification.matches && r.verification.confidence >= 0.6), discrepancies: real };
      } catch (e) {
        return { ok: false, discrepancies: [`verification failed: ${e instanceof Error ? e.message : e}`] };
      }
    };
    if (mode === 'sequential') {
      verification = await verify();
      if (!verification.ok) return this.verificationFailed(bet, verification.discrepancies);
    }
    // en práctica solo se cotiza: el cupón real se arma cuando eliges casa y monto (así una práctica no traba la cola)
    // con la tarjeta de decisión el cupón real se arma al elegir casa y monto (decision.amount): aquí solo se COTIZA. Antes se
    // apartaba el cupón y el siguiente pick esperaba en fila (MK BETS mandó 3 en 1 min: el 2º tardó 85 s y el 3º no salía, 2026-11-09)
    const quoteOnly = !!v?.practice || (!!this.d.decision && !opts.quiet);
    const run = async () => {
      const r = await this.d.engine.prepareBet(bet, quoteOnly ? { dryRun: true } : { hold: true });
      // un TIMEOUT de Playdoit casi siempre es pasajero (el reintento a mano salía en <0.5 s, 2026-11-09): un reintento automático
      if (r.status === 'FAILED' && r.error?.code === 'TIMEOUT') {
        this.d.log.warn(`[orchestrator] ${bet.requestId}: Playdoit no respondió a tiempo (${r.error.stage ?? '?'}): reintento una vez`);
        return this.d.engine.prepareBet(bet, quoteOnly ? { dryRun: true } : { hold: true });
      }
      return r;
    };
    const [result, ver] = await Promise.all([run(), mode === 'parallel' ? verify() : Promise.resolve(verification)]);
    this.timing(bet.requestId, 'prepare', result.timings.totalMs);
    if (ver && !ver.ok) {
      if (result.status === 'READY') await this.d.engine.clearSlipFor(bet.requestId);
      await this.verificationFailed(bet, ver.discrepancies, result);
      return result;
    }
    // la casa cotiza muy distinto que la captura → casi seguro es otra apuesta: a revisión, no «lista»
    const far = priceFarFromTip(result);
    if (far.length) {
      await this.d.engine.clearSlipFor(bet.requestId);
      await this.verificationFailed(bet, far, result);
      return result;
    }
    // armada desde la página «Meter apuestas» / la API: el resultado ya se ve ahí; sin tarjeta en Telegram (no viene de un canal)
    if (opts.quiet) return result;
    if (this.d.decision) {
      const channel = this.d.bets.get(bet.requestId)?.bet.source_channel ?? undefined;
      const quoteLazy = this.humanPrep.delete(bet.requestId);
      if (await this.d.decision.propose(bet, result, { channel, warnings: v?.warnings, replyTo: this.replyFor.get(bet.requestId), feedback: !!this.d.feedback, quoteLazy })) return result;
    }
    const warn = (v?.warnings ?? []).map((w) => `⚠ ${w}`);
    const lines = [...resultLines(bet, result), ...warn];
    const buttons: Button[][] | undefined = result.status === 'READY' ? [[{ text: '⏭ Liberar cupón', data: `rel:${bet.requestId}` }]] : result.status !== 'FAILED' ? undefined : [[{ text: '🔁 Reintentar', data: `retry:${bet.requestId}` }]];
    await this.notify(lines, buttons, { betId: bet.requestId });
    this.compareLater(bet, result);
    return result;
  }

  /** Fire-and-forget: quote the other books (dryRun) and send the comparison as a second message, so
   * the Playdoit cupón is never held up waiting for another book's browser. */
  private compareLater(bet: Bet, playdoit?: BetResult): void {
    const lazy = this.d.lazyBooks;
    const others = this.d.otherBooks && lazy?.size ? new Map([...this.d.otherBooks].filter(([b]) => !lazy.has(b))) : this.d.otherBooks;
    if (!others?.size) return;
    void (async () => {
      const [pd, rest] = await Promise.all([
        playdoit ? Promise.resolve(priceOf('playdoit', playdoit)) : this.d.engine.prepareBet(bet, { dryRun: true }).then((r) => priceOf('playdoit', r)),
        quoteOtherBooks(bet, others),
      ]);
      const prices = [pd, ...rest];
      this.d.bets.log(bet.requestId, 'books_compared', { prices });
      const lines = comparisonLines(bet, prices);
      if (!this.compared.fresh(bet.requestId, lines)) return;
      await this.notify(lines, undefined, { betId: bet.requestId, replyTo: this.cardFor.get(bet.requestId) ?? this.replyFor.get(bet.requestId) });
    })().catch((e) => this.d.log.warn(`[compare] ${bet.requestId}: ${e instanceof Error ? e.message : e}`));
  }

  private async verificationFailed(bet: Bet, discrepancies: string[], result?: BetResult): Promise<BetResult> {
    this.d.bets.setStatus(bet.requestId, 'NEEDS_REVIEW', 'verification failed');
    this.d.bets.log(bet.requestId, 'verification_failed', { discrepancies });
    await this.card(reviewCard({ icon: '🟠', title: 'Revísala antes de apostar', subtitle: 'La segunda lectura no coincide en todo · cupón vaciado', bet, reasons: discrepancies, channel: this.d.bets.get(bet.requestId)?.bet.source_channel ?? bet.source?.channel ?? undefined }), this.prepButtons(bet.requestId, true), bet.requestId);
    return result ?? { requestId: bet.requestId, type: bet.type, status: 'FAILED', legs: [], failedLegs: [], error: { code: 'NEEDS_REVIEW', message: discrepancies.join('; '), stage: 'verify', retryable: false }, warnings: [], timings: { totalMs: 0, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: new Date().toISOString() };
  }

  private async onSlip(e: SlipEvent): Promise<void> {
    if (e.type === 'held') return;
    if (e.type === 'odds_changed') {
      this.d.bets.log(e.requestId, 'odds_changed', e.changes);
      await this.notify([`↕ Cambio de cuota en el cupón (${e.requestId})`, ...e.changes.map((c) => `${c.leg !== undefined ? `pierna ${c.leg + 1}: ` : ''}${c.name} ${c.from.toFixed(2)} → ${c.to.toFixed(2)}`)], undefined, { betId: e.requestId });
      return;
    }
    const row = this.d.bets.get(e.requestId)?.bet;
    if (!row || row.status === 'NEEDS_REVIEW') return;
    this.d.bets.setStatus(e.requestId, e.reason === 'RELEASED' ? 'RELEASED' : e.reason);
    if (e.reason === 'PLACED') await this.notify([`✓ Apuesta colocada (${e.requestId})`, row.summary ?? ''], undefined, { betId: e.requestId });
    if (e.reason === 'EXPIRED') await this.notify([`⏱ El cupón de ${e.requestId} expiró sin colocarse; se libera para la siguiente apuesta`], undefined, { betId: e.requestId });
  }

  /** `apuestas` menu selections (ab:day|month|all). Read-only over the bet store. */
  private async betsMenu(which: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    await answer('…');
    const today = localDay();
    if (which === 'day') { await reply(dayListCard(this.d.bets.listView(today), Date.now())); return; }
    if (which === 'month') { await reply(rangeListCard('Listado del mes', this.d.bets.listView(today.slice(0, 7) + '-01', today))); return; }
    if (which === 'all') { await reply(rangeListCard('Historial completo', this.d.bets.listView('0000-00-00', today))); return; }
  }

  /** En práctica también se ve lo que NO se avisaría (de pago, incompleto, sin apuesta…), para calificar el filtro. */
  private async practiceSilent(id: string, u: TipUnit, why: string, reasons: string[] = []): Promise<void> {
    await this.showSource(id, u);
    await this.card(reviewCard({ icon: '🔕', title: 'No te avisaría', subtitle: why, reasons, channel: u.channelName ?? u.channelId }), undefined, id);
  }

  /**
   * `/practicar [n]`: repite los últimos n picks de hoy como si llegaran ahora (original arriba, la alerta colgando de él, las
   * cotizaciones y los botones de siempre, más 👍/👎). Se guardan como `pr-…`: no cuentan en las estadísticas ni en el registro.
   */
  async practice(n: number | string[], reply: (t: string) => Promise<void>): Promise<void> {
    const rows = Array.isArray(n) ? this.d.bets.practiceByIds(n) : this.d.bets.practiceCandidates(localDay(), n);
    if (!rows.length) { await reply(Array.isArray(n) ? `No encontré ${n.join(', ')}.` : 'No hay picks de hoy para practicar.'); return; }
    await reply(`🎯 <b>Práctica</b>: repito ${rows.length} pick(s) de hoy. Califica cada alerta con 👍 o 👎.`);
    for (const r of rows) {
      const m = r.id.match(/^tg(\d+)-(\d+)/);
      if (!m) continue;
      const msgId = Number(m[2]);
      let chatId = `-100${m[1]}`;
      let src = await this.d.practiceSource?.fetch(chatId, msgId).catch(() => undefined);
      if (!src) { chatId = `-${m[1]}`; src = await this.d.practiceSource?.fetch(chatId, msgId).catch(() => undefined); }
      const photos = src?.photos ?? [];
      await this.handleUnit({ channelId: chatId, channelName: r.source_channel ?? undefined, messageIds: [msgId], text: r.raw_text ?? undefined, transcript: r.raw_text ?? undefined, images: photos, imagePaths: [], receivedAt: new Date().toISOString(), classified: true, betId: `pr-${m[0]}`, practice: true, original: { text: src?.text ?? undefined, photos } });
    }
    await reply(`✅ Práctica terminada. <i>Calificadas en total: ${this.d.feedback ? (({ ok, bad }) => `${ok} 👍 · ${bad} 👎`)(this.d.feedback.stats()) : '—'}</i>`);
  }

  /** 👍 / 👎 de una alerta: se guarda con el mensaje del canal y lo que se leyó; el 👎 pide qué estuvo mal. */
  private async feedbackButton(data: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    const [, verdict, id] = data.split(':');
    if (!this.d.feedback || !id || (verdict !== 'ok' && verdict !== 'bad')) return;
    const row = this.d.bets.get(id)?.bet;
    this.d.feedback.add({ betId: id, channel: row?.source_channel ?? undefined, verdict, source: row?.raw_text ?? undefined, read: row?.summary ?? undefined });
    this.d.bets.log(id, 'feedback', { verdict });
    if (verdict === 'ok') { await answer('👍 Guardado: bien leído'); return; }
    this.awaitingNote = { betId: id, at: Date.now() };
    await answer('👎 Anotado');
    await reply('✍️ <b>¿Qué estuvo mal?</b>\nEscribe cómo era el pick, p. ej. «era Bucks +8.5, no ganador», «es otro partido», «no era pick», «la cuota era 1.85».');
  }

  /** La corrección escrita después de 👎 (10 min para escribirla). */
  private async feedbackNote(text: string, reply: (t: string) => Promise<void>): Promise<boolean> {
    const w = this.awaitingNote;
    if (!w || !this.d.feedback || Date.now() - w.at > 10 * 60_000 || text.trim().startsWith('/')) return false;
    this.awaitingNote = undefined;
    this.d.feedback.add({ betId: w.betId, verdict: 'bad', note: text.trim().slice(0, 400) });
    this.d.bets.log(w.betId, 'feedback_note', { note: text.trim().slice(0, 400) });
    const st = this.d.feedback.stats();
    await reply(`📝 Corrección guardada. La uso desde ya para leer picks parecidos.\n<i>Calificadas: ${st.ok} 👍 · ${st.bad} 👎</i>`);
    return true;
  }

  private loadBet(id: string): Bet | undefined {
    const g = this.d.bets.get(id);
    if (!g) return undefined;
    try {
      const data = JSON.parse(g.bet.data_json) as { bet?: unknown };
      const parsed = BetSchema.safeParse(data.bet);
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /** Último toque de cada botón: un doble toque (o los toques que Telegram entrega juntos tras un corte) no repite la acción. */
  private readonly recentTaps = new Map<string, number>();

  /** true si ese mismo botón ya se tocó hace menos de 20 s (los que alternan —patas del parlay, menús— nunca se frenan). */
  // ── /stats: estadísticas por canal y calificación a mano ─────────────────────────────────────────────────
  /** Canales de la última lista (los botones llevan su índice: un nombre no cabe en los 64 bytes del botón). */
  private statsChannels: string[] = [];
  /** Calificación en curso: los ids que faltan del canal y el mensaje que se va editando. */
  private grading?: { channel: string; ids: string[]; pos: number; done: number; msgId?: string };

  private async statsList(): Promise<void> {
    const rows = this.d.picks!.rows!();
    const all = allChannelStats(rows);
    this.statsChannels = all.map((s) => s.channel);
    const short = (c: string) => (c.replace(/[^\p{L}\p{N} .|-]/gu, '').trim() || c).slice(0, 22);
    const btn = all.map((s, i) => ({ text: `${short(s.channel)}${s.won + s.lost ? ` ${Math.round((s.hitRate ?? 0) * 100)}%` : ''}${s.unverified ? ` ❔${s.unverified}` : ''}`, data: `st:c:${i}` }));
    const rowsBtn: Button[][] = [];
    for (let i = 0; i < btn.length; i += 2) rowsBtn.push(btn.slice(i, i + 2));
    rowsBtn.push([{ text: '🔎 Verificar con SofaScore', data: 'vp:run' }]);
    await this.d.notifier.send(listText(all), rowsBtn);
  }

  private async statsButton(rest: string, answer: (t: string) => Promise<void>): Promise<void> {
    const picks = this.d.picks;
    if (!picks?.rows) { await answer('No disponible'); return; }
    const [what, arg, v] = rest.split(':');
    if (what === 'all') { await answer('Canales'); await this.statsList(); return; }
    if (what === 'c' || what === 'l' || what === 'g') {
      const channel = this.statsChannels[Number(arg)];
      if (!channel) { await answer('Vuelve a abrir /stats'); return; }
      const rows = picks.rows();
      if (what === 'l') { await answer('Últimos picks'); await this.d.notifier.send(lastPicksText(channel, rows)); return; }
      if (what === 'c') {
        const s = channelStats(channel, rows);
        await answer(channel.slice(0, 60));
        await this.d.notifier.send(detailText(s), [
          ...(s.unverified ? [[{ text: `✍️ Calificar las ${s.unverified} sin corroborar`, data: `st:g:${arg}` }]] : []),
          [{ text: '📋 Últimos 10', data: `st:l:${arg}` }, { text: '⬅️ Canales', data: 'st:all' }],
        ]);
        return;
      }
      const ids = toGrade(channel, rows).map((r) => r.id);
      if (!ids.length) { await answer('No hay picks sin corroborar en este canal'); return; }
      await answer('Califica uno por uno');
      this.grading = { channel, ids, pos: 0, done: 0 };
      await this.showGrade();
      return;
    }
    if (what === 'r') {
      // st:r:<id>:w|l|v|s|x — el id en el botón: cada toque es distinto (el filtro de dobles toques no lo frena)
      const g = this.grading;
      if (!g || g.ids[g.pos] !== arg) { await answer('Esa calificación ya no está abierta: /stats'); return; }
      if (v === 'x') { await answer('Listo'); await this.finishGrade(); return; }
      if (v === 'w' || v === 'l' || v === 'v') {
        const verdict = v === 'w' ? 'won' : v === 'l' ? 'lost' : 'void';
        picks.setResult?.(arg!, verdict);
        g.done++;
        await answer(verdict === 'won' ? '✅ Ganada' : verdict === 'lost' ? '❌ Perdida' : '↩️ Nula');
      } else await answer('Saltado');
      g.pos++;
      if (g.pos >= g.ids.length) { await this.finishGrade(); return; }
      await this.showGrade();
    }
  }

  private async showGrade(): Promise<void> {
    const g = this.grading!;
    const id = g.ids[g.pos]!;
    const p = this.d.picks!.rows!().find((r) => r.id === id);
    if (!p) { g.pos++; if (g.pos < g.ids.length) await this.showGrade(); else await this.finishGrade(); return; }
    const html = gradeText(p, g.pos + 1, g.ids.length);
    const buttons: Button[][] = [
      [{ text: '✅ Ganó', data: `st:r:${id}:w` }, { text: '❌ Perdió', data: `st:r:${id}:l` }, { text: '↩️ Nula', data: `st:r:${id}:v` }],
      [{ text: '⏭ No sé / saltar', data: `st:r:${id}:s` }, { text: '🛑 Terminar', data: `st:r:${id}:x` }],
    ];
    if (g.msgId) { const ok = await this.d.notifier.edit(g.msgId, html, buttons).then(() => true).catch(() => false); if (ok) return; }
    g.msgId = await this.d.notifier.send(html, buttons).catch(() => undefined);
  }

  private async finishGrade(): Promise<void> {
    const g = this.grading;
    this.grading = undefined;
    if (!g) return;
    const s = channelStats(g.channel, this.d.picks!.rows!());
    const html = `✍️ Calificaste <b>${g.done}</b> de ${g.channel.replace(/[<>&]/g, '')}.\n\n${detailText(s)}`;
    const idx = this.statsChannels.indexOf(g.channel);
    const buttons: Button[][] = [[{ text: '⬅️ Canales', data: 'st:all' }, ...(idx >= 0 ? [{ text: '📋 Últimos 10', data: `st:l:${idx}` }] : [])]];
    if (g.msgId) await this.d.notifier.edit(g.msgId, html, buttons).catch(() => this.d.notifier.send(html, buttons));
    else await this.d.notifier.send(html, buttons);
  }

  private repeatedTap(data: string, now = Date.now()): boolean {
    if (/^(dlt|dlall|ab|dl):/.test(data)) return false;
    const last = this.recentTaps.get(data);
    this.recentTaps.set(data, now);
    if (this.recentTaps.size > 200) this.recentTaps.delete(this.recentTaps.keys().next().value!);
    return last !== undefined && now - last < 20_000;
  }

  async button(data: string, answer: (t: string) => Promise<void>, reply: (t: string) => Promise<void>): Promise<void> {
    if (this.repeatedTap(data)) { await answer('Ya lo estoy haciendo…'); return; }
    if (data.startsWith('ab:')) { await this.betsMenu(data.slice(3), answer, reply); return; }
    if (data.startsWith('st:')) { await this.statsButton(data.slice(3), answer); return; }
    if (data.startsWith('ev:')) { await this.feedbackButton(data, answer, reply); return; }
    if (this.d.decision && (await this.d.decision.button(data, answer, reply))) return;
    const [action, id] = data.split(':');
    if (action?.startsWith('tk')) {
      if (this.d.ticketFlow) await this.d.ticketFlow.button(data, answer, reply);
      return;
    }
    if (!id) return;
    if (action === 'vp' && this.d.picks) {
      await answer('Buscando resultados en SofaScore… (1–3 min)');
      await reply(escapeHtml(await this.d.picks.verify().catch((e: unknown) => `No pude verificar: ${e instanceof Error ? e.message : e}`)));
      return;
    }
    if (action === 'mute' || action === 'keep') {
      if (action === 'keep') { await answer('Sigo oyéndolo'); return; }
      try { await answer(runPlan('silenciar', [data.slice(5)], {}, this.d.plan!)[0] ?? 'Silenciado'); } catch (e) { await answer(e instanceof Error ? e.message.slice(0, 180) : 'No pude silenciarlo'); }
      return;
    }
    if (action === 'prep' || action === 'retry') {
      const bet = this.loadBet(id);
      if (!bet) { await answer('No encontré esa apuesta'); return; }
      await answer('Preparando…');
      this.d.bets.log(id, 'human_approved', {});
      this.humanPrep.add(id);
      try {
        await this.prepare({ ...bet, receivedAt: bet.receivedAt });
      } catch (e) {
        this.d.log.warn(`[orchestrator] prepare from button ${id} failed: ${e instanceof Error ? e.stack : e}`);
        await this.notify([`✗ No se pudo preparar (${id})`, e instanceof Error ? e.message : String(e)], undefined, { betId: id });
      }
    } else if (action === 'drop') {
      this.d.bets.setStatus(id, 'DISMISSED', 'dismissed by user');
      await answer('Descartada');
    } else if (action === 'rel') {
      const ok = this.d.engine.releaseSlip('RELEASED', { requestId: id });
      await answer(ok ? 'Cupón liberado' : 'Ese cupón ya no estaba retenido');
    }
    void reply;
  }

  async command(cmd: string, args: string[], reply: (t: string) => Promise<void>): Promise<void> {
    const pre = (lines: string[]) => reply(`<pre>${escapeHtml(lines.join('\n'))}</pre>`);
    switch (cmd) {
      case 'start':
      case 'ayuda':
      case 'help':
        await reply(['<b>QuantumBet</b>', 'apuestas — menú de apuestas (día · mes · historial)', '/verificar — resultados de apuestas terminadas', '/hoy — registro del día', '/estado — sistema y banca', '/fallidas — no disponibles y errores', '/siguiente — liberar el cupón', '/preparar &lt;id&gt; · /descartar &lt;id&gt;', '/pausar · /reanudar', '/plan — casas, carpeta y canales silenciados del día', '/casas playdoit,novibet [siempre] · /carpeta Nombre [siempre]', '/silenciar canal [hoy] · /activar canal', '/stats — estadísticas por canal (picks gratis): ganadas, perdidas, sin corroborar, y calificar tú las que falten',
          '/canales — récord de cada canal y montos', '/picks — picks con resultado y botón para verificar · /resultado &lt;id&gt; ganada|perdida|nula', '/aprendizaje — cuántas alertas calificaste y las correcciones que ya usa', '/practicar [n | id] — repite los últimos n picks de hoy (o ese pick) para calificarlos', '/reenviar [3h] — vuelve a leer y mandar TODOS los picks de hoy (o de las últimas horas), con botones para meterlos y calificarlos', '/remoto on|off — confirmar apuestas por Telegram cuando no estés frente al navegador'].join('\n'));
        return;
      case 'plan':
      case 'casas':
      case 'carpeta':
      case 'silenciar':
      case 'activar': {
        if (!this.d.plan) { await reply('El plan del día no está disponible en este proceso'); return; }
        // /casas y /carpeta son solo para hoy; «siempre» al final los deja para todos los días. /silenciar es para siempre; «hoy» al final, solo hoy
        const words = [...args];
        const last = words[words.length - 1]?.toLowerCase();
        const flags = last === 'siempre' ? (words.pop(), { siempre: true }) : last === 'hoy' || last === 'mañana' || last === 'manana' ? (words.pop(), { dia: last }) : {};
        try {
          await pre(runPlan(cmd === 'plan' ? words.shift() : cmd, words, flags, this.d.plan));
        } catch (e) {
          await reply(`⚠️ ${escapeHtml(e instanceof Error ? e.message : String(e))}`);
        }
        return;
      }
      case 'stats':
      case 'estadisticas': {
        if (!this.d.picks?.rows) { await reply('Las estadísticas no están disponibles en este proceso'); return; }
        await this.statsList();
        return;
      }
      case 'picks': {
        if (!this.d.picks) { await reply('La lista de picks no está disponible en este proceso'); return; }
        await this.d.notifier.send(`<pre>${escapeHtml(this.d.picks.lines(15).join('\n'))}</pre>`, [[{ text: '🔎 Verificar resultados', data: 'vp:run' }]]);
        return;
      }
      case 'resultado': {
        if (!this.d.picks) { await reply('No disponible en este proceso'); return; }
        await reply(escapeHtml(this.d.picks.mark(args[0] ?? '', args[1] ?? '')));
        return;
      }
      case 'practicar': {
        // «/practicar 5» = los últimos 5 de hoy · «/practicar tg1750042218-16818» = ese pick (de cualquier día)
        const ids = args.filter((a) => /^tg\d+-\d+(-\d+)?$/.test(a));
        const n = ids.length ? ids : Math.max(1, Math.min(Number(args[0]) || 5, 15));
        void this.practice(n, reply).catch((e: unknown) => this.d.log.warn(`[practice] ${e instanceof Error ? e.stack : e}`));
        return;
      }
      case 'reenviar': {
        // «/reenviar» = todo lo de hoy · «/reenviar 3h» = lo de las últimas 3 horas
        if (!this.d.replay) { await reply('El reenvío necesita Telegram en este proceso (`qb run`).'); return; }
        // «/reenviar tg3966105834-35 tg1446070417-51592» = solo esos mensajes (de hoy)
        const ids = args.filter((a) => /^(pr-)?tg\d+-\d+/.test(a));
        const h = args.find((a) => /^\d+h$/i.test(a))?.match(/^(\d+)h$/i);
        const since = h ? new Date(Date.now() - Number(h[1]) * 3_600_000) : new Date(`${localDay()}T00:00:00`);
        await reply(`🔁 Releo de Telegram los mensajes desde ${since.toLocaleString('es-MX', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}…`);
        void this.d.replay(since.toISOString(), reply, ids.length ? ids : undefined).catch((e: unknown) => this.d.log.warn(`[replay] ${e instanceof Error ? e.stack : e}`));
        return;
      }
      case 'aprendizaje': {
        if (!this.d.feedback) { await reply('Las calificaciones no están activas.'); return; }
        const st = this.d.feedback.stats();
        const l = this.d.feedback.lessons(5);
        await reply([`🧠 <b>Lectura de picks</b>`, `Calificadas: ${st.ok} 👍 · ${st.bad} 👎${st.ok + st.bad ? ` (${Math.round((st.ok / (st.ok + st.bad)) * 100)}% bien)` : ''}`, ...(l ? ['', '<b>Últimas correcciones que ya usa:</b>', escapeHtml(l)] : ['', 'Aún no hay correcciones: usa 👎 en una alerta mal leída y escribe cómo era.'])].join('\n'));
        return;
      }
      case 'canales': {
        if (!this.d.channelStakes) { await reply('Las estadísticas por canal no están disponibles en este proceso'); return; }
        await pre(this.d.channelStakes.lines());
        return;
      }
      case 'remoto': {
        if (!this.d.ticketFlow || !this.d.tickets) { await reply('Modo remoto no configurado todavía'); return; }
        const want = args[0]?.toLowerCase();
        if (want !== 'on' && want !== 'off') { await reply(`Uso: /remoto on|off (actual: ${this.remoteModeOn() ? 'on' : 'off'})`); return; }
        this.d.tickets.setFlag(REMOTE_FLAG, want === 'on' ? '1' : '0');
        await reply(want === 'on' ? '📱 Modo remoto activado — cada pick te llegará como ticket para confirmar por Telegram' : '🖥️ Modo remoto desactivado — vuelve al flujo normal (preparar y hacer clic tú)');
        return;
      }
      case 'hoy':
        await pre(dayLog(this.d.bets.day(), { last: 20, ids: args[0] === 'ids' }));
        return;
      case 'apuestas':
      case 'menu': {
        const m = menuCard();
        await this.d.notifier.send(m.html, m.buttons);
        return;
      }
      case 'verificar': {
        if (!this.d.verifier) { await reply('La verificación de resultados no está configurada (necesita GEMINI_API_KEY, ANTHROPIC_API_KEY, o QWEN_SEARCH=1 con Qwen).'); return; }
        await reply('Buscando resultados de las apuestas terminadas…');
        const r = await this.d.verifier.run({ limit: 30 }).catch((e) => { this.d.log.warn(`[verify] ${e}`); return { checked: 0, settled: 0 }; });
        await reply(r.checked ? `Verificadas ${r.settled} de ${r.checked} apuestas terminadas (las demás quedan para el próximo intento).` : 'No hay apuestas terminadas pendientes de verificar.');
        return;
      }
      case 'estado': {
        const s = this.d.staking.status();
        const lines = [...(this.d.status ? await this.d.status() : []), `Banca ${s.bookmaker}: ${s.balance.toFixed(2)} (${s.paused ? `PAUSADO: ${s.pausedReason}` : 'activo'})`, `PnL día ${s.dayPnlPct.toFixed(1)}% · semana ${s.weekPnlPct.toFixed(1)}%`, `Remoto: ${this.remoteModeOn() ? 'ON' : 'off'}`];
        await pre(lines);
        return;
      }
      case 'fallidas': {
        const f = this.d.bets.failed();
        await pre(f.length ? f.slice(-10).map((x) => `${x.bet.id}  ${x.bet.summary}  [${x.bet.status}] ${x.bet.error_message ?? ''}`.slice(0, 200)) : ['(ninguna hoy)']);
        return;
      }
      case 'siguiente':
        await reply(this.d.engine.releaseSlip('RELEASED') ? 'Cupón liberado.' : 'No hay cupón retenido.');
        return;
      case 'pausar':
        this.d.staking.pause(undefined, 'paused via Telegram (/pausar)');
        await reply('⛔ Pausado: no se preparará nada hasta /reanudar');
        return;
      case 'reanudar':
        this.d.staking.resume();
        await reply('✅ Reanudado');
        return;
      case 'preparar':
      case 'descartar':
        if (!args[0]) { await reply(`Uso: /${cmd} &lt;id&gt;`); return; }
        await this.button(`${cmd === 'preparar' ? 'prep' : 'drop'}:${args[0]}`, reply, reply);
        return;
      default:
        await reply('Comando desconocido. /ayuda');
    }
  }

  // ── IA saturada: cola de reintento y aviso único ─────────────────────────────────────────────────────────────────────────

  /** Picks que la IA no pudo leer por estar saturada (con sus fotos, en memoria): se reintentan solos. */
  private readonly llmRetries = new Map<string, { unit: TipUnit; attempts: number; at: number }>();
  private llmRetryTimer?: ReturnType<typeof setTimeout>;
  private llmNoticeTimer?: ReturnType<typeof setTimeout>;
  /** Un episodio de IA saturada: desde el primer pick en la cola hasta que se vacía (un aviso para todos, no uno por pick). */
  private llmEpisode?: { noticed: boolean; read: number; stale: number; failed: number };
  private retrying = false;
  /** Picks en proceso ahora mismo (id → desde cuándo): la recuperación de atorados no los toca. */
  private readonly inFlight = new Map<string, number>();
  private recovering = false;
  private lastRecover = 0;

  private episode() {
    return (this.llmEpisode ??= { noticed: false, read: 0, stale: 0, failed: 0 });
  }

  /** Cuántos picks esperan a que la IA responda (para el estado). */
  get llmPending(): number {
    return this.llmRetries.size;
  }

  /**
   * El pick va a la cola (sigue en RECEIVED: «IA saturada: reintento a las HH:MM», nunca FAILED definitivo mientras haya rondas).
   * false = ya se agotaron las rondas (el que llama lo deja como fallido). Si para la hora del reintento ya tendría más de 90 min,
   * no se reintenta: queda como STALE (los atrasados no se preparan solos).
   */
  private queueLlmRetry(id: string, u: TipUnit, msg: string, retryAfterMs?: number): boolean {
    const channel = u.channelName ?? u.channelId;
    const delays = this.d.llmRetry?.delaysMs ?? LLM_RETRY_DELAYS_MS;
    const attempts = (this.llmRetries.get(id)?.attempts ?? 0) + 1;
    const ep = this.episode();
    if (attempts > delays.length) {
      this.llmRetries.delete(id);
      ep.failed++;
      this.d.log.warn(`[orchestrator] ${id}: la IA siguió saturada tras ${delays.length} rondas de reintento; queda como fallido`);
      void this.closeLlmEpisode();
      return false;
    }
    const at = Date.now() + Math.max(retryAfterMs ?? 0, delays[attempts - 1]!);
    if (!u.practice && at - Date.parse(u.receivedAt) > STALE_NOTIFY_MAX_MIN * 60_000) {
      this.llmRetries.delete(id);
      this.markUnreadStale(id, { rawText: u.text, channel, receivedAt: u.receivedAt }, `la IA estuvo saturada (${msg})`);
      ep.stale++;
      void this.closeLlmEpisode();
      return true;
    }
    this.llmRetries.set(id, { unit: u, attempts, at });
    this.d.bets.upsertRaw(id, { status: 'RECEIVED', summary: `IA saturada: reintento a las ${hhmm(at)}`, rawText: u.text, channel, error: { code: 'LLM_RETRY', message: msg.slice(0, 500) }, receivedAt: u.receivedAt });
    this.d.log.warn(`[orchestrator] ${id}: IA saturada (${msg.slice(0, 160)}); reintento ${attempts}/${delays.length} a las ${hhmm(at)}`);
    this.scheduleLlmRetry();
    if (!ep.noticed && !this.llmNoticeTimer) {
      // se juntan los de la ráfaga antes de avisar: un solo mensaje con el total
      this.llmNoticeTimer = setTimeout(() => void this.flushLlmNotice().catch(() => undefined), this.d.llmRetry?.noticeDelayMs ?? 60_000);
      this.llmNoticeTimer.unref?.();
    }
    return true;
  }

  /** Se leyó (en vivo o en un reintento): sale de la cola. */
  private llmRead(id: string): void {
    if (!this.llmRetries.has(id)) return;
    this.llmRetries.delete(id);
    this.episode().read++;
    this.scheduleLlmRetry();
    void this.closeLlmEpisode();
  }

  private scheduleLlmRetry(): void {
    if (this.llmRetryTimer) clearTimeout(this.llmRetryTimer);
    this.llmRetryTimer = undefined;
    const next = Math.min(...[...this.llmRetries.values()].map((r) => r.at));
    if (!Number.isFinite(next)) return;
    this.llmRetryTimer = setTimeout(() => void this.retryLlmDue().catch((e: unknown) => this.d.log.warn(`[orchestrator] reintento de la IA: ${e instanceof Error ? e.stack : e}`)), Math.max(1000, next - Date.now()));
    this.llmRetryTimer.unref?.();
  }

  /** Reintenta los picks de la cola a los que ya les toca (uno por uno: el ritmo de la IA lo pone el cliente). */
  async retryLlmDue(now = Date.now()): Promise<number> {
    if (this.retrying) return 0;
    this.retrying = true;
    let n = 0;
    try {
      for (const [id, r] of [...this.llmRetries]) {
        if (r.at > now || this.llmRetries.get(id) !== r) continue;
        const age = now - Date.parse(r.unit.receivedAt);
        if (!r.unit.practice && age > STALE_NOTIFY_MAX_MIN * 60_000) {
          this.llmRetries.delete(id);
          this.markUnreadStale(id, { rawText: r.unit.text, channel: r.unit.channelName ?? r.unit.channelId, receivedAt: r.unit.receivedAt }, 'la IA estuvo saturada');
          this.episode().stale++;
          continue;
        }
        r.at = Number.POSITIVE_INFINITY; // en curso
        n++;
        await this.handleUnit({ ...r.unit, betId: id, stale: r.unit.stale || (!r.unit.practice && age > FRESH_MIN * 60_000) });
        // ni se leyó ni volvió a la cola (otro error): fuera de la cola, ya quedó registrado
        if (this.llmRetries.get(id) === r) { this.llmRetries.delete(id); this.episode().failed++; }
      }
    } finally {
      this.retrying = false;
      this.scheduleLlmRetry();
    }
    await this.closeLlmEpisode();
    return n;
  }

  /** El aviso único del episodio: «N picks sin leer por la IA saturada, reintento a las HH:MM». */
  async flushLlmNotice(): Promise<void> {
    if (this.llmNoticeTimer) clearTimeout(this.llmNoticeTimer);
    this.llmNoticeTimer = undefined;
    const ep = this.llmEpisode;
    const waiting = [...this.llmRetries.values()];
    if (!ep || ep.noticed || !waiting.length) return;
    ep.noticed = true;
    const next = Math.min(...waiting.map((w) => w.at).filter(Number.isFinite));
    const n = waiting.length;
    const when = Number.isFinite(next) ? `reintento a las ${hhmm(next)}` : 'reintentando';
    try {
      await this.d.notifier.send(`⏳ <b>${n} pick${n === 1 ? '' : 's'} sin leer por la IA saturada</b>, ${when}. No se pierden: te llegan en cuanto se lean (los que pasen de ${STALE_NOTIFY_MAX_MIN} min quedan como atrasados, sin preparar).`);
    } catch (e) {
      this.d.log.warn(`notification failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Se vació la cola: fin del episodio. Solo se avisa si hubo aviso y quedaron picks sin leer (los leídos ya llegaron como alerta). */
  private async closeLlmEpisode(): Promise<void> {
    const ep = this.llmEpisode;
    if (!ep || this.llmRetries.size) return;
    this.llmEpisode = undefined;
    if (this.llmNoticeTimer) clearTimeout(this.llmNoticeTimer);
    this.llmNoticeTimer = undefined;
    if (!ep.noticed || (!ep.stale && !ep.failed)) return;
    const lost = [ep.stale ? `${ep.stale} ya atrasado${ep.stale === 1 ? '' : 's'} (sin preparar)` : '', ep.failed ? `${ep.failed} sin poder leer` : ''].filter(Boolean).join(' y ');
    await this.d.notifier.send(`✅ La IA volvió a responder: ${ep.read} leído${ep.read === 1 ? '' : 's'}; ${lost} — quedan en /fallidas.`).catch((e: unknown) => this.d.log.warn(`notification failed: ${e instanceof Error ? e.message : e}`));
  }

  /** Sin leer y ya atrasado: no se reintenta ni se prepara (queda en /fallidas como STALE). */
  private markUnreadStale(id: string, r: { rawText?: string | null; channel?: string | null; receivedAt: string }, why: string): void {
    this.d.bets.upsertRaw(id, { status: 'FAILED', summary: 'Sin leer y ya atrasado (no se prepara)', rawText: r.rawText ?? undefined, channel: r.channel ?? undefined, error: { code: 'STALE', message: `más de ${STALE_NOTIFY_MAX_MIN} min sin leerlo: ${why}`.slice(0, 500) }, receivedAt: r.receivedAt });
    this.d.log.info(`[orchestrator] ${id}: sin leer y ya atrasado (${why.slice(0, 120)}): queda como STALE`);
  }

  /** «🕒 Pick atrasado» con sus botones, mientras tenga menos de 90 min (después solo queda en el registro). */
  private async announceStale(id: string, bet: Bet, channel: string | undefined, receivedAt: string, now = Date.now()): Promise<void> {
    const ageMin = Math.round((now - Date.parse(receivedAt)) / 60_000);
    if (ageMin > STALE_NOTIFY_MAX_MIN) return;
    await this.card(reviewCard({ icon: '🕒', title: 'Pick atrasado', subtitle: `Llegó hace ${ageMin < 60 ? `${ageMin} min` : `${Math.floor(ageMin / 60)} h ${ageMin % 60} min`} · revisa que no haya empezado y que la cuota siga`, bet, channel }), this.prepButtons(id), id);
  }

  // ── Picks atorados: al arrancar y cada 5 min ───────────────────────────────────────────────────────────────────────────────

  /** Al llegar mensajes, una pasada de recuperación como mucho cada 5 min (funciona aunque nadie llame a `startRecovery`). */
  private maybeRecover(): void {
    if (this.recovering || Date.now() - this.lastRecover < RECOVER_EVERY_MS) return;
    this.lastRecover = Date.now();
    void this.recoverStuck().catch((e: unknown) => this.d.log.warn(`[recover] ${e instanceof Error ? e.stack : e}`));
  }

  /** Recuperación al arrancar (a los `firstMs`) y cada `everyMs`. Devuelve cómo detenerla. */
  startRecovery(everyMs = RECOVER_EVERY_MS, firstMs = 30_000): () => void {
    const tick = () => {
      this.lastRecover = Date.now();
      void this.recoverStuck().catch((e: unknown) => this.d.log.warn(`[recover] ${e instanceof Error ? e.stack : e}`));
    };
    const first = setTimeout(tick, firstMs);
    const every = setInterval(tick, everyMs);
    first.unref?.();
    every.unref?.();
    return () => { clearTimeout(first); clearInterval(every); };
  }

  /**
   * Picks atorados: más de 10 min en RECEIVED sin moverse («Interpretando…» que nunca terminó —la Mac se suspendió a media
   * llamada, o el servicio se reinició con picks en la cola de la IA— o a medio preparar). Cada uno se reprocesa UNA sola vez (queda
   * `recovered` en su historial) y como mucho `limit` por pasada. Los de más de 90 min no se reintentan: quedan como STALE. Los
   * demás se vuelven a leer (texto + OCR guardados y las fotos otra vez de Telegram, como /practicar) y, si ya pasaron 15 min,
   * llegan como «🕒 Pick atrasado» (nunca se preparan solos). Los que ya estaban leídos y se quedaron a medio preparar no gastan IA:
   * pasan directo a revisión con su tarjeta.
   */
  async recoverStuck(o: { now?: number; limit?: number } = {}): Promise<{ reprocessed: number; stale: number }> {
    const out = { reprocessed: 0, stale: 0 };
    if (this.recovering) return out;
    this.recovering = true;
    const now = o.now ?? Date.now();
    const limit = o.limit ?? RECOVER_LIMIT;
    try {
      const rows = this.d.bets.recent(400).filter((r) => r.status === 'RECEIVED' && !r.id.startsWith('pr-') && !this.llmRetries.has(r.id) && now - Date.parse(r.updated_at) >= STUCK_MIN * 60_000);
      for (const r of rows.reverse()) {
        const bet = this.loadBet(r.id);
        const since = this.inFlight.get(r.id);
        // en proceso (p. ej. en la fila de la IA durante una ráfaga): se respeta; solo una preparación colgada de más de 20 min cuenta
        if (since !== undefined && (!bet || now - since < STUCK_INFLIGHT_MIN * 60_000)) continue;
        const ageMin = Math.round((now - Date.parse(r.created_at)) / 60_000);
        const channel = r.source_channel ?? bet?.source?.channel ?? undefined;
        if (ageMin > STALE_NOTIFY_MAX_MIN) {
          if (bet) this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'STALE', error_message: 'se quedó a medio preparar y ya es atrasado: no se prepara automáticamente' });
          else this.markUnreadStale(r.id, { rawText: r.raw_text, channel, receivedAt: r.created_at }, 'se quedó atorado («Interpretando…»)');
          this.d.bets.log(r.id, 'recovered', { as: 'stale', ageMin });
          out.stale++;
          continue;
        }
        if (this.d.bets.get(r.id)?.actions.some((a) => a.stage === 'recovered')) {
          // ya se reprocesó una vez y se volvió a atorar: no se insiste
          if (bet) this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'STUCK', error_message: 'se atoró otra vez tras recuperarlo: no se prepara automáticamente' });
          else this.d.bets.upsertRaw(r.id, { status: 'FAILED', summary: 'Se atoró otra vez al leerlo (no se reintenta)', rawText: r.raw_text ?? undefined, channel, error: { code: 'STUCK', message: 'atorado en RECEIVED tras reprocesarlo una vez' }, receivedAt: r.created_at });
          continue;
        }
        if (out.reprocessed >= limit) continue;
        out.reprocessed++;
        this.d.bets.log(r.id, 'recovered', { ageMin, stuckMin: Math.round((now - Date.parse(r.updated_at)) / 60_000), read: !!bet });
        if (bet) {
          this.d.bets.upsert(bet, 'NEEDS_REVIEW', { error_code: 'STALE', error_message: 'se quedó a medio preparar (recuperado): no se prepara automáticamente' });
          await this.announceStale(r.id, bet, channel, r.created_at, now);
          continue;
        }
        const unit = await this.unitFromRow(r, now);
        if (!unit) {
          this.d.bets.upsertRaw(r.id, { status: 'FAILED', summary: 'Atorado y sin texto para volver a leerlo', channel, error: { code: 'STUCK', message: 'atorado en RECEIVED sin texto ni fotos recuperables' }, receivedAt: r.created_at });
          continue;
        }
        await this.handleUnit(unit);
      }
    } finally {
      this.recovering = false;
    }
    if (out.reprocessed || out.stale) this.d.log.info(`[recover] picks atorados: ${out.reprocessed} reprocesados, ${out.stale} atrasados (STALE)`);
    return out;
  }

  /** El pick tal como se guardó (transcripción con el OCR) y sus fotos otra vez de Telegram, si se puede (como /practicar). */
  private async unitFromRow(r: BetRow, now: number): Promise<TipUnit | undefined> {
    const m = r.id.match(/^tg(\d+)-(\d+)$/);
    if (!m) return undefined;
    const msgId = Number(m[2]);
    let chatId = `-100${m[1]}`;
    let src = await this.d.practiceSource?.fetch(chatId, msgId).catch(() => undefined);
    if (!src && this.d.practiceSource) {
      src = await this.d.practiceSource.fetch(`-${m[1]}`, msgId).catch(() => undefined);
      if (src) chatId = `-${m[1]}`;
    }
    const text = r.raw_text ?? src?.text;
    const photos = src?.photos ?? [];
    if (!text && !photos.length) return undefined;
    return { channelId: chatId, channelName: r.source_channel ?? undefined, messageIds: [msgId], text, transcript: text, images: photos, imagePaths: [], receivedAt: r.created_at, classified: true, betId: r.id, stale: now - Date.parse(r.created_at) > FRESH_MIN * 60_000, ...(src ? { original: { text: src.text, photos } } : {}) };
  }

  private timing(id: string, k: string, ms: number): void {
    const t = this.timings.get(id) ?? {};
    t[k] = Math.round(ms);
    this.timings.set(id, t);
    if (this.timings.size > 500) this.timings.delete(this.timings.keys().next().value!);
    this.d.bets.log(id, `timing:${k}`, { ms: Math.round(ms) });
  }
}

/** Short follow-up without its own matchup ("vs", "@", " - ") → completes the previous tip. */
export function isSupplement(text: string): boolean {
  const t = text.trim();
  return t.length <= 120 && !/\bvs\.?\b|\bv\.\s|\s@\s|\w\s[-–]\s\w|\n.*\n/i.test(t);
}
