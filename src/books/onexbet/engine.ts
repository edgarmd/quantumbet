/**
 * OneXBetEngine — DRAFT-only resolution over 1xBet México's public line feed (src/books/onexbet/feed.ts): no
 * browser, no session, no login, no cupón. A pick is resolved to an event, a market and a selection with its
 * current price and a link to the event page, so the human can open it and place the bet. Implements the
 * `BookEngine` contract exactly like IvibetEngine; a call without `dryRun` fails explicitly — this engine never
 * places or adds anything anywhere.
 *
 * Matching reuses Playdoit's EventResolver and MarketResolver unchanged over 1xBet data converted to the shapes
 * they read (convert.ts), so "the same pick" means the same thing in every book.
 */
import { EventEmitter } from 'node:events';
import { SPORT_IDS } from '../../altenar/enums.js';
import { decimalToAmericanDisplay } from '../../altenar/odds.js';
import type { AltenarClient } from '../../altenar/client.js';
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
import type { BookEngine, PrepareOpts } from '../types.js';
import { toEventDetails, toIndexedEvent, type OneXBetRef, type OneXDetails } from './convert.js';
import { eventUrl, ONEXBET_SPORT_IDS, OneXBetFeed, type OneXEvent, type OneXLeague, type OneXSportKey } from './feed.js';

/** A resolved 1xBet leg carries the cupón reference of its selection and the event page. */
export interface OneXLegInfo {
  ref?: OneXBetRef;
  url: string;
}
export const onexInfoOf = (r: BetResult): OneXLegInfo[] => r.legs.map((l) => (l as LegOutcome & { onexbet?: OneXLegInfo }).onexbet).filter((x): x is OneXLegInfo => !!x);

export interface OneXBetEngineOptions {
  feed?: OneXBetFeed;
  /** Events indexed ahead of now. */
  windowHours?: number;
  /** An index older than this is refreshed before resolving (blocking). */
  maxIndexAgeMs?: number;
  /** Background refresh period once a sport has been used (0 = off). */
  refreshMs?: number;
  /** Sports indexed by start() before any pick arrives. */
  warmSports?: OneXSportKey[];
  /** How long one event's odds are reused (several legs/picks of the same match). */
  detailsTtlMs?: number;
  /** Every `fullRefreshMs` all leagues are re-crawled; in between only the leagues that had events in the window. */
  fullRefreshMs?: number;
  /** Index only the leagues this accepts (tools / tests). */
  leagueFilter?: (league: OneXLeague) => boolean;
  now?: () => number;
}

interface SportIndex {
  at: number;
  /** When every league was last crawled (light refreshes keep this). */
  fullAt: number;
  events: IndexedEvent[];
  refs: Map<number, OneXEvent>;
  /** Leagues that had at least one event in the window: the only ones a light refresh asks for. */
  activeLeagues: Set<number>;
}

const isOneXSport = (s: SportKey): s is OneXSportKey => s in ONEXBET_SPORT_IDS;

export class OneXBetEngine implements BookEngine {
  readonly id = 'onexbet' as const;
  readonly events = new EventEmitter();
  private readonly feed: OneXBetFeed;
  private readonly opts: Required<Omit<OneXBetEngineOptions, 'feed' | 'now' | 'leagueFilter'>> & { now: () => number; leagueFilter?: (league: OneXLeague) => boolean };
  private readonly index = new Map<OneXSportKey, SportIndex>();
  private readonly loading = new Map<OneXSportKey, Promise<SportIndex>>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly eventResolver: EventResolver;
  private readonly marketResolver: MarketResolver;

  constructor(opts: OneXBetEngineOptions = {}, private readonly log: Logger = silentLogger) {
    this.feed = opts.feed ?? new OneXBetFeed();
    this.opts = {
      windowHours: opts.windowHours ?? 72,
      maxIndexAgeMs: opts.maxIndexAgeMs ?? 30 * 60_000,
      refreshMs: opts.refreshMs ?? 20 * 60_000,
      fullRefreshMs: opts.fullRefreshMs ?? 3 * 3600_000,
      leagueFilter: opts.leagueFilter,
      warmSports: opts.warmSports ?? ['soccer', 'basketball', 'tennis', 'baseball'],
      detailsTtlMs: opts.detailsTtlMs ?? 5000,
      now: opts.now ?? Date.now,
    };
    const altenarLike = {
      eventDetails: (id: number) => this.details(id),
      searchEvents: async () => ({ events: [], competitors: [] }),
    } as unknown as AltenarClient;
    const byAltenarSport = new Map<number, OneXSportKey>((Object.keys(ONEXBET_SPORT_IDS) as OneXSportKey[]).map((k) => [SPORT_IDS[k], k]));
    const indexLike = {
      bySport: (altenarSportId: number) => this.index.get(byAltenarSport.get(altenarSportId)!)?.events ?? [],
      get: (id: number) => this.findEvent(id),
    };
    this.eventResolver = new EventResolver(indexLike as never, altenarLike, undefined, { ...loadConfig().resolver, now: this.opts.now });
    this.marketResolver = new MarketResolver(altenarLike, { detailsTtlMs: this.opts.detailsTtlMs });
  }

  /** Pre-warms the index in the background (never throws, never blocks a pick). */
  async start(): Promise<void> {
    for (const s of this.opts.warmSports) void this.ensure(s).catch((e) => this.log.warn(`[onexbet] index ${s} failed: ${e instanceof Error ? e.message : e}`));
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }

  async health(): Promise<Record<string, unknown>> {
    return { book: 'onexbet', mode: 'borrador (solo lectura de cuotas, REST público)', index: Object.fromEntries([...this.index].map(([k, v]) => [k, { events: v.events.length, ageS: Math.round((this.opts.now() - v.at) / 1000) }])) };
  }

  private findEvent(id: number): IndexedEvent | undefined {
    for (const v of this.index.values()) {
      const e = v.events.find((x) => x.id === id);
      if (e) return e;
    }
    return undefined;
  }

  private sportOf(id: number): OneXSportKey | undefined {
    for (const [k, v] of this.index) if (v.refs.has(id)) return k;
    return undefined;
  }

  /** Index of one sport: reused while fresh, loaded once in flight, refreshed in the background after first use. */
  async ensure(sport: OneXSportKey): Promise<SportIndex> {
    const cur = this.index.get(sport);
    if (cur && this.opts.now() - cur.at < this.opts.maxIndexAgeMs) return cur;
    const inflight = this.loading.get(sport);
    if (inflight) return inflight;
    const p = this.load(sport).finally(() => this.loading.delete(sport));
    this.loading.set(sport, p);
    const idx = await p;
    if (!cur && this.opts.refreshMs > 0) {
      const t = setInterval(() => void this.load(sport).catch((e) => this.log.warn(`[onexbet] refresh ${sport} failed: ${e instanceof Error ? e.message : e}`)), this.opts.refreshMs);
      t.unref();
      this.timers.push(t);
    }
    return idx;
  }

  private async load(sport: OneXSportKey): Promise<SportIndex> {
    const t0 = this.opts.now();
    const prev = this.index.get(sport);
    const full = !prev || t0 - prev.fullAt >= this.opts.fullRefreshMs;
    const all = await this.feed.upcoming(ONEXBET_SPORT_IDS[sport], {
      onError: (l, e) => this.log.warn(`[onexbet] league ${l.id} (${l.name}) skipped: ${e instanceof Error ? e.message : e}`),
      filter: this.opts.leagueFilter,
      ...(full ? {} : { only: prev!.activeLeagues }),
    });
    const limit = t0 + this.opts.windowHours * 3600_000;
    const events: IndexedEvent[] = [];
    const refs = new Map<number, OneXEvent>();
    const activeLeagues = new Set<number>();
    for (const e of all) {
      const ms = e.startTs * 1000;
      if (ms < t0 - 3 * 3600_000 || ms > limit) continue;
      const ie = toIndexedEvent(e, sport, t0);
      if (!ie || refs.has(e.id)) continue;
      events.push(ie);
      refs.set(e.id, e);
      activeLeagues.add(e.liga.id);
    }
    const idx: SportIndex = { at: this.opts.now(), fullAt: full ? this.opts.now() : prev!.fullAt, events, refs, activeLeagues };
    this.index.set(sport, idx);
    this.log.info(`[onexbet] index ${sport}${full ? '' : ' (ligera)'}: ${events.length} events (${this.opts.windowHours} h) in ${this.opts.now() - t0} ms`);
    return idx;
  }

  private async details(id: number): Promise<OneXDetails> {
    const ev = this.findEvent(id);
    const sport = this.sportOf(id);
    if (!ev || !sport) throw new EngineError('EVENT_NOT_FOUND', `onexbet: event ${id} not indexed`, { stage: 'onexbet.details' });
    return toEventDetails(ev, await this.feed.eventMarkets(id), sport);
  }

  prepareBet(input: unknown, opts: PrepareOpts = {}): Promise<BetResult> {
    return this.run(input, opts);
  }

  private async run(input: unknown, opts: PrepareOpts): Promise<BetResult> {
    const t0 = performance.now();
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `onexbet-${Date.now()}`;
    let bet: Bet;
    try {
      bet = parseAnyBet(input);
    } catch (e) {
      return this.finish(requestId, 'single', [], t0, toEngineError(e, 'validate'));
    }
    if (!opts.dryRun) {
      // draft only, by design: 1xBet is read-only here and the human places the bet
      return this.finish(requestId, bet.type, [], t0, toEngineError(new Error('onexbet: modo borrador, solo lectura de cuotas; la apuesta la colocas tú en 1xBet'), 'prepare'));
    }
    const legs = await Promise.all(bet.legs.map((leg, i) => this.resolveLeg(leg, i)));
    const prices = legs.map((l) => l.resolved?.selection.priceDecimal);
    const combined = bet.type === 'parlay' && prices.every((p): p is number => p !== undefined) ? combinedView(prices) : undefined;
    return this.finish(requestId, bet.type, legs, t0, undefined, combined);
  }

  private async resolveLeg(leg: Leg, index: number): Promise<LegOutcome> {
    if (!isOneXSport(leg.sport)) return { index, status: 'UNAVAILABLE', error: { code: 'MARKET_NOT_SUPPORTED', message: `onexbet: deporte ${leg.sport} no soportado`, stage: 'onexbet', retryable: false } };
    try {
      await this.ensure(leg.sport);
      // hints are Playdoit ids: never valid here
      const q = { ...leg, hints: undefined };
      const m = await this.eventResolver.resolve(q);
      const ev = m.event;
      const event = { id: ev.id, name: ev.name, league: ev.champName, category: ev.catName, sportId: ONEXBET_SPORT_IDS[leg.sport], startTime: new Date(ev.startMs).toISOString(), isLive: false, home: ev.home.name, away: ev.away.name, confidence: +m.score.toFixed(3) };
      const raw = this.index.get(leg.sport)?.refs.get(ev.id);
      const url = raw ? eventUrl(leg.sport, raw) : '';
      try {
        const s = await this.marketResolver.resolve(q, ev, m.orientation);
        const price = s.odd.price;
        const resolved = {
          event,
          market: { id: s.market.id, typeId: s.market.typeId, name: s.market.name, period: leg.market.period, kind: leg.market.kind, line: s.line },
          selection: { oddId: s.odd.id, name: s.odd.name, side: s.side, priceDecimal: price, priceAmerican: decimalToAmericanDisplay(price), oddStatus: s.odd.oddStatus, ...(s.player ? { player: s.player } : {}) },
          source: { event: m.source, market: s.source },
        };
        if (s.odd.oddStatus !== 0) return { index, status: 'SUSPENDED', event, resolved, error: { code: 'SELECTION_SUSPENDED', message: 'onexbet: la selección está suspendida', stage: 'onexbet', retryable: true } };
        const details = (await this.marketResolver.eventDetails(ev)) as OneXDetails;
        const ref = details.onexRefs?.[s.odd.id];
        return { index, status: 'RESOLVED', event, resolved, onexbet: { ...(ref ? { ref } : {}), url } } as LegOutcome;
      } catch (e) {
        return this.legError(index, e, event);
      }
    } catch (e) {
      return this.legError(index, e);
    }
  }

  private legError(index: number, e: unknown, event?: LegOutcome['event']): LegOutcome {
    const err = toEngineError(e, 'onexbet.resolve');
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
