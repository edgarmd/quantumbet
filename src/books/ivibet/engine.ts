/**
 * IvibetEngine — dry-run resolution over Ivibet's public REST feed (src/books/ivibet/feed.ts): no
 * browser, no session, no cupón. Implements the `BookEngine` contract (src/books/types.ts) so the odds
 * comparison and the remote ticket flow call it like PlaydoitEngine.
 *
 * Matching reuses Playdoit's EventResolver and MarketResolver unchanged, over Ivibet data converted to
 * the shapes they read (convert.ts): same team scoring, orientation, women/youth flags, ambiguity
 * margin, catalog and line rules — so "the same pick" means the same thing in both books.
 *
 * The event index (not-started events of the next `windowHours`, per sport) is fetched on first use
 * and refreshed in the background; each pick then costs one GET for its event's odds. Placing in the
 * real cupón (F3) is still not implemented: a non-dryRun call fails explicitly.
 */
import { EventEmitter } from 'node:events';
import { decimalToAmericanDisplay } from '../../altenar/odds.js';
import { SPORT_IDS } from '../../altenar/enums.js';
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
import { IvibetClient } from './client.js';
import { toEventDetails, toIndexedEvent, type IvibetDetails, type IvibetOddRef } from './convert.js';
import { IVIBET_SPORT_IDS, IvibetFeed, type IvibetEvent, type IvibetSportKey } from './feed.js';

/** A resolved Ivibet leg carries the cupón reference of its selection. */
export const ivibetRefsOf = (r: BetResult): IvibetOddRef[] => r.legs.map((l) => (l as LegOutcome & { ivibet?: IvibetOddRef }).ivibet).filter((x): x is IvibetOddRef => !!x);

export interface IvibetEngineOptions {
  feed?: IvibetFeed;
  client?: Pick<IvibetClient, 'getAllMarkets'>;
  /** Events indexed ahead of now. */
  windowHours?: number;
  /** An index older than this is refreshed before resolving (blocking). */
  maxIndexAgeMs?: number;
  /** Background refresh period once a sport has been used (0 = off). */
  refreshMs?: number;
  /** Sports indexed by start() before any pick arrives. */
  warmSports?: IvibetSportKey[];
  /** How long one event's odds are reused (several legs/picks of the same match). */
  detailsTtlMs?: number;
  now?: () => number;
}

interface SportIndex {
  at: number;
  events: IndexedEvent[];
  refs: Map<number, IvibetEvent>;
}

const isIvibetSport = (s: SportKey): s is IvibetSportKey => s in IVIBET_SPORT_IDS;

export class IvibetEngine implements BookEngine {
  readonly id = 'ivibet' as const;
  readonly events = new EventEmitter();
  private readonly feed: IvibetFeed;
  private readonly client: Pick<IvibetClient, 'getAllMarkets'>;
  private readonly opts: Required<Omit<IvibetEngineOptions, 'feed' | 'client' | 'now'>> & { now: () => number };
  private readonly index = new Map<IvibetSportKey, SportIndex>();
  private readonly loading = new Map<IvibetSportKey, Promise<SportIndex>>();
  private readonly timers: NodeJS.Timeout[] = [];
  private marketNames?: Promise<Map<number, string>>;
  private readonly eventResolver: EventResolver;
  private readonly marketResolver: MarketResolver;

  constructor(opts: IvibetEngineOptions = {}, private readonly log: Logger = silentLogger) {
    this.feed = opts.feed ?? new IvibetFeed();
    this.client = opts.client ?? new IvibetClient();
    this.opts = {
      windowHours: opts.windowHours ?? 48,
      maxIndexAgeMs: opts.maxIndexAgeMs ?? 15 * 60_000,
      refreshMs: opts.refreshMs ?? 10 * 60_000,
      warmSports: opts.warmSports ?? ['soccer', 'basketball', 'tennis', 'baseball'],
      detailsTtlMs: opts.detailsTtlMs ?? 5000,
      now: opts.now ?? Date.now,
    };
    // EventResolver/MarketResolver read an index and a feed client; both are served from Ivibet data.
    const altenarLike = {
      eventDetails: (id: number) => this.details(id),
      searchEvents: async () => ({ events: [], competitors: [] }),
    } as unknown as AltenarClient;
    const byAltenarSport = new Map<number, IvibetSportKey>((Object.keys(IVIBET_SPORT_IDS) as IvibetSportKey[]).map((k) => [SPORT_IDS[k], k]));
    const indexLike = {
      bySport: (altenarSportId: number) => this.index.get(byAltenarSport.get(altenarSportId)!)?.events ?? [],
      get: (id: number) => this.findEvent(id),
    };
    this.eventResolver = new EventResolver(indexLike as never, altenarLike, undefined, { ...loadConfig().resolver, now: this.opts.now });
    this.marketResolver = new MarketResolver(altenarLike, { detailsTtlMs: this.opts.detailsTtlMs });
  }

  /** Pre-warms the index in the background (never throws, never blocks a pick). */
  async start(): Promise<void> {
    for (const s of this.opts.warmSports) void this.ensure(s).catch((e) => this.log.warn(`[ivibet] index ${s} failed: ${e instanceof Error ? e.message : e}`));
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }

  async health(): Promise<Record<string, unknown>> {
    return { book: 'ivibet', mode: 'dryRun-only (REST)', index: Object.fromEntries([...this.index].map(([k, v]) => [k, { events: v.events.length, ageS: Math.round((this.opts.now() - v.at) / 1000) }])) };
  }

  private findEvent(id: number): IndexedEvent | undefined {
    for (const v of this.index.values()) {
      const e = v.events.find((x) => x.id === id);
      if (e) return e;
    }
    return undefined;
  }

  private findRef(id: number): IvibetEvent | undefined {
    for (const v of this.index.values()) {
      const r = v.refs.get(id);
      if (r) return r;
    }
    return undefined;
  }

  /** Index of one sport: reused while fresh, loaded once in flight, refreshed in the background after first use. */
  async ensure(sport: IvibetSportKey): Promise<SportIndex> {
    const cur = this.index.get(sport);
    if (cur && this.opts.now() - cur.at < this.opts.maxIndexAgeMs) return cur;
    const inflight = this.loading.get(sport);
    if (inflight) return inflight;
    const p = this.load(sport).finally(() => this.loading.delete(sport));
    this.loading.set(sport, p);
    const idx = await p;
    if (!cur && this.opts.refreshMs > 0) {
      const t = setInterval(() => void this.load(sport).catch((e) => this.log.warn(`[ivibet] refresh ${sport} failed: ${e instanceof Error ? e.message : e}`)), this.opts.refreshMs);
      t.unref();
      this.timers.push(t);
    }
    return idx;
  }

  private async load(sport: IvibetSportKey): Promise<SportIndex> {
    const t0 = this.opts.now();
    const page = await this.feed.upcoming(sport, t0, t0 + this.opts.windowHours * 3600_000);
    const names = { competitors: new Map(page.competitors.map((c) => [c.id, c])), leagues: new Map(page.leagues.map((l) => [l.id, l])), categories: new Map(page.categories.map((c) => [c.id, c])) };
    const events: IndexedEvent[] = [];
    const refs = new Map<number, IvibetEvent>();
    for (const e of page.items) {
      const ie = toIndexedEvent(e, sport, names, t0);
      if (!ie || refs.has(e.id)) continue;
      events.push(ie);
      refs.set(e.id, e);
    }
    const idx = { at: this.opts.now(), events, refs };
    this.index.set(sport, idx);
    this.log.info(`[ivibet] index ${sport}: ${events.length} events (${this.opts.windowHours} h) in ${this.opts.now() - t0} ms`);
    return idx;
  }

  private names(): Promise<Map<number, string>> {
    this.marketNames ??= this.client
      .getAllMarkets()
      .then((ms) => new Map(ms.map((m) => [m.id, m.name])))
      .catch((e) => {
        this.log.warn(`[ivibet] market names unavailable: ${e instanceof Error ? e.message : e}`);
        this.marketNames = undefined; // retry next time
        return new Map<number, string>();
      });
    return this.marketNames;
  }

  private async details(id: number) {
    const ev = this.findEvent(id);
    const ref = this.findRef(id);
    if (!ev || !ref) throw new EngineError('EVENT_NOT_FOUND', `ivibet: event ${id} not indexed`, { stage: 'ivibet.details' });
    const [{ markets }, names] = await Promise.all([this.feed.eventOdds(ref), this.names()]);
    const sport = (Object.keys(IVIBET_SPORT_IDS) as IvibetSportKey[]).find((k) => SPORT_IDS[k] === ev.sportId);
    return toEventDetails(ev, markets, names, sport);
  }

  prepareBet(input: unknown, opts: PrepareOpts = {}): Promise<BetResult> {
    return this.run(input, opts);
  }

  private async run(input: unknown, opts: PrepareOpts): Promise<BetResult> {
    const t0 = performance.now();
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `ivibet-${Date.now()}`;
    let bet: Bet;
    try {
      bet = parseAnyBet(input);
    } catch (e) {
      return this.finish(requestId, 'single', [], t0, toEngineError(e, 'validate'));
    }
    if (!opts.dryRun) {
      // only resolution exists; adding to Ivibet's real cupón (F3) needs its placement endpoint
      // identified and blocked first — see docs/casas-de-apuestas.md
      return this.finish(requestId, bet.type, [], t0, toEngineError(new Error('ivibet: solo lectura de cuotas por ahora; el cupón automático aún no está activado'), 'prepare'));
    }
    const legs = await Promise.all(bet.legs.map((leg, i) => this.resolveLeg(leg, i)));
    const prices = legs.map((l) => l.resolved?.selection.priceDecimal);
    const combined = bet.type === 'parlay' && prices.every((p): p is number => p !== undefined) ? combinedView(prices) : undefined;
    return this.finish(requestId, bet.type, legs, t0, undefined, combined);
  }

  private async resolveLeg(leg: Leg, index: number): Promise<LegOutcome> {
    if (!isIvibetSport(leg.sport)) return { index, status: 'UNAVAILABLE', error: { code: 'MARKET_NOT_SUPPORTED', message: `ivibet: deporte ${leg.sport} no soportado`, stage: 'ivibet', retryable: false } };
    try {
      await this.ensure(leg.sport);
      // hints are Playdoit ids: never valid here
      const q = { ...leg, hints: undefined };
      const m = await this.eventResolver.resolve(q);
      const ev = m.event;
      const event = { id: ev.id, name: ev.name, league: ev.champName, category: ev.catName, sportId: IVIBET_SPORT_IDS[leg.sport], startTime: new Date(ev.startMs).toISOString(), isLive: false, home: ev.home.name, away: ev.away.name, confidence: +m.score.toFixed(3) };
      try {
        const s = await this.marketResolver.resolve(q, ev, m.orientation);
        const price = s.odd.price;
        const resolved = {
          event,
          market: { id: s.market.id, typeId: s.market.typeId, name: s.market.name, period: leg.market.period, kind: leg.market.kind, line: s.line },
          selection: { oddId: s.odd.id, name: s.odd.name, side: s.side, priceDecimal: price, priceAmerican: decimalToAmericanDisplay(price), oddStatus: s.odd.oddStatus, ...(s.player ? { player: s.player } : {}) },
          source: { event: m.source, market: s.source },
        };
        if (s.odd.oddStatus !== 0) return { index, status: 'SUSPENDED', event, resolved, error: { code: 'SELECTION_SUSPENDED', message: 'ivibet: la selección está suspendida', stage: 'ivibet', retryable: true } };
        // what Ivibet's cupón needs to add exactly this selection (src/books/ivibet/slip.ts)
        const details = (await this.marketResolver.eventDetails(ev)) as IvibetDetails;
        const ref = details.ivibetRefs?.[s.odd.id];
        return { index, status: 'RESOLVED', event, resolved, ...(ref ? { ivibet: ref } : {}) } as LegOutcome;
      } catch (e) {
        return this.legError(index, e, event);
      }
    } catch (e) {
      return this.legError(index, e);
    }
  }

  private legError(index: number, e: unknown, event?: LegOutcome['event']): LegOutcome {
    const err = toEngineError(e, 'ivibet.resolve');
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
