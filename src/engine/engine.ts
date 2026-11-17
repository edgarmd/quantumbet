import { EventEmitter } from 'node:events';
import { AltenarClient } from '../altenar/client.js';
import { OddStatus, SPORT_IDS } from '../altenar/enums.js';
import { decimalToAmericanDisplay, toDecimal } from '../altenar/odds.js';
import type { AEventDetails, AListResponse } from '../altenar/types.js';
import { validateSlip, type ExpectedLeg } from '../betslip/betslip-validator.js';
import type { BetslipDriver, InPagePrepareResult, PlaceOutcome, SlipState } from '../betslip/driver.js';
import { buildSnapshot, type Snapshot, type WsdkSelection } from '../betslip/selection-builder.js';
import { BrowserSession } from '../browser/session.js';
import { PlaywrightBetslipDriver } from '../browser/playwright-driver.js';
import { EventIndex, homeAwayIds, type IndexedEvent } from '../catalog/event-index.js';
import { IndexRefresher } from '../catalog/index-refresher.js';
import { loadConfig, type EngineConfig } from '../config/config.js';
import { marketSpec, type MarketSpec } from '../markets/catalog/index.js';
import { legTeams, parseAnyBet, type Bet, type Leg } from '../model/bet.js';
import { teamSimilarity } from '../catalog/normalize.js';
import { PLAYER_KINDS, TEAM_SCOPED_KINDS, type Side } from '../model/market.js';
import type {
  AvailabilityReport, BetResult, BetslipMethod, BetslipView, BetStatus, ErrorView, LegOutcome, LegStatus, PrepareResult, ResolvedBet, ResolvedEvent, Warning,
} from '../model/result.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { MetricsSink } from '../observability/metrics.js';
import { Trace } from '../observability/trace.js';
import { buildAvailability, type LastKnownLookup } from '../resolver/availability.js';
import { EventResolver, type Orientation } from '../resolver/event-resolver.js';
import { MarketResolver, parseLine, type SelectionMatch } from '../resolver/market-resolver.js';
import { EngineError, toEngineError, type ErrorCode } from './errors.js';
import { combinedView, parlayConflicts } from './parlay.js';
import { evaluatePrice, type PricePolicy } from './price-policy.js';

/** Supervisor de la ventana de Playdoit: cada cuánto mira, cuánto tolera sin montar y espera entre reintentos. */
const BROWSER_SUPERVISE_MS = 60_000;
const BROWSER_NOT_READY_RELOAD_MS = 10 * 60_000;
const BROWSER_BACKOFF_MIN_MS = 5 * 60_000;
const BROWSER_BACKOFF_MAX_MS = 60 * 60_000;

/** Receives every payload the engine sees (odds memory). Must be cheap: it runs on the hot path. */
export interface PayloadObserver {
  list?(payload: AListResponse, source: string): void;
  details?(d: AEventDetails): void;
}

export interface EngineDeps {
  client?: AltenarClient;
  index?: EventIndex;
  refresher?: Pick<IndexRefresher, 'warmUp' | 'start' | 'stop' | 'ingestChamp'> & Partial<Pick<IndexRefresher, 'hasMenu'>>;
  /** Inject a driver (tests). When absent, a real headed browser session is created on start(). */
  driver?: BetslipDriver;
  logger?: Logger;
  metrics?: MetricsSink;
  /** Clock override (tests with recorded fixtures). */
  now?: () => number;
  observer?: PayloadObserver;
  lastKnown?: LastKnownLookup;
}

export interface PrepareOptions {
  /** Keep the betslip for this bet after READY until the human places/dismisses it (or slipHoldMs). */
  hold?: boolean;
  /**
   * Practice / dry-run: resolve every leg, take the fresh snapshot and check prices, then STOP —
   * the betslip is never touched (no browser needed, no queue). READY = "ready for the betslip".
   */
  dryRun?: boolean;
}

export type SlipReleaseReason = 'PLACED' | 'DISMISSED' | 'CHANGED' | 'EXPIRED' | 'RELEASED';
export type SlipEvent =
  | { type: 'held'; requestId: string; oddIds: number[]; until: string }
  | { type: 'released'; requestId: string; reason: SlipReleaseReason }
  | { type: 'odds_changed'; requestId: string; changes: Array<{ oddId: number; name: string; from: number; to: number; leg?: number }> };

interface EventInfo {
  id: number;
  name: string;
  league: string;
  category: string;
  sportId: number;
  startMs: number;
  isLive: boolean;
  home: string;
  away: string;
  confidence: number;
}

/** Everything known about one leg while the bet is processed. */
interface LegWork {
  index: number;
  leg: Leg;
  stages: { event: string; market: string };
  warnings: Warning[];
  error?: EngineError;
  availability?: AvailabilityReport;
  /** oddId hint: event/market come from the snapshot. */
  hint?: number;
  ev?: EventInfo;
  indexed?: IndexedEvent;
  eventSource?: ResolvedBet['source']['event'];
  match?: SelectionMatch;
  snap?: Snapshot;
  tipPrice?: number;
  resolved?: ResolvedBet;
}

const BROWSER_STAGES = /^(preflight|betslip)/;
const UNAVAILABLE_CODES = new Set<ErrorCode>(['MARKET_NOT_FOUND', 'LINE_NOT_FOUND', 'SELECTION_NOT_FOUND', 'SELECTION_SUSPENDED', 'MARKET_SUSPENDED', 'EVENT_SUSPENDED', 'EVENT_NOT_OPEN', 'PARLAY_INCOMPATIBLE']);

/** Raised to stop a run because one or more legs failed; the per-leg errors live in the works. */
class LegsFailed extends Error {
  constructor(readonly first: EngineError) {
    super(first.message);
  }
}

/**
 * Playdoit Automation Engine: Bet (one or more legs) → resolved selections → prepared (never
 * confirmed) betslip.
 *
 * Resolution (event → market family → exact selection) starts as soon as a bet arrives and runs
 * concurrently for every leg, outside the betslip queue. The betslip is a single shared resource, so
 * the slip phase (fresh snapshot → add → stake → validate) runs one bet at a time (FIFO).
 */
export class PlaydoitEngine {
  readonly cfg: EngineConfig;
  readonly log: Logger;
  readonly client: AltenarClient;
  readonly index: EventIndex;
  readonly refresher: Pick<IndexRefresher, 'warmUp' | 'start' | 'stop' | 'ingestChamp'> & Partial<Pick<IndexRefresher, 'hasMenu'>>;
  readonly eventResolver: EventResolver;
  readonly marketResolver: MarketResolver;
  readonly metrics: MetricsSink;
  /** 'result' (BetResult) · 'slip' (SlipEvent) */
  readonly events = new EventEmitter();
  session?: BrowserSession;
  private driver?: BetslipDriver;
  private readonly observer?: PayloadObserver;
  private readonly lastKnown?: LastKnownLookup;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private started = false;
  private held?: { requestId: string; since: number; until: number; release: (r: SlipReleaseReason, clear?: boolean) => void };
  /** SDK placement counter observed in the validated slip of each READY bet (hold compares against it). */
  private placedAtReady = new Map<string, number>();
  /** Last bet that left selections in the slip (to empty it safely when no hold is active). */
  private lastInSlip?: string;
  /** Supervisor de la ventana de Playdoit (ver `superviseBrowser`). */
  private browserTimer?: NodeJS.Timeout;
  private supervising = false;
  private notReadySince?: number;
  private nextBrowserTryAt = 0;
  private browserBackoffMs = BROWSER_BACKOFF_MIN_MS;

  constructor(cfg: EngineConfig = loadConfig(), deps: EngineDeps = {}) {
    this.cfg = cfg;
    this.log = deps.logger ?? createLogger({ level: cfg.logLevel, dir: cfg.logDir });
    // Cloudflare bloquea la API de Altenar pedida desde Node (403 «Attention Required», visto 2026-10-21): con la ventana del motor
    // abierta, las lecturas salen desde la página de Playdoit (mismas cookies y huella que el sitio; la guarda de colocación sigue activa)
    this.client = deps.client ?? new AltenarClient({ ...cfg.api, fetchImpl: (url, init) => this.altenarFetch(url, init) });
    this.index = deps.index ?? new EventIndex();
    this.observer = deps.observer;
    this.lastKnown = deps.lastKnown;
    this.refresher = deps.refresher ?? new IndexRefresher(this.client, this.index, { ...cfg.index, onPayload: deps.observer?.list }, this.log);
    this.eventResolver = new EventResolver(this.index, this.client, this.refresher, { ...cfg.resolver, now: deps.now });
    this.marketResolver = new MarketResolver(this.client, {
      detailsTtlMs: cfg.detailsTtlMs,
      liveDetailsTtlMs: cfg.liveDetailsTtlMs,
      onDetails: deps.observer?.details ? (d) => deps.observer!.details!(d) : undefined,
      lastKnown: deps.lastKnown,
    });
    this.metrics = deps.metrics ?? new MetricsSink(cfg.logDir);
    this.driver = deps.driver;
    this.events.on('error', () => {});
  }

  /** fetch de Altenar: por la página de Playdoit si está abierta; si no (o si falla el puente), fetch normal de Node. */
  private async altenarFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const page = this.session?.isOpen ? this.session.page : undefined;
    if (!page) return fetch(url, init);
    const req = { url: String(url), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined };
    try {
      const r = await page.evaluate(async (q) => {
        const res = await fetch(q.url, { method: q.method, headers: q.headers, body: q.body, credentials: 'omit' });
        return { status: res.status, text: await res.text() };
      }, req);
      return new Response(r.text, { status: r.status, headers: { 'content-type': 'application/json' } });
    } catch {
      return fetch(url, init);
    }
  }

  /** Warm the index and open the browser in parallel. */
  async start(opts: { browser?: boolean; index?: boolean } = {}): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    if (opts.index !== false) tasks.push(this.refresher.warmUp().then(() => this.refresher.start()));
    if (opts.browser !== false && !this.driver) {
      this.session = this.makeSession();
      tasks.push(this.session.start().then(() => { this.driver = new PlaywrightBetslipDriver(this.session!); }));
    }
    // el supervisor se arma antes de esperar: si la ventana no abre al arrancar, también la reintenta
    if (this.session && !this.browserTimer) {
      this.browserTimer = setInterval(() => void this.superviseBrowser().catch((e) => this.log.warn(`[playdoit] supervisor: ${e instanceof Error ? e.message : e}`)), BROWSER_SUPERVISE_MS);
      this.browserTimer.unref?.();
    }
    await Promise.all(tasks);
    // el índice se calentó en paralelo, antes de que existiera la ventana: si Cloudflare lo dejó vacío, se repite ya por la página
    // …o si el menú de ligas dio 403 (solo quedaron las ligas configuradas: faltarían Europa League, Conference, etc.)
    if (this.session?.isOpen && (this.index.size === 0 || this.refresher.hasMenu === false) && opts.index !== false) await this.refresher.warmUp().catch((e) => this.log.warn('index re-warm failed', { error: String(e) }));
    if (this.cfg.warmBetslip && this.driver && opts.browser !== false) await this.warmBetslip().catch((e) => this.log.warn('betslip warm-up skipped', { error: String(e) }));
    this.started = true;
    this.log.info('engine started', { events: this.index.size, browser: !!this.driver, blockPlacement: this.cfg.blockPlacement });
  }

  /**
   * La ventana de Playdoit es la que lee las cuotas (Cloudflare bloquea la API pedida desde Node con 403) y la que arma el cupón.
   * 2026-11-10 14:21 la ventana se cerró o se colgó y nada la volvió a abrir: 7 días de «no encontré el partido» y 0 tarjetas.
   * Cada minuto: cerrada → se reabre (espera creciente entre intentos: 5 min, 10, 20… hasta 1 h); abierta pero sin montar el
   * sportsbook más de 10 min → se recarga. Nunca con un cupón retenido o una apuesta en curso. Avisa con el evento 'browser'.
   */
  async superviseBrowser(now = Date.now()): Promise<void> {
    const s = this.session;
    if (!s || this.supervising || this.held || this.pending > 0) return;
    this.supervising = true;
    try {
      if (!s.isOpen) {
        if (now < this.nextBrowserTryAt) return;
        this.log.warn('[playdoit] la ventana de Playdoit está cerrada: la vuelvo a abrir');
        await s.close().catch(() => undefined);
        const fresh = this.makeSession();
        try {
          await fresh.start();
        } catch (e) {
          await fresh.close().catch(() => undefined);
          const waitMin = Math.round(this.browserBackoffMs / 60_000);
          this.nextBrowserTryAt = now + this.browserBackoffMs;
          this.browserBackoffMs = Math.min(this.browserBackoffMs * 2, BROWSER_BACKOFF_MAX_MS);
          const error = e instanceof Error ? e.message.split('\n')[0]! : String(e);
          this.log.warn(`[playdoit] no pude reabrir la ventana: ${error} · reintento en ${waitMin} min`);
          try { this.events.emit('browser', { type: 'reopen_failed', error, retryInMin: waitMin }); } catch { /* listeners never break the engine */ }
          return;
        }
        this.session = fresh;
        this.driver = new PlaywrightBetslipDriver(fresh);
        this.browserBackoffMs = BROWSER_BACKOFF_MIN_MS;
        this.nextBrowserTryAt = 0;
        this.notReadySince = undefined;
        this.log.info('[playdoit] ventana reabierta');
        try { this.events.emit('browser', { type: 'reopened' }); } catch { /* listeners never break the engine */ }
        // con la ventana de vuelta, el índice se rehace por la página (sin ella, Node recibe 403 y la lista se queda vieja)
        await this.refresher.warmUp().catch((e) => this.log.warn('index re-warm failed', { error: String(e) }));
        return;
      }
      const h = await s.health({ force: true }).catch(() => undefined);
      if (h?.ready) { this.notReadySince = undefined; return; }
      this.notReadySince ??= now;
      if (now - this.notReadySince < BROWSER_NOT_READY_RELOAD_MS || now < this.nextBrowserTryAt) return;
      try {
        await s.recover();
        this.notReadySince = undefined;
        this.browserBackoffMs = BROWSER_BACKOFF_MIN_MS;
        this.log.info('[playdoit] la página no montaba: recargada');
      } catch (e) {
        this.nextBrowserTryAt = now + this.browserBackoffMs;
        this.browserBackoffMs = Math.min(this.browserBackoffMs * 2, BROWSER_BACKOFF_MAX_MS);
        this.log.warn(`[playdoit] la recarga no montó el sportsbook: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      }
    } finally {
      this.supervising = false;
    }
  }

  /** Nueva sesión de navegador (separado para poder sustituirlo en las pruebas). */
  protected makeSession(): BrowserSession {
    return new BrowserSession(this.cfg, this.log);
  }

  async stop(): Promise<void> {
    if (this.browserTimer) clearInterval(this.browserTimer);
    this.browserTimer = undefined;
    this.held?.release('RELEASED');
    this.refresher.stop();
    await this.session?.close();
    this.started = false;
  }

  /**
   * The betslip panel is lazy-loaded by the SDK: the first expand costs ~900 ms. Add a real open
   * selection (no stake), expand, and clear it again so the first real bet does not pay that cost.
   */
  private async warmBetslip(): Promise<void> {
    const d = this.requireDriver();
    const s = performance.now();
    const ev = this.index.all().find((e) => !e.isLive && !e.partial && e.startMs > Date.now() + 3600_000 && e.markets.length);
    const odd = ev ? [...ev.odds.values()].find((o) => o.oddStatus === OddStatus.Open) : undefined;
    if (!odd) return;
    const snap = buildSnapshot(await this.client.eventsByOdds([odd.id]), odd.id);
    const r = await d.prepare({ selections: [snap.selection], expand: true, clear: true, timeoutMs: this.cfg.betslipStepTimeoutMs });
    await d.clear();
    this.log.info(`betslip warm-up ${r.ok ? 'done' : 'failed (' + r.error + ')'} in ${Math.round(performance.now() - s)} ms`);
  }

  get queueLength(): number {
    return this.pending;
  }

  get heldBet(): { requestId: string; since: string; until: string } | undefined {
    return this.held ? { requestId: this.held.requestId, since: new Date(this.held.since).toISOString(), until: new Date(this.held.until).toISOString() } : undefined;
  }

  /**
   * Release the betslip held by a READY bet so the next bet can be prepared. With `clear`, the slip
   * is emptied while still holding the queue (so it can never wipe the next bet's selections).
   */
  releaseSlip(reason: SlipReleaseReason = 'RELEASED', opts: { clear?: boolean; requestId?: string } = {}): boolean {
    if (!this.held || (opts.requestId && this.held.requestId !== opts.requestId)) return false;
    this.held.release(reason, opts.clear);
    return true;
  }

  /**
   * Empty the betslip ONLY if it still holds this bet's selections: released with `clear` while it is
   * held, or queued when it was the last bet in the slip and nothing else is waiting.
   */
  clearSlipFor(requestId: string): Promise<boolean> {
    if (this.releaseSlip('RELEASED', { clear: true, requestId })) return Promise.resolve(true);
    if (this.lastInSlip !== requestId || !this.driver) return Promise.resolve(false);
    const job = this.queue.then(async () => {
      if (this.lastInSlip !== requestId) return false;
      await this.driver!.clear();
      this.lastInSlip = undefined;
      return true;
    });
    this.queue = job.catch(() => {});
    return job.catch(() => false);
  }

  /**
   * Places the held cupón of `requestId` with ONE click (in `driver.place`). Requires
   * `QB_ALLOW_PLACEMENT=1` for the network permission to arm; without it `SafetyGuard` keeps blocking
   * `placeWidget` and this always returns `not_ready`.
   */
  async placeHeld(requestId: string): Promise<PlaceOutcome> {
    if (this.held?.requestId !== requestId) return { outcome: 'not_held', detail: 'el cupón ya no es el de esta apuesta: vuelve a elegir monto' };
    if (!this.driver?.place) return { outcome: 'not_ready', detail: 'sin navegador' };
    const slip = await this.driver.read();
    const oddIds = slip.selections.map((s) => s.oddId);
    if (!oddIds.length) return { outcome: 'mismatch', detail: 'cupón vacío' };
    const parlay = (slip.betType ?? 0) === 1;
    const stake = (parlay ? slip.multipleStake : slip.stakes[0]) ?? 0;
    this.session?.safety.armOnePlacement();
    return this.driver.place({ oddIds, stake, parlay, timeoutMs: 30_000 });
  }

  /** v1-compatible entry point: returns the single-selection PrepareResult shape. */
  async prepare(input: unknown, opts: PrepareOptions = {}): Promise<PrepareResult> {
    return toV1Result(await this.prepareBet(input, opts));
  }

  /**
   * Prepare a bet (v1 or v2 input). Resolution starts immediately and concurrently for every leg;
   * the betslip phase waits for its turn in the FIFO queue (one betslip).
   */
  prepareBet(input: unknown, opts: PrepareOptions = {}): Promise<BetResult> {
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `anon-${Date.now()}`;
    const trace = new Trace(requestId, this.log);
    trace.current = 'validate';
    const v0 = performance.now();
    let bet: Bet;
    try {
      bet = parseAnyBet(input);
    } catch (e) {
      trace.mark(`▶ bet ${trace.id} received`);
      trace.record({ name: 'validate', kind: 'compute', ms: performance.now() - v0, ok: false, note: 'invalid bet' });
      return Promise.resolve(this.finish(trace, undefined, [], toEngineError(e, 'validate'), [], undefined, undefined));
    }
    trace.mark(`▶ bet ${bet.requestId} · ${bet.type === 'parlay' ? `PARLAY ${bet.legs.length}` : 'single'} · ${bet.legs.map(describeLeg).join(' | ')}${bet.stake ? ' · $' + bet.stake.amount : ''}`);
    trace.record({ name: 'validate', kind: 'compute', ms: performance.now() - v0, ok: true });

    const resolving = this.resolveLegs(bet, trace);
    if (opts.dryRun) return resolving.then((works) => this.run(bet, works, trace, true));
    this.pending++;
    const job = this.queue.then(() => this.runWithTimeout(bet, resolving, trace, opts));
    this.queue = job.then((j) => j.settled).catch(() => {});
    return job.then((j) => j.result).finally(() => { this.pending--; });
  }

  /** Goes through the queue, so it never empties the slip in the middle of a preparation. */
  clearBetslip(): Promise<SlipState> {
    this.held?.release('RELEASED');
    const job = this.queue.then(() => this.requireDriver().clear());
    this.queue = job.catch(() => {});
    return job;
  }

  async health() {
    const page = this.driver ? await this.driver.health().catch((e) => ({ error: String(e) })) : null;
    return {
      started: this.started,
      queue: this.pending,
      held: this.heldBet ?? null,
      index: { events: this.index.size, lastRefreshAt: this.index.lastRefreshAt ? new Date(this.index.lastRefreshAt).toISOString() : null },
      page,
      blockPlacement: this.cfg.blockPlacement,
    };
  }

  private requireDriver(): BetslipDriver {
    if (!this.driver) throw new EngineError('ENGINE_NOT_READY', 'browser not started (call engine.start())');
    return this.driver;
  }

  // ── resolution (outside the queue) ───────────────────────────────────────────

  private resolveLegs(bet: Bet, trace: Trace): Promise<LegWork[]> {
    const parlay = bet.legs.length > 1;
    return Promise.all(
      bet.legs.map(async (leg, index): Promise<LegWork> => {
        const sfx = parlay ? `#${index + 1}` : '';
        const w: LegWork = { index, leg, stages: { event: `resolveEvent${sfx}`, market: `resolveMarket${sfx}` }, warnings: [] };
        const tipOdds = leg.odds ?? (!parlay ? bet.odds : undefined);
        w.tipPrice = tipOdds ? toDecimal(tipOdds) : undefined;
        if (leg.hints?.oddId) {
          w.hint = leg.hints.oddId;
          return w;
        }
        try {
          const m = await trace.stage(w.stages.event, (r) => (r.source === 'index' ? 'compute' : 'network'), () => this.eventResolver.resolve(leg), (r) => `[${r.source}] ${r.event.name} (${r.event.id}) score=${r.score.toFixed(2)}${r.runnerUp ? ` · 2º ${r.runnerUp.score.toFixed(2)}` : ''}`);
          w.indexed = m.event;
          w.eventSource = m.source;
          w.ev = eventInfo(m.event, m.score);
          w.warnings.push(...m.warnings.map((message) => legWarning('EVENT_NOTE', message, index, parlay)));
          try {
            w.match = await trace.stage(w.stages.market, (r) => (r.source === 'details' ? 'network' : 'compute'), () => this.marketResolver.resolve(leg, m.event, m.orientation as Orientation), (r) => `[${r.source}] ${r.market.name.replace(/\s+/g, ' ')} → ${r.odd.name.replace(/\s+/g, ' ')} odd=${r.oddId}`);
            w.warnings.push(...w.match.warnings.map((message) => legWarning('SIDE_NOTE', message, index, parlay)));
          } catch (e) {
            this.legError(w, toEngineError(e, w.stages.market), parlay);
          }
        } catch (e) {
          this.legError(w, toEngineError(e, w.stages.event), parlay);
        }
        return w;
      }),
    );
  }

  private legError(w: LegWork, err: EngineError, parlay: boolean): void {
    if (parlay) err.leg = w.index;
    w.error = err;
    const av = (err.details as { availability?: AvailabilityReport } | undefined)?.availability;
    if (av) w.availability = av;
  }

  // ── slip phase (inside the queue) ────────────────────────────────────────────

  private async runWithTimeout(bet: Bet, resolving: Promise<LegWork[]>, trace: Trace, opts: PrepareOptions): Promise<{ result: BetResult; settled: Promise<unknown> }> {
    let timer: NodeJS.Timeout | undefined;
    let works: LegWork[] = [];
    const runP = resolving.then((ws) => { works = ws; return this.run(bet, ws, trace); });
    const timeoutP = new Promise<BetResult>((resolve) => {
      timer = setTimeout(() => {
        // the run stops at its next checkpoint and clears anything it put in the slip
        trace.cancelled = true;
        const err = new EngineError('TIMEOUT', `prepare exceeded ${this.cfg.prepareTimeoutMs} ms`, { stage: trace.current });
        // this runs on a timer: an exception here would be uncaught and take the whole process down
        try {
          resolve(this.finish(trace, bet, works, err, [], undefined, undefined));
        } catch (e) {
          this.log.error(`finish after timeout failed: ${e instanceof Error ? e.message : e}`);
          resolve(this.finish(trace, bet, [], err, [], undefined, undefined));
        }
      }, this.cfg.prepareTimeoutMs);
    });
    const result = await Promise.race([runP, timeoutP]);
    clearTimeout(timer);
    let settled: Promise<unknown> = runP.catch(() => undefined);
    if (result.status === 'READY' && opts.hold && this.cfg.slipHoldMs > 0 && this.driver) settled = settled.then(() => this.hold(result));
    return { result, settled };
  }

  /** Safe point: abort a run whose caller was already answered with TIMEOUT. */
  private checkpoint(trace: Trace): void {
    if (trace.cancelled) throw new EngineError('TIMEOUT', 'run cancelled after timeout', { stage: trace.current });
  }

  private failIfLegErrors(works: LegWork[]): void {
    const failed = works.filter((w) => w.error);
    if (failed.length) throw new LegsFailed(failed[0]!.error!);
  }

  private async run(bet: Bet, works: LegWork[], trace: Trace, dryRun = false): Promise<BetResult> {
    const warnings: Warning[] = [];
    const parlay = works.length > 1;
    let betslip: BetslipView | undefined;
    let touchedSlip = false;
    let optimisticAdded: { state: SlipState; method: BetslipMethod } | undefined;
    let combined: BetResult['combined'];
    /** Legs of the same match grouped as «Crear apuesta» (Bet Builder): eventId → its legs. The rest go as normal legs. */
    const bbGroups = new Map<number, LegWork[]>();
    let bb = false;
    /** One «Crear apuesta» and nothing else: a single ticket (betType 0). With other legs/groups it is a parlay (betType 1). */
    const bbOnly = () => bbGroups.size === 1 && [...bbGroups.values()][0]!.length === works.length;
    try {
      for (const w of works) warnings.push(...w.warnings);
      this.failIfLegErrors(works);
      if (!dryRun) await trace.stage('preflight', 'wait', () => this.preflight(warnings));
      this.checkpoint(trace);

      // ── parlay rules that do not need the betslip ───────────────────────────
      if (parlay) {
        const known = works.filter((w) => w.match && w.ev).map((w) => ({ index: w.index, eventId: w.ev!.id, eventName: w.ev!.name, oddId: w.match!.oddId }));
        const conflicts = await trace.stage('parlay.check', 'compute', () => parlayConflicts(known), (r) => (r.length ? `${r.length} incompatible legs` : 'OK'));
        // legs of the same match (no selection repeated): Playdoit's «Crear apuesta» takes them as one block, and that block
        // combines with legs of other matches in the same parlay (verified live 2026-10-22: SGP 2/10 ×  another match → Parlay)
        const repeated = new Set(known.map((k) => k.oddId)).size !== known.length;
        if (conflicts.length && !repeated && known.length === works.length && this.cfg.betBuilder) {
          for (const w of works) bbGroups.set(w.ev!.id, [...(bbGroups.get(w.ev!.id) ?? []), w]);
          for (const [id, g] of bbGroups) if (g.length < 2) bbGroups.delete(id);
          bb = bbGroups.size > 0;
        } else for (const c of conflicts) this.legError(works[c.leg!]!, c, true);
        this.failIfLegErrors(works);
      }

      // ── fresh snapshot (one request for every leg) ‖ optimistic add ─────────
      const oddIds = works.map((w) => w.match?.oddId ?? w.hint!);
      const fetchSnap = () =>
        trace.stage('snapshot', 'network', () => this.client.eventsByOdds(oddIds), (p) =>
          oddIds.map((id) => { const o = p.odds?.find((x) => x.id === id); return o ? `${o.price} (${decimalToAmericanDisplay(o.price)}) st${o.oddStatus}` : `${id} missing`; }).join(' · '));
      // optimistic only when every odd is still in the CURRENT index (it may have refreshed while the bet waited)
      const optimistic = !dryRun && !bb && this.cfg.optimisticAdd && works.every((w) => {
        const cur = w.indexed && this.index.get(w.indexed.id);
        return w.match?.source === 'index' && !!cur && !cur.partial && cur.odds.has(w.match.oddId);
      });
      let payload: AListResponse;
      if (optimistic) {
        // add from index data while the fresh snapshot is in flight; READY only after verification
        const local = works.map((w) => buildSnapshot(indexPayload(this.index.get(w.indexed!.id)!), w.match!.oddId).selection);
        touchedSlip = true;
        const [snapR, addR] = await Promise.allSettled([fetchSnap(), this.addToBetslip(trace, local, oddIds, works, bet.stake?.amount, parlay)]);
        // attribute snapshot problems to the snapshot even though the add ran concurrently
        trace.current = 'snapshot';
        if (snapR.status === 'rejected') throw toEngineError(snapR.reason, 'snapshot');
        payload = snapR.value;
        this.applySnapshot(bet, works, payload, parlay);
        this.failIfLegErrors(works);
        if (addR.status === 'rejected') throw addR.reason;
        optimisticAdded = addR.value;
      } else {
        payload = await fetchSnap();
        this.applySnapshot(bet, works, payload, parlay);
        this.failIfLegErrors(works);
      }
      if (parlay && works.some((w) => w.hint)) {
        // oddId-hint legs only know their event after the snapshot: check the parlay rules again
        const all = works.map((w) => ({ index: w.index, eventId: w.ev!.id, eventName: w.ev!.name, oddId: w.match!.oddId }));
        for (const c of parlayConflicts(all)) this.legError(works[c.leg!]!, c, true);
        this.failIfLegErrors(works);
      }
      this.observe(payload, 'bet');
      this.checkpoint(trace);

      // ── prices (per leg and combined) ───────────────────────────────────────
      const policy: PricePolicy = bet.pricePolicy ?? this.cfg.pricePolicy;
      await trace.stage('priceCheck', 'compute', () => {
        for (const w of works) {
          const d = evaluatePrice(w.snap!.odd.price, w.tipPrice, policy);
          if (w.resolved && w.tipPrice !== undefined) w.resolved.tip = { priceDecimal: +w.tipPrice.toFixed(4), deltaPct: +(d.deltaPct ?? 0).toFixed(2) };
          if (!d.accept) this.legError(w, new EngineError('ODDS_CHANGED', `${parlay ? `leg ${w.index + 1}: ` : ''}${d.reason}`, { stage: 'priceCheck', retryable: true, details: { current: w.snap!.odd.price, tip: w.tipPrice, policy } }), parlay);
          else if (d.changed) warnings.push(legWarning('ODDS_CHANGED', d.reason, w.index, parlay));
        }
        if (parlay && !bb) {
          const tip = bet.odds ? toDecimal(bet.odds) : undefined;
          combined = combinedView(works.map((w) => w.snap!.odd.price), tip);
          if (tip !== undefined) {
            const d = evaluatePrice(combined.priceDecimal, tip, policy);
            if (!d.accept) throw new EngineError('ODDS_CHANGED', `combined odds: ${d.reason}`, { stage: 'priceCheck', retryable: true, details: { combined, policy } });
            if (d.changed) warnings.push({ code: 'ODDS_CHANGED', message: `combined odds: ${d.reason}` });
          }
        }
        return works;
      }, () => (works.some((w) => w.error) ? 'REJECTED' : 'OK'));
      this.failIfLegErrors(works);
      const bbPrices = new Map<number, number>();
      if (bb) {
        for (const [eventId, g] of bbGroups) bbPrices.set(eventId, await trace.stage('betbuilder.price', 'network', () => this.betBuilderPrice(g), (p) => `${p}`));
        this.failIfLegErrors(works);
        // the ticket's price: each «Crear apuesta» at the house's price × every other leg
        const loose = works.filter((w) => !bbGroups.has(w.snap!.event.id)).map((w) => w.snap!.odd.price);
        const tip = bet.odds ? toDecimal(bet.odds) : undefined;
        combined = combinedView([...bbPrices.values(), ...loose], tip);
        if (tip !== undefined) {
          const d = evaluatePrice(combined.priceDecimal, tip, policy);
          if (!d.accept) throw new EngineError('ODDS_CHANGED', `combined odds: ${d.reason}`, { stage: 'betbuilder.price', retryable: true, details: { combined, policy } });
          if (d.changed) warnings.push({ code: 'ODDS_CHANGED', message: `combined odds: ${d.reason}` });
        }
        for (const [eventId, g] of bbGroups) warnings.push({ code: 'BET_BUILDER', message: `Playdoit «Crear apuesta»: ${g.length} piernas de «${g[0]!.snap!.event.name.trim()}» en un bloque @ ${bbPrices.get(eventId)}` });
      }
      if (dryRun) {
        warnings.push({ code: 'DRY_RUN', message: 'dry-run: resolved and priced, betslip not touched' });
        return this.finish(trace, bet, works, undefined, warnings, undefined, combined);
      }

      // ── betslip ─────────────────────────────────────────────────────────────
      touchedSlip = true;
      // «Crear apuesta»: each selection of a block carries the Bet Builder marks the widget itself sets when you click in that tab
      const bbSel = (w: LegWork) => ({ ...w.snap!.selection, odd: { ...w.snap!.selection.odd, isBB: true }, market: { ...w.snap!.selection.market, isBB: true }, isBBMarketGroup: true, widgetInfo: { widget: 12, page: 3, tabIndex: 5, tipsterId: null, suggestionType: null } });
      const selections = works.map((w) => w.snap!.selection);
      const groups = bb ? [...[...bbGroups.values()].map((g) => ({ selections: g.map(bbSel), betBuilder: true })), ...works.filter((w) => !bbGroups.has(w.snap!.event.id)).map((w) => ({ selections: [w.snap!.selection], betBuilder: false }))] : undefined;
      const added = optimisticAdded ?? (await this.addToBetslip(trace, selections, oddIds, works, bet.stake?.amount, parlay && !bbOnly(), groups));
      this.checkpoint(trace);
      if (this.cfg.expandBetslip && !added.state.expanded) {
        // messages (min stake, balance, unavailable…) and the final button only render in the open panel
        const d = this.requireDriver();
        added.state = await trace.stage('betslip.expandRetry', 'interaction', () => (d.expand ? d.expand() : d.read()));
        if (!added.state.expanded) throw new EngineError('BETSLIP_NOT_VISIBLE', 'betslip panel could not be opened: stake and betslip messages cannot be verified', { stage: 'betslip.expand' });
        warnings.push({ code: 'BETSLIP_EXPAND_RETRIED', message: 'betslip panel opened on the second attempt' });
      }
      if (!this.cfg.expandBetslip) warnings.push({ code: 'MESSAGES_NOT_OBSERVABLE', message: 'betslip kept collapsed (QB_EXPAND_BETSLIP=0): betslip messages are not verified' });
      betslip = this.view(added.state, added.method);
      if (optimisticAdded) {
        for (const w of works) {
          const inSlip = added.state.selections.find((x) => x.oddId === w.snap!.odd.id);
          if (inSlip && Math.abs(inSlip.price - w.snap!.odd.price) > 1e-9) {
            warnings.push(legWarning('BETSLIP_PRICE_REFRESHING', `slip shows ${inSlip.price} (index), fresh price ${w.snap!.odd.price}; the SDK refreshes it via GetOddsStates`, w.index, parlay));
          }
        }
      }
      const expected: ExpectedLeg[] = works.map((w) => ({ index: w.index, oddId: w.snap!.odd.id, marketTypeId: w.snap!.market.typeId, sv: w.snap!.market.sv, tipPrice: w.tipPrice, eventId: w.snap!.event.id }));
      const v = await trace.stage('betslip.validate', 'compute', () =>
        validateSlip(added.state, {
          legs: expected,
          // one «Crear apuesta» alone sits in the singles tab (betType 0); with other legs/blocks it is a parlay (betType 1)
          betType: parlay && !bbOnly() ? 1 : 0,
          ...(bb ? { betBuilders: [...bbGroups].map(([eventId, g]) => ({ eventId, legs: g.length, price: bbPrices.get(eventId)! })), combinedPrice: combined?.priceDecimal } : {}),
          stake: bet.stake?.amount,
          // in optimistic mode the price decision was already taken on the fresh snapshot
          pricePolicy: optimisticAdded ? { mode: 'any' } : policy,
          requireLogin: this.cfg.requireLogin,
          requireExpanded: this.cfg.expandBetslip,
        }),
        (r) => (r.ok ? 'OK' : r.errors.map((e) => e.code).join(',')),
      );
      warnings.push(...v.warnings);
      if (!v.ok) {
        // an error about the whole slip (stake, extra selection, session) outranks a leg error
        const first = v.errors.find((e) => e.leg === undefined && BET_LEVEL_CODES.has(e.code)) ?? v.errors[0]!;
        for (const e of v.errors) if (e.leg !== undefined && works[e.leg] && !works[e.leg]!.error) this.legError(works[e.leg]!, e, parlay);
        throw new EngineError(first.code, first.message, { stage: 'betslip.validate', retryable: first.retryable, leg: first.leg, details: { all: v.errors.map((e) => e.toJSON()), state: added.state } });
      }
      this.checkpoint(trace);
      this.placedAtReady.set(bet.requestId, added.state.placed ?? 0);
      if (this.placedAtReady.size > 200) this.placedAtReady.delete(this.placedAtReady.keys().next().value!);
      this.lastInSlip = bet.requestId;
      return this.finish(trace, bet, works, undefined, warnings, betslip, combined);
    } catch (e) {
      const err = e instanceof LegsFailed ? e.first : toEngineError(e, trace.current);
      if (trace.cancelled) {
        // the caller already got TIMEOUT: undo whatever this run put in the slip, record nothing else
        if (touchedSlip && this.driver) await this.driver.clear().catch(() => undefined);
        this.log.warn(`run ${trace.id} stopped after timeout at ${err.stage}${touchedSlip ? ' (betslip cleared)' : ''}`);
        return { requestId: trace.id, type: bet.type, status: 'FAILED', legs: [], failedLegs: [], error: errorView(err), warnings, timings: trace.timings(), attempts: { retries: trace.retries, fallbacks: [...trace.fallbacks] }, finishedAt: new Date().toISOString() };
      }
      if (touchedSlip) this.lastInSlip = undefined;
      if (touchedSlip && this.cfg.clearOnFailure && this.driver) {
        // never leave an unverified / rejected selection visible in the betslip
        await this.driver.clear().then(() => warnings.push({ code: 'BETSLIP_CLEARED', message: 'betslip cleared after failure' })).catch(() => undefined);
      }
      if (BROWSER_STAGES.test(err.stage) && this.driver?.screenshot) {
        const shot = await this.driver.screenshot(`${trace.id}_${err.code}`).catch(() => undefined);
        if (shot) warnings.push({ code: 'SCREENSHOT', message: shot });
      }
      return this.finish(trace, bet, works, err, warnings, betslip, combined);
    }
  }

  /** Per-leg snapshot checks: hint consistency, status, exact line; builds the resolved view. */
  private applySnapshot(bet: Bet, works: LegWork[], payload: AListResponse, parlay: boolean): void {
    for (const w of works) {
      if (w.error) continue;
      const oddId = w.match?.oddId ?? w.hint!;
      try {
        const snap = inStage('snapshot', () => buildSnapshot(payload, oddId));
        if (w.hint) {
          const spec = this.assertHintConsistent(w.leg, snap);
          w.ev = eventInfoFromSnapshot(snap, payload);
          w.eventSource = 'hint';
          w.match = { oddId: snap.odd.id, odd: snap.odd, market: { id: snap.market.id, typeId: snap.market.typeId, name: snap.market.name, sv: snap.market.sv }, side: (w.leg.selection.side ?? 'yes') as Side, line: w.leg.selection.line, player: w.leg.selection.player, source: 'hint', warnings: [], spec, family: [] };
        }
        w.snap = snap;
        w.resolved = resolvedView(w);
        this.checkSnapshot(w, snap);
      } catch (e) {
        const err = toEngineError(e, 'snapshot');
        this.legError(w, err, parlay);
        if (w.match && w.ev && !w.availability && (err.code === 'SELECTION_SUSPENDED' || err.code === 'EVENT_NOT_OPEN')) {
          w.availability = buildAvailability({
            event: { id: w.ev.id, name: w.ev.name },
            requested: { kind: w.leg.market.kind, period: w.leg.market.period, side: w.match.side, line: w.match.line, player: w.match.player, value: w.leg.selection.value, team: w.leg.selection.team },
            reason: err.code === 'SELECTION_SUSPENDED' ? 'SUSPENDED' : 'EVENT_CLOSED',
            options: w.match.family,
            typeIds: w.match.spec.typeIds,
            oddTypeIds: w.match.spec.sides[w.match.side],
            lastKnown: this.lastKnown,
          });
        }
      }
    }
    void bet;
  }

  private observe(payload: AListResponse, source: string): void {
    try { this.observer?.list?.(payload, source); } catch { /* observers never break a bet */ }
  }

  private finish(trace: Trace, bet: Bet | undefined, works: LegWork[], err: EngineError | undefined, warnings: Warning[], betslip?: BetslipView, combined?: BetResult['combined']): BetResult {
    const legs: LegOutcome[] = works.map((w) => {
      // a leg identified before the bet stopped (another leg failed) is RESOLVED with the price seen while resolving
      if (!w.resolved && w.match && w.ev) w.resolved = resolvedView(w);
      const o: LegOutcome = { index: w.index, status: w.error ? legStatus(w.error.code) : w.resolved ? 'RESOLVED' : 'ERROR' };
      if (w.ev) o.event = resolvedEvent(w.ev);
      if (w.resolved) o.resolved = w.resolved;
      if (w.error) o.error = errorView(w.error);
      if (w.availability) o.availability = w.availability;
      return o;
    });
    const failedLegs = works.filter((w) => w.error).map((w) => w.index);
    const status = betStatus(err, legs, failedLegs);
    const seen = new Set<string>();
    warnings = warnings.filter((w) => {
      if (w.code === 'SCREENSHOT') return true;
      const k = `${w.code}|${w.leg ?? ''}`;
      return seen.has(k) ? false : (seen.add(k), true);
    });
    const timings = trace.timings(bet?.receivedAt);
    const result: BetResult = {
      requestId: bet?.requestId ?? trace.id,
      type: bet?.type ?? 'single',
      status,
      legs,
      failedLegs,
      error: err ? errorView(err) : undefined,
      combined,
      stake: bet?.stake?.amount,
      betslip,
      warnings,
      timings,
      attempts: { retries: trace.retries, fallbacks: [...trace.fallbacks] },
      finishedAt: new Date().toISOString(),
    };
    const b = timings.breakdown;
    const tail = `total=${timings.totalMs} ms (network ${b.networkMs} · wait ${b.waitMs} · interaction ${b.interactionMs} · compute ${b.computeMs})${timings.receivedToReadyMs !== undefined ? ` e2e=${timings.receivedToReadyMs} ms` : ''} fallbacks=${trace.fallbacks.length}`;
    const legNote = failedLegs.length && works.length > 1 ? ` legs ${failedLegs.map((i) => i + 1).join(',')}` : '';
    trace.mark(status === 'READY' ? `✔ READY ${result.requestId} ${tail}` : `✖ ${status} ${result.requestId} [${err?.code} @ ${err?.stage}${legNote}] ${err?.message} · ${tail}`);
    for (const w of warnings) if (w.code !== 'SCREENSHOT') this.log.warn(`  ⚠ ${w.code}: ${w.message}`);
    this.metrics.record({ ...toV1Result(result), type: result.type, legsCount: legs.length } as PrepareResult);
    try { this.events.emit('result', result, bet); } catch { /* listeners never break a bet */ }
    return result;
  }

  private async preflight(warnings: Warning[]): Promise<void> {
    const d = this.requireDriver();
    let h = await d.health();
    if (h.blocked) throw new EngineError('ACCESS_BLOCKED', 'Cloudflare "Acceso bloqueado"', { retryable: false });
    if (h.challenge) throw new EngineError('CAPTCHA_OR_CHALLENGE', 'Cloudflare challenge visible — resolve it manually', { retryable: false });
    if (!h.ready || h.widgetError) {
      warnings.push({ code: 'PAGE_RECOVERED', message: `page not ready (ready=${h.ready}, widgetError=${h.widgetError}); reloading` });
      await d.recover();
      h = await d.health({ force: true });
      if (!h.ready) throw new EngineError('PAGE_NOT_READY', 'sportsbook not ready after reload');
    }
    if (h.inactive && d.resume) {
      await d.resume();
      warnings.push({ code: 'SDK_RESUMED', message: 'SDK was inactive; resumeActivity() called' });
    }
    if (h.loggedIn === false) {
      if (this.cfg.requireLogin) throw new EngineError('NOT_LOGGED_IN', 'Playdoit session not active — run `qb login`', { retryable: false });
      warnings.push({ code: 'NOT_LOGGED_IN', message: 'Playdoit session not active (betslip can be prepared, not placed)' });
    }
    if (h.modals.length) warnings.push({ code: 'UNEXPECTED_MODAL', message: h.modals.map((m) => m.text).join(' | ').slice(0, 300) });
  }

  /** An oddId hint must agree with the rest of the leg (sport, market kind/period, side). Returns the matching spec. */
  private assertHintConsistent(leg: Leg, snap: Snapshot): MarketSpec {
    if (snap.event.sportId !== SPORT_IDS[leg.sport]) {
      throw new EngineError('WRONG_SELECTION', `hint odd ${snap.odd.id} belongs to sportId ${snap.event.sportId}, not ${leg.sport}`, { stage: 'snapshot', retryable: false });
    }
    const names = legTeams(leg);
    if (names.length) {
      const comps = (snap.selection.competitors as Array<{ name?: string }>).map((c) => String(c?.name ?? ''));
      const ok = names.every((n) => comps.some((c) => teamSimilarity(n, c) >= this.cfg.resolver.minTeamScore));
      if (!ok) throw new EngineError('WRONG_SELECTION', `hint odd ${snap.odd.id} is on "${snap.event.name.trim()}", not ${names.join(' / ')}`, { stage: 'snapshot', retryable: false });
    }
    const k = leg.market.kind;
    const specs = TEAM_SCOPED_KINDS.has(k) && !leg.market.team
      ? [marketSpec(leg.sport, k, leg.market.period, 'home'), marketSpec(leg.sport, k, leg.market.period, 'away')]
      : [marketSpec(leg.sport, k, leg.market.period, TEAM_SCOPED_KINDS.has(k) ? leg.market.team : undefined)];
    const side = leg.selection.side;
    const ok = specs.find((sp) => !!sp && [...sp.typeIds, ...(sp.milestoneTypeIds ?? [])].includes(snap.market.typeId) && (!sp.namePattern || sp.namePattern.test(snap.market.name)) && (sp.value || !side || (sp.sides[side] ?? []).includes(snap.odd.typeId)));
    if (!ok) {
      throw new EngineError('WRONG_SELECTION', `hint odd ${snap.odd.id} ("${snap.market.name}" / "${snap.odd.name.trim()}") does not match ${k}/${leg.market.period} ${side ?? ''}`, {
        stage: 'snapshot',
        retryable: false,
        details: { marketTypeId: snap.market.typeId, oddTypeId: snap.odd.typeId },
      });
    }
    return ok;
  }

  private checkSnapshot(w: LegWork, snap: Snapshot): void {
    const s = snap.odd.oddStatus;
    const tag = w.leg && w.index >= 0 ? '' : '';
    if (s === OddStatus.Suspended || s === OddStatus.Disabled) throw new EngineError('SELECTION_SUSPENDED', `${tag}${snap.odd.name.trim()} suspended (oddStatus ${s})`, { stage: 'snapshot', retryable: true });
    if (s !== OddStatus.Open) throw new EngineError('EVENT_NOT_OPEN', `${snap.odd.name.trim()} not open (oddStatus ${s})`, { stage: 'snapshot' });
    const line = w.match?.line ?? w.leg.selection.line;
    const spec = w.match?.spec;
    if (line === undefined || !spec) return;
    const kind = spec.line ?? (PLAYER_KINDS.has(spec.kind) ? 'total' : undefined);
    if (!kind) return;
    let parsed = parseLine(snap.odd.name, kind);
    if (parsed !== undefined && kind === 'euro_handicap' && w.match?.side === 'away') parsed = -parsed;
    if (parsed !== undefined && Math.abs(parsed - line) > 1e-6) {
      throw new EngineError('WRONG_SELECTION', `snapshot line ${parsed} ≠ requested ${line}`, { stage: 'snapshot', details: { odd: snap.odd, market: snap.market } });
    }
  }

  /**
   * «Crear apuesta» (Bet Builder) price of the legs of ONE match: every market must be offered in that tab (isBB in the event
   * details) and the calculation must accept them together. Throws per leg / for the bet otherwise.
   */
  private async betBuilderPrice(works: LegWork[]): Promise<number> {
    const ev = works[0]!.snap!.event;
    const details = await this.client.eventDetails(ev.id);
    const bbOdds = new Set([...details.markets, ...(details.childMarkets ?? [])].filter((m) => m.isBB).flatMap((m) => m.desktopOddIds.flat()));
    for (const w of works) {
      if (!bbOdds.has(w.snap!.odd.id)) this.legError(w, new EngineError('PARLAY_INCOMPATIBLE', `leg ${w.index + 1}: «${w.snap!.market.name.trim()}» no está en «Crear apuesta» de Playdoit: no se combina con piernas del mismo partido`, { stage: 'betbuilder.price', retryable: false, details: { betBuilder: true } }), true);
    }
    this.failIfLegErrors(works);
    const sportTypeId = (works[0]!.snap!.selection.sport as { typeId?: number } | undefined)?.typeId ?? 1;
    const r = await this.client.betBuilderPrice({ champId: ev.champId, eventId: ev.id, sportTypeId, odds: works.map((w) => ({ id: w.snap!.odd.id, marketTypeId: w.snap!.market.typeId, typeId: w.snap!.odd.typeId, price: w.snap!.odd.price })) });
    const ids = works.map((w) => w.snap!.odd.id);
    const clash = (r.incompatibleOddIds ?? []).filter((id) => ids.includes(id));
    if (!r.price || r.price <= 1 || r.isVoidBetBuilder || clash.length) {
      throw new EngineError('PARLAY_INCOMPATIBLE', `Playdoit no deja juntar estas piernas en «Crear apuesta»${clash.length ? ` (se excluyen entre sí)` : ''}`, { stage: 'betbuilder.price', retryable: false, details: { betBuilder: true, response: r } });
    }
    return r.price;
  }

  /** Fallback ladder: toggleSelections (0 network) → set({oddIds}) → UI click (singles only). Each rung validated. */
  private async addToBetslip(trace: Trace, selections: WsdkSelection[], oddIds: number[], works: LegWork[], stake: number | undefined, parlay: boolean, groups?: Array<{ selections: unknown[]; betBuilder: boolean }>): Promise<{ state: SlipState; method: BetslipMethod }> {
    const d = this.requireDriver();
    const betBuilder = !!groups;
    const betType = parlay ? 1 : 0;
    const base = { stake, betType: betType as 0 | 1, expand: this.cfg.expandBetslip, clear: true, timeoutMs: this.cfg.betslipStepTimeoutMs };
    const rungs: Array<{ method: BetslipMethod; run: () => Promise<InPagePrepareResult> }> = [];
    // «Crear apuesta» only exists through toggleSelections + isBB: set({oddIds}) would leave the legs as a «Sistema»
    if (this.cfg.useToggle || betBuilder) rungs.push({ method: 'toggle', run: () => d.prepare({ ...base, ...(groups ? { groups } : { selections }) }) });
    if (!betBuilder) rungs.push({ method: 'set_odd_ids', run: () => d.prepare({ ...base, oddIds }) });
    const w0 = works[0]!;
    const lineMarket = !!(w0.match?.spec.line || w0.match?.spec.player || w0.match?.spec.value);
    if (this.cfg.uiFallback && !parlay && !lineMarket && w0.ev && selections[0]) {
      const sel = selections[0];
      rungs.push({ method: 'ui', run: () => d.addViaUi({ eventId: w0.ev!.id, sportId: w0.ev!.sportId, isLive: w0.ev!.isLive, marketName: sel.market.name, selectionName: sel.odd.name, stake }) });
    }
    let lastError = 'no attempt';
    for (let i = 0; i < rungs.length; i++) {
      const rung = rungs[i]!;
      this.checkpoint(trace);
      trace.current = `betslip.${rung.method}`;
      const s = performance.now();
      let r: InPagePrepareResult | undefined;
      try {
        r = await rung.run();
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      const total = performance.now() - s;
      if (r) {
        let inPage = 0;
        for (const st of r.steps) {
          inPage += st.ms;
          const kind = st.name === 'read' ? 'wait' : 'interaction';
          trace.record({ name: `betslip.${st.name}`, kind, ms: st.ms, ok: r.ok, note: st.name.startsWith('add') ? `[${rung.method}]` : undefined });
        }
        trace.record({ name: 'betslip.roundtrip', kind: 'wait', ms: Math.max(0, total - inPage), ok: true });
        const present = oddIds.every((id) => r!.state.selections.some((x) => x.oddId === id));
        if (present && !r.ok && r.error === 'STAKE_TIMEOUT' && stake !== undefined) {
          trace.retries++;
          const again = await d.prepare({ skipAdd: true, stake, betType: betType as 0 | 1, expand: this.cfg.expandBetslip, clear: false, timeoutMs: this.cfg.betslipStepTimeoutMs });
          for (const st of again.steps) trace.record({ name: `betslip.retry.${st.name}`, kind: 'interaction', ms: st.ms, ok: again.ok });
          if (i > 0) trace.fallbacks.push(rung.method);
          return { state: again.state, method: rung.method };
        }
        if (r.ok && present) {
          if (i > 0) trace.fallbacks.push(rung.method);
          return { state: r.state, method: rung.method };
        }
        lastError = r.error ?? 'selection not present after add';
      }
      trace.fallbacks.push(`${rung.method}:failed(${lastError})`);
      this.log.warn(`betslip rung ${rung.method} failed: ${lastError}`);
    }
    throw new EngineError('BETSLIP_ADD_FAILED', `could not add ${oddIds.length > 1 ? `odds ${oddIds.join(',')}` : `odd ${oddIds[0]}`} to the betslip (${lastError})`, { stage: 'betslip', details: { attempts: trace.fallbacks } });
  }

  // ── slip hold ────────────────────────────────────────────────────────────────

  /**
   * Keep the betslip for a READY bet until the human places it (SDK placement event), empties or
   * edits it, or it expires. Meanwhile the next bets keep resolving; they only wait for the slip.
   */
  private async hold(result: BetResult): Promise<void> {
    const d = this.driver;
    if (!d) return;
    const start = Date.now();
    const until = start + this.cfg.slipHoldMs;
    const ids = new Set(result.betslip?.selections.map((s) => s.oddId) ?? []);
    const prices = new Map(result.betslip?.selections.map((s) => [s.oddId, s.priceDecimal]) ?? []);
    const legOf = new Map(result.legs.map((l) => [l.resolved?.selection.oddId, l.index]));
    let released: SlipReleaseReason | undefined;
    let clearOnRelease = false;
    let wake: () => void = () => {};
    this.held = { requestId: result.requestId, since: start, until, release: (r, clear) => { released ??= r; clearOnRelease ||= !!clear; wake(); } };
    const placedAtStart = this.placedAtReady.get(result.requestId) ?? (await d.read().catch(() => undefined))?.placed ?? 0;
    this.emitSlip({ type: 'held', requestId: result.requestId, oddIds: [...ids], until: new Date(until).toISOString() });
    try {
      while (!released) {
        await new Promise<void>((r) => { const t = setTimeout(r, this.cfg.slipPollMs); wake = () => { clearTimeout(t); r(); }; });
        if (released) break;
        if (Date.now() >= until) { released = 'EXPIRED'; break; }
        const st = await d.read().catch(() => undefined);
        if (!st) continue;
        if ((st.placed ?? 0) > placedAtStart) { released = 'PLACED'; break; }
        if (!st.selections.length) { released = 'DISMISSED'; break; }
        const now = new Set(st.selections.map((s) => s.oddId));
        if (now.size !== ids.size || [...ids].some((id) => !now.has(id))) { released = 'CHANGED'; break; }
        const changes = st.selections.filter((s) => prices.has(s.oddId) && Math.abs(prices.get(s.oddId)! - s.price) > 1e-9).map((s) => ({ oddId: s.oddId, name: String(s.name ?? '').trim(), from: prices.get(s.oddId)!, to: s.price, leg: legOf.get(s.oddId) }));
        if (changes.length) {
          for (const c of changes) prices.set(c.oddId, c.to);
          this.emitSlip({ type: 'odds_changed', requestId: result.requestId, changes });
        }
      }
    } finally {
      if (clearOnRelease) await d.clear().catch(() => undefined);
      this.held = undefined;
      this.emitSlip({ type: 'released', requestId: result.requestId, reason: released ?? 'RELEASED' });
    }
  }

  private emitSlip(e: SlipEvent): void {
    try { this.events.emit('slip', e); } catch { /* listeners never break the engine */ }
  }

  private view(state: SlipState, method: BetslipMethod): BetslipView {
    const parlay = state.betType === 1 && state.selections.length > 1;
    return {
      selections: state.selections.map((s) => ({ oddId: s.oddId, name: String(s.name ?? '').replace(/\s+/g, ' ').trim(), market: s.market, marketTypeId: s.marketTypeId, line: s.sv ?? undefined, event: String(s.event ?? '').replace(/\s+/g, ' ').trim(), eventId: s.eventId, priceDecimal: s.price, oddStatus: s.oddStatus, status: s.status })),
      stake: (parlay ? state.multipleStake : state.stakes[0]) ?? undefined,
      betType: state.betType ?? undefined,
      totals: state.totals && Object.keys(state.totals).length ? state.totals : undefined,
      expanded: state.expanded,
      loggedIn: state.placeButtonText ? !/inici[ae] sesi[oó]n/i.test(state.placeButtonText) : undefined,
      messages: state.messages,
      method,
    };
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function describeLeg(l: Leg): string {
  const teams = l.event.home && l.event.away ? `${l.event.home}-${l.event.away}` : (l.event.participants ?? [l.selection.team ?? l.event.home ?? l.event.away ?? '?']).join('/');
  const sel = [l.selection.player, l.selection.side, l.selection.value, l.selection.line].filter((x) => x !== undefined).join(' ');
  return `${l.sport} ${teams} ${l.market.kind}${l.market.period !== 'full_game' ? '/' + l.market.period : ''} ${sel}`.trim();
}

function legWarning(code: string, message: string, index: number, parlay: boolean): Warning {
  return parlay ? { code, message: `leg ${index + 1}: ${message}`, leg: index } : { code, message };
}

function legStatus(code: ErrorCode): LegStatus {
  if (code === 'EVENT_NOT_FOUND') return 'NOT_FOUND';
  if (code === 'EVENT_AMBIGUOUS') return 'AMBIGUOUS';
  if (code === 'PARLAY_INCOMPATIBLE') return 'INCOMPATIBLE';
  if (code === 'ODDS_CHANGED') return 'REJECTED';
  if (code === 'SELECTION_SUSPENDED' || code === 'MARKET_SUSPENDED' || code === 'EVENT_SUSPENDED') return 'SUSPENDED';
  if (UNAVAILABLE_CODES.has(code)) return 'UNAVAILABLE';
  return 'ERROR';
}

/** Errors about the betslip / session / system as a whole: never "unavailable", whatever the legs say. */
const BET_LEVEL_CODES = new Set<ErrorCode>(['WRONG_SELECTION', 'STAKE_NOT_SET', 'NOT_LOGGED_IN', 'BETSLIP_ADD_FAILED', 'BETSLIP_EMPTY', 'BETSLIP_MESSAGE', 'BETSLIP_NOT_VISIBLE', 'TIMEOUT', 'INTERNAL', 'ACCESS_BLOCKED', 'CAPTCHA_OR_CHALLENGE', 'PAGE_NOT_READY', 'ENGINE_NOT_READY', 'STRUCTURE_CHANGED', 'NETWORK_ERROR']);

function betStatus(err: EngineError | undefined, legs: LegOutcome[], failed: number[]): BetStatus {
  if (!err) return 'READY';
  if (err.leg === undefined && BET_LEVEL_CODES.has(err.code)) return 'FAILED';
  if (err.code === 'ODDS_CHANGED') return 'REJECTED';
  if (failed.length && failed.every((i) => ['UNAVAILABLE', 'SUSPENDED', 'INCOMPATIBLE', 'REJECTED'].includes(legs[i]!.status))) {
    return failed.every((i) => legs[i]!.status === 'REJECTED') ? 'REJECTED' : 'UNAVAILABLE';
  }
  if (!failed.length && UNAVAILABLE_CODES.has(err.code)) return 'UNAVAILABLE';
  return 'FAILED';
}

function errorView(e: EngineError): ErrorView {
  return e.toJSON() as ErrorView;
}

function eventInfo(e: IndexedEvent, confidence: number): EventInfo {
  return { id: e.id, name: e.name, league: e.champName, category: e.catName, sportId: e.sportId, startMs: e.startMs, isLive: e.isLive, home: e.home.name, away: e.away.name, confidence };
}

function eventInfoFromSnapshot(snap: Snapshot, payload: AListResponse): EventInfo {
  const odds = new Map((payload.odds ?? []).map((o) => [o.id, o]));
  const [h, a] = homeAwayIds(snap.event, [snap.market], odds);
  const name = (id: number) => String(payload.competitors?.find((c) => c.id === id)?.name ?? '').trim();
  return {
    id: snap.event.id,
    name: snap.event.name.replace(/\s+/g, ' ').trim(),
    league: payload.champs?.find((c) => c.id === snap.event.champId)?.name ?? '',
    category: payload.categories?.find((c) => c.id === snap.event.catId)?.name ?? '',
    sportId: snap.event.sportId,
    startMs: Date.parse(snap.event.startDate),
    isLive: 'liveTime' in snap.event && !!snap.event.liveTime,
    home: name(h),
    away: name(a),
    confidence: 1,
  };
}

function resolvedEvent(ev: EventInfo): ResolvedEvent {
  return { id: ev.id, name: ev.name, league: ev.league, category: ev.category, sportId: ev.sportId, startTime: new Date(ev.startMs).toISOString(), isLive: ev.isLive, home: ev.home, away: ev.away, confidence: +ev.confidence.toFixed(3) };
}

function resolvedView(w: LegWork): ResolvedBet {
  const m = w.match!;
  const snap = w.snap ?? { odd: m.odd, market: { id: m.market.id, typeId: m.market.typeId, name: m.market.name } };
  return {
    event: resolvedEvent(w.ev!),
    market: { id: snap.market.id, typeId: snap.market.typeId, name: snap.market.name, period: w.leg.market.period, kind: w.leg.market.kind, line: m.line },
    selection: { oddId: snap.odd.id, name: snap.odd.name.replace(/\s+/g, ' ').trim(), side: m.side, priceDecimal: snap.odd.price, priceAmerican: decimalToAmericanDisplay(snap.odd.price), oddStatus: snap.odd.oddStatus, ...(m.player ? { player: m.player } : {}) },
    tip: w.tipPrice !== undefined ? { priceDecimal: +w.tipPrice.toFixed(4), deltaPct: +(((snap.odd.price - w.tipPrice) / w.tipPrice) * 100).toFixed(2) } : undefined,
    source: { event: w.eventSource ?? 'index', market: m.source },
  };
}

/** Rebuild a normalized list payload from an indexed event (same shape as GetEventsByOdds). */
function indexPayload(e: IndexedEvent): AListResponse {
  return {
    events: [e.raw.event],
    markets: e.markets,
    odds: [...e.odds.values()],
    sports: e.raw.sport ? [e.raw.sport] : [],
    categories: e.raw.category ? [e.raw.category] : [],
    champs: e.raw.championship ? [e.raw.championship] : [],
    competitors: e.raw.competitors,
  };
}

/** Run a synchronous step and attribute any error to `stage`. */
function inStage<T>(stage: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw toEngineError(e, stage);
  }
}

/** BetResult (v2) → PrepareResult (v1, first leg). UNAVAILABLE maps to FAILED (v1 has no such status). */
export function toV1Result(r: BetResult): PrepareResult {
  const leg0 = r.legs[0];
  const out: PrepareResult = {
    requestId: r.requestId,
    status: r.status === 'UNAVAILABLE' ? 'FAILED' : r.status,
    error: r.error ? { code: r.error.code, message: r.error.message, stage: r.error.stage, retryable: r.error.retryable, details: r.error.details } : undefined,
    warnings: r.warnings,
    resolved: leg0?.resolved,
    betslip: r.betslip,
    timings: r.timings,
    attempts: r.attempts,
    finishedAt: r.finishedAt,
  };
  return out;
}
