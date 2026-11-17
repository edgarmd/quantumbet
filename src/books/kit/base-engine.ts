/**
 * BaseBookEngine — everything a DRAFT-only book engine shares, extracted from the 1xBet engine so a new book is a
 * feed + a converter, not a third copy of the engine (docs/archivo/plan/02-plan-1xbet-betway-draftea.md §3–§4).
 *
 * Provided here: the per-sport index with TTL, in-flight de-duplication, background refresh (light between full
 * crawls), event/market resolution with Playdoit's EventResolver and MarketResolver (unchanged, over the book's data
 * converted to Altenar shapes), leg statuses, error mapping, `BetResult` assembly and the "no dryRun → fail
 * explicitly" guard. A book supplies: `loadSport`, `detailsFor`, `refOf`, `linkFor`.
 */
import { EventEmitter } from 'node:events';
import { SPORT_IDS } from '../../altenar/enums.js';
import { decimalToAmericanDisplay } from '../../altenar/odds.js';
import type { AltenarClient } from '../../altenar/client.js';
import type { AEventDetails } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import { loadConfig } from '../../config/config.js';
import { EngineError, toEngineError } from '../../engine/errors.js';
import { combinedView } from '../../engine/parlay.js';
import { parseAnyBet, type Bet, type Leg } from '../../model/bet.js';
import type { SportKey } from '../../model/market.js';
import type { AvailabilityReport, BetResult, LegOutcome } from '../../model/result.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { EventResolver } from '../../resolver/event-resolver.js';
import { MarketResolver } from '../../resolver/market-resolver.js';
import type { BookEngine, BookId, PrepareOpts } from '../types.js';

/** Hasta qué antigüedad una lista vencida se sirve al momento mientras se recarga por detrás. */
const STALE_OK_MS = 2 * 3_600_000;

export interface BaseEngineOptions {
  /** Events indexed ahead of now. */
  windowHours?: number;
  /** An index older than this is refreshed before resolving (blocking). */
  maxIndexAgeMs?: number;
  /** Background refresh period once a sport has been used (0 = off). */
  refreshMs?: number;
  /** Every `fullRefreshMs` all groups are re-crawled; in between only the groups that had events in the window. */
  fullRefreshMs?: number;
  /** Sports indexed by start() before any pick arrives. */
  warmSports?: SportKey[];
  /** How long one event's odds are reused (several legs/picks of the same match). */
  detailsTtlMs?: number;
  now?: () => number;
}

/** What the subclass declares about its book. */
export interface BookSpec {
  id: BookId;
  /** Sports the book can resolve. */
  sports: readonly SportKey[];
  /** The book's own sport id, reported in `LegOutcome.event.sportId`. */
  sportId(sport: SportKey): number;
  /** Property of the `LegOutcome` that carries `{ ref, url }` (e.g. `onexbet`). */
  infoField: string;
  /** Text for `health()`. */
  mode: string;
}

export interface LoadContext {
  t0: number;
  /** false = light refresh: crawl only `activeGroups`. */
  full: boolean;
  activeGroups?: ReadonlySet<number>;
  windowEndMs: number;
}

export interface LoadedSport<TRaw> {
  events: IndexedEvent[];
  /** The book's raw event per indexed id (for links and details). */
  raw: Map<number, TRaw>;
  /** Groups (leagues) that had events in the window. */
  activeGroups: Set<number>;
}

interface SportIndex<TRaw> extends LoadedSport<TRaw> {
  at: number;
  fullAt: number;
}

export abstract class BaseBookEngine<TRaw, TRef> implements BookEngine {
  readonly events = new EventEmitter();
  protected readonly opts: Required<Omit<BaseEngineOptions, 'now'>> & { now: () => number };
  private readonly index = new Map<SportKey, SportIndex<TRaw>>();
  private readonly loading = new Map<SportKey, Promise<SportIndex<TRaw>>>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly eventResolver: EventResolver;
  private readonly marketResolver: MarketResolver;

  constructor(protected readonly spec: BookSpec, opts: BaseEngineOptions = {}, protected readonly log: Logger = silentLogger) {
    this.opts = {
      windowHours: opts.windowHours ?? 72,
      maxIndexAgeMs: opts.maxIndexAgeMs ?? 30 * 60_000,
      refreshMs: opts.refreshMs ?? 20 * 60_000,
      fullRefreshMs: opts.fullRefreshMs ?? 3 * 3600_000,
      warmSports: opts.warmSports ?? [...spec.sports],
      detailsTtlMs: opts.detailsTtlMs ?? 5000,
      now: opts.now ?? Date.now,
    };
    const altenarLike = {
      eventDetails: (id: number) => this.details(id),
      searchEvents: async () => ({ events: [], competitors: [] }),
    } as unknown as AltenarClient;
    const byAltenarSport = new Map<number, SportKey>(spec.sports.map((k) => [SPORT_IDS[k], k]));
    const indexLike = {
      bySport: (altenarSportId: number) => this.index.get(byAltenarSport.get(altenarSportId)!)?.events ?? [],
      get: (id: number) => this.findEvent(id)?.event,
    };
    this.eventResolver = new EventResolver(indexLike as never, altenarLike, undefined, { ...loadConfig().resolver, now: this.opts.now });
    this.marketResolver = new MarketResolver(altenarLike, { detailsTtlMs: this.opts.detailsTtlMs });
  }

  // ── what a book provides ─────────────────────────────────────────────────────
  protected abstract loadSport(sport: SportKey, ctx: LoadContext): Promise<LoadedSport<TRaw>>;
  protected abstract detailsFor(ev: IndexedEvent, raw: TRaw, sport: SportKey): Promise<AEventDetails>;
  protected abstract refOf(details: AEventDetails, oddId: number): TRef | undefined;
  protected abstract linkFor(sport: SportKey, raw: TRaw): string;

  // ── lifecycle ────────────────────────────────────────────────────────────────
  /** Pre-warms the index in the background (never throws, never blocks a pick). */
  async start(): Promise<void> {
    for (const s of this.opts.warmSports) void this.ensure(s).catch((e) => this.log.warn(`[${this.spec.id}] index ${s} failed: ${e instanceof Error ? e.message : e}`));
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }

  async health(): Promise<Record<string, unknown>> {
    return { book: this.spec.id, mode: this.spec.mode, index: Object.fromEntries([...this.index].map(([k, v]) => [k, { events: v.events.length, ageS: Math.round((this.opts.now() - v.at) / 1000) }])) };
  }

  // ── index ────────────────────────────────────────────────────────────────────
  private findEvent(id: number): { sport: SportKey; event: IndexedEvent; raw: TRaw } | undefined {
    for (const [sport, v] of this.index) {
      const raw = v.raw.get(id);
      if (raw !== undefined) return { sport, event: v.events.find((e) => e.id === id)!, raw };
    }
    return undefined;
  }

  /** Index of one sport: reused while fresh, loaded once in flight, refreshed in the background after first use. */
  async ensure(sport: SportKey): Promise<SportIndex<TRaw>> {
    const cur = this.index.get(sport);
    const age = cur ? this.opts.now() - cur.at : Infinity;
    if (cur && age < this.opts.maxIndexAgeMs) return cur;
    // lista vencida pero reciente (p. ej. tras dormir la Mac): se usa YA y se recarga por detrás — un pick nunca espera los
    // 25–48 s de una recarga completa de Novibet (visto 2026-11-17)
    if (cur && cur.events.length && age < STALE_OK_MS) {
      if (!this.loading.has(sport)) {
        const bg = this.load(sport).finally(() => this.loading.delete(sport));
        this.loading.set(sport, bg);
        bg.catch((e) => this.log.warn(`[${this.spec.id}] refresh ${sport} failed: ${e instanceof Error ? e.message : e}`));
      }
      return cur;
    }
    const inflight = this.loading.get(sport);
    if (inflight) return inflight;
    const p = this.load(sport).finally(() => this.loading.delete(sport));
    this.loading.set(sport, p);
    const idx = await p;
    if (!cur && this.opts.refreshMs > 0) {
      const t = setInterval(() => void this.load(sport).catch((e) => this.log.warn(`[${this.spec.id}] refresh ${sport} failed: ${e instanceof Error ? e.message : e}`)), this.opts.refreshMs);
      t.unref();
      this.timers.push(t);
    }
    return idx;
  }

  private async load(sport: SportKey): Promise<SportIndex<TRaw>> {
    const t0 = this.opts.now();
    const prev = this.index.get(sport);
    const full = !prev || t0 - prev.fullAt >= this.opts.fullRefreshMs;
    const loaded = await this.loadSport(sport, { t0, full, activeGroups: full ? undefined : prev!.activeGroups, windowEndMs: t0 + this.opts.windowHours * 3600_000 });
    const idx: SportIndex<TRaw> = { ...loaded, at: this.opts.now(), fullAt: full ? this.opts.now() : prev!.fullAt };
    this.index.set(sport, idx);
    this.log.info(`[${this.spec.id}] index ${sport}${full ? '' : ' (ligera)'}: ${loaded.events.length} events (${this.opts.windowHours} h) in ${this.opts.now() - t0} ms`);
    return idx;
  }

  private async details(id: number): Promise<AEventDetails> {
    const f = this.findEvent(id);
    if (!f) throw new EngineError('EVENT_NOT_FOUND', `${this.spec.id}: event ${id} not indexed`, { stage: `${this.spec.id}.details` });
    return this.detailsFor(f.event, f.raw, f.sport);
  }

  // ── resolution ───────────────────────────────────────────────────────────────
  prepareBet(input: unknown, opts: PrepareOpts = {}): Promise<BetResult> {
    return this.run(input, opts);
  }

  private async run(input: unknown, opts: PrepareOpts): Promise<BetResult> {
    const t0 = performance.now();
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `${this.spec.id}-${Date.now()}`;
    let bet: Bet;
    try {
      bet = parseAnyBet(input);
    } catch (e) {
      return this.finish(requestId, 'single', [], t0, toEngineError(e, 'validate'));
    }
    if (!opts.dryRun) {
      // draft only, by design: the book is read-only here and the human places the bet
      return this.finish(requestId, bet.type, [], t0, toEngineError(new Error(`${this.spec.id}: modo borrador, solo lectura de cuotas; la apuesta la colocas tú en la casa`), 'prepare'));
    }
    const legs = await Promise.all(bet.legs.map((leg, i) => this.resolveLeg(leg, i)));
    const prices = legs.map((l) => l.resolved?.selection.priceDecimal);
    const combined = bet.type === 'parlay' && prices.every((p): p is number => p !== undefined) ? combinedView(prices) : undefined;
    return this.finish(requestId, bet.type, legs, t0, undefined, combined);
  }

  private async resolveLeg(leg: Leg, index: number): Promise<LegOutcome> {
    const { id } = this.spec;
    if (!this.spec.sports.includes(leg.sport)) return { index, status: 'UNAVAILABLE', error: { code: 'MARKET_NOT_SUPPORTED', message: `${id}: deporte ${leg.sport} no soportado`, stage: id, retryable: false } };
    try {
      await this.ensure(leg.sport);
      // hints are Playdoit ids: never valid here
      const q = { ...leg, hints: undefined };
      const m = await this.eventResolver.resolve(q);
      const ev = m.event;
      const event = { id: ev.id, name: ev.name, league: ev.champName, category: ev.catName, sportId: this.spec.sportId(leg.sport), startTime: new Date(ev.startMs).toISOString(), isLive: false, home: ev.home.name, away: ev.away.name, confidence: +m.score.toFixed(3) };
      const found = this.findEvent(ev.id);
      const url = found ? this.linkFor(found.sport, found.raw) : '';
      try {
        const s = await this.marketResolver.resolve(q, ev, m.orientation);
        const price = s.odd.price;
        const resolved = {
          event,
          market: { id: s.market.id, typeId: s.market.typeId, name: s.market.name, period: leg.market.period, kind: leg.market.kind, line: s.line },
          selection: { oddId: s.odd.id, name: s.odd.name, side: s.side, priceDecimal: price, priceAmerican: decimalToAmericanDisplay(price), oddStatus: s.odd.oddStatus, ...(s.player ? { player: s.player } : {}) },
          source: { event: m.source, market: s.source },
        };
        if (s.odd.oddStatus !== 0) return { index, status: 'SUSPENDED', event, resolved, error: { code: 'SELECTION_SUSPENDED', message: `${id}: la selección está suspendida`, stage: id, retryable: true } };
        const details = await this.marketResolver.eventDetails(ev);
        const ref = this.refOf(details as AEventDetails, s.odd.id);
        return { index, status: 'RESOLVED', event, resolved, [this.spec.infoField]: { ...(ref ? { ref } : {}), url } } as LegOutcome;
      } catch (e) {
        return this.legError(index, e, event);
      }
    } catch (e) {
      return this.legError(index, e);
    }
  }

  private legError(index: number, e: unknown, event?: LegOutcome['event']): LegOutcome {
    const err = toEngineError(e, `${this.spec.id}.resolve`);
    const availability = (err.details as { availability?: AvailabilityReport } | undefined)?.availability;
    const status: LegOutcome['status'] = err.code === 'EVENT_AMBIGUOUS' ? 'AMBIGUOUS' : availability || err.code === 'MARKET_NOT_SUPPORTED' ? 'UNAVAILABLE' : err.code.startsWith('EVENT') || err.code === 'TEAM_NOT_IN_EVENT' ? 'NOT_FOUND' : 'ERROR';
    return { index, status, ...(event ? { event } : {}), error: err.toJSON(), ...(availability ? { availability } : {}) };
  }

  private finish(requestId: string, type: Bet['type'], legs: LegOutcome[], t0: number, error?: ReturnType<typeof toEngineError>, combined?: BetResult['combined']): BetResult {
    const failedLegs = legs.map((l, i) => (l.status === 'RESOLVED' ? -1 : i)).filter((i) => i >= 0);
    const status: BetResult['status'] = error ? 'FAILED' : !legs.length ? 'FAILED' : failedLegs.length ? 'UNAVAILABLE' : 'READY';
    return {
      requestId,
      type,
      status,
      legs,
      failedLegs,
      ...(combined ? { combined } : {}),
      error: error?.toJSON(),
      warnings: [],
      timings: { totalMs: performance.now() - t0, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } },
      attempts: { retries: 0, fallbacks: [] },
      finishedAt: new Date().toISOString(),
    };
  }
}
