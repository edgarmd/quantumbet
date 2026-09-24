import { AltenarClient } from '../altenar/client.js';
import { OddStatus, SPORT_IDS } from '../altenar/enums.js';
import { decimalToAmericanDisplay, toDecimal } from '../altenar/odds.js';
import { validateSlip } from '../betslip/betslip-validator.js';
import type { BetslipDriver, InPagePrepareResult, SlipState } from '../betslip/driver.js';
import type { AListResponse } from '../altenar/types.js';
import { buildSnapshot, type Snapshot } from '../betslip/selection-builder.js';
import { BrowserSession } from '../browser/session.js';
import { PlaywrightBetslipDriver } from '../browser/playwright-driver.js';
import { EventIndex, homeAwayIds, type IndexedEvent } from '../catalog/event-index.js';
import { IndexRefresher } from '../catalog/index-refresher.js';
import { loadConfig, type EngineConfig } from '../config/config.js';
import { parseBetRequest, type BetRequest } from '../model/bet.js';
import type { BetslipMethod, BetslipView, PrepareResult, ResolvedBet, Warning } from '../model/result.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { MetricsSink } from '../observability/metrics.js';
import { Trace } from '../observability/trace.js';
import { EventResolver, type Orientation } from '../resolver/event-resolver.js';
import { MarketResolver, parseLine, type SelectionMatch } from '../resolver/market-resolver.js';
import { marketSpec } from '../resolver/market-catalog.js';
import { EngineError, toEngineError } from './errors.js';
import { evaluatePrice } from './price-policy.js';

export interface EngineDeps {
  client?: AltenarClient;
  index?: EventIndex;
  refresher?: Pick<IndexRefresher, 'warmUp' | 'start' | 'stop' | 'ingestChamp'>;
  /** Inject a driver (tests). When absent, a real headed browser session is created on start(). */
  driver?: BetslipDriver;
  logger?: Logger;
  metrics?: MetricsSink;
  /** Clock override (tests with recorded fixtures). */
  now?: () => number;
}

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

const BROWSER_STAGES = /^(preflight|betslip)/;

/**
 * Playdoit Automation Engine: BetRequest → resolved selection → prepared (never confirmed) betslip.
 * One bet at a time (FIFO), because the betslip is a single shared resource.
 */
export class PlaydoitEngine {
  readonly cfg: EngineConfig;
  readonly log: Logger;
  readonly client: AltenarClient;
  readonly index: EventIndex;
  readonly refresher: Pick<IndexRefresher, 'warmUp' | 'start' | 'stop' | 'ingestChamp'>;
  readonly eventResolver: EventResolver;
  readonly marketResolver: MarketResolver;
  readonly metrics: MetricsSink;
  session?: BrowserSession;
  private driver?: BetslipDriver;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private started = false;

  constructor(cfg: EngineConfig = loadConfig(), deps: EngineDeps = {}) {
    this.cfg = cfg;
    this.log = deps.logger ?? createLogger({ level: cfg.logLevel, dir: cfg.logDir });
    this.client = deps.client ?? new AltenarClient({ ...cfg.api });
    this.index = deps.index ?? new EventIndex();
    this.refresher =
      deps.refresher ??
      new IndexRefresher(this.client, this.index, { ...cfg.index }, this.log);
    this.eventResolver = new EventResolver(this.index, this.client, this.refresher, { ...cfg.resolver, now: deps.now });
    this.marketResolver = new MarketResolver(this.client);
    this.metrics = deps.metrics ?? new MetricsSink(cfg.logDir);
    this.driver = deps.driver;
  }

  /** Warm the index and open the browser in parallel. */
  async start(opts: { browser?: boolean; index?: boolean } = {}): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    if (opts.index !== false) tasks.push(this.refresher.warmUp().then(() => this.refresher.start()));
    if (opts.browser !== false && !this.driver) {
      this.session = new BrowserSession(this.cfg, this.log);
      tasks.push(this.session.start().then(() => { this.driver = new PlaywrightBetslipDriver(this.session!); }));
    }
    await Promise.all(tasks);
    if (this.cfg.warmBetslip && this.driver && opts.browser !== false) await this.warmBetslip().catch((e) => this.log.warn('betslip warm-up skipped', { error: String(e) }));
    this.started = true;
    this.log.info('engine started', { events: this.index.size, browser: !!this.driver, blockPlacement: this.cfg.blockPlacement });
  }

  async stop(): Promise<void> {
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

  /**
   * Enqueue a bet. The caller receives the result as soon as it is final (READY/FAILED/REJECTED or
   * TIMEOUT), but the queue only moves on once the run has really stopped touching the betslip.
   */
  prepare(input: unknown): Promise<PrepareResult> {
    this.pending++;
    const job = this.queue.then(() => this.runWithTimeout(input));
    this.queue = job.then((j) => j.settled).catch(() => {});
    return job.then((j) => j.result).finally(() => { this.pending--; });
  }

  /** Goes through the queue, so it never empties the slip in the middle of a preparation. */
  clearBetslip(): Promise<SlipState> {
    const job = this.queue.then(() => this.requireDriver().clear());
    this.queue = job.catch(() => {});
    return job;
  }

  async health() {
    const page = this.driver ? await this.driver.health().catch((e) => ({ error: String(e) })) : null;
    return { started: this.started, queue: this.pending, index: { events: this.index.size, lastRefreshAt: this.index.lastRefreshAt ? new Date(this.index.lastRefreshAt).toISOString() : null }, page, blockPlacement: this.cfg.blockPlacement };
  }

  private requireDriver(): BetslipDriver {
    if (!this.driver) throw new EngineError('ENGINE_NOT_READY', 'browser not started (call engine.start())');
    return this.driver;
  }

  private async runWithTimeout(input: unknown): Promise<{ result: PrepareResult; settled: Promise<unknown> }> {
    let timer: NodeJS.Timeout | undefined;
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `anon-${Date.now()}`;
    const trace = new Trace(requestId, this.log);
    const runP = this.run(input, trace);
    const timeoutP = new Promise<PrepareResult>((resolve) => {
      timer = setTimeout(() => {
        // the run stops at its next checkpoint and clears anything it put in the slip
        trace.cancelled = true;
        resolve(this.finish(trace, undefined, new EngineError('TIMEOUT', `prepare exceeded ${this.cfg.prepareTimeoutMs} ms`, { stage: trace.current }), [], undefined, undefined));
      }, this.cfg.prepareTimeoutMs);
    });
    const result = await Promise.race([runP, timeoutP]);
    clearTimeout(timer);
    return { result, settled: runP.catch(() => undefined) };
  }

  /** Safe point: abort a run whose caller was already answered with TIMEOUT. */
  private checkpoint(trace: Trace): void {
    if (trace.cancelled) throw new EngineError('TIMEOUT', 'run cancelled after timeout', { stage: trace.current });
  }

  private async run(input: unknown, trace: Trace): Promise<PrepareResult> {
    const warnings: Warning[] = [];
    let bet: BetRequest | undefined;
    let resolved: ResolvedBet | undefined;
    let betslip: BetslipView | undefined;
    let touchedSlip = false;
    let optimisticAdded: { state: SlipState; method: BetslipMethod } | undefined;
    try {
      trace.current = 'validate';
      const v0 = performance.now();
      try {
        bet = parseBetRequest(input);
      } catch (e) {
        trace.mark(`▶ bet ${trace.id} received`);
        trace.record({ name: 'validate', kind: 'compute', ms: performance.now() - v0, ok: false, note: 'invalid BetRequest' });
        throw e;
      }
      trace.mark(`▶ bet ${bet.requestId} (${bet.sport} · ${bet.market.kind}${bet.market.period !== 'full_game' ? '/' + bet.market.period : ''} · ${bet.selection.side}${bet.selection.line !== undefined ? ' ' + bet.selection.line : ''}${bet.stake ? ' · $' + bet.stake.amount : ''})`);
      trace.record({ name: 'validate', kind: 'compute', ms: performance.now() - v0, ok: true });
      await trace.stage('preflight', 'wait', () => this.preflight(warnings));
      this.checkpoint(trace);

      // ── resolution ──────────────────────────────────────────────────────────
      let ev: EventInfo;
      let sel: SelectionMatch;
      let snap: Snapshot;
      let indexed: IndexedEvent | undefined;
      let eventSource: ResolvedBet['source']['event'];
      if (bet.hints?.oddId) {
        const payload = await trace.stage('snapshot', 'network', () => this.client.eventsByOdds([bet!.hints!.oddId!]));
        snap = inStage('snapshot', () => buildSnapshot(payload, bet!.hints!.oddId!));
        this.assertHintConsistent(bet, snap);
        ev = this.eventInfoFromSnapshot(snap, payload);
        sel = { oddId: snap.odd.id, odd: snap.odd, market: { id: snap.market.id, typeId: snap.market.typeId, name: snap.market.name, sv: snap.market.sv }, side: bet.selection.side, line: bet.selection.line, source: 'hint', warnings: [] };
        eventSource = 'hint';
      } else {
        const match = await trace.stage('resolveEvent', (m) => (m.source === 'index' ? 'compute' : 'network'), () => this.eventResolver.resolve(bet!), (m) => `[${m.source}] ${m.event.name} (${m.event.id}) score=${m.score.toFixed(2)}${m.runnerUp ? ` · 2º ${m.runnerUp.score.toFixed(2)}` : ''}`);
        warnings.push(...match.warnings.map((message) => ({ code: 'EVENT_NOTE', message })));
        this.checkpoint(trace);
        indexed = match.event;
        eventSource = match.source;
        ev = this.eventInfo(match.event, match.score);
        sel = await trace.stage('resolveMarket', (r) => (r.source === 'details' ? 'network' : 'compute'), () => this.marketResolver.resolve(bet!, match.event, match.orientation as Orientation), (r) => `[${r.source}] ${r.market.name} → ${r.odd.name.replace(/\s+/g, ' ')} odd=${r.oddId}`);
        warnings.push(...sel.warnings.map((message) => ({ code: 'SIDE_NOTE', message })));
        this.checkpoint(trace);
        const fetchSnap = () =>
          trace.stage('snapshot', 'network', () => this.client.eventsByOdds([sel.oddId]), (p) => {
            const o = p.odds?.find((x) => x.id === sel.oddId);
            return o ? `price ${o.price} (${decimalToAmericanDisplay(o.price)}) status ${o.oddStatus}` : 'odd missing';
          });
        if (this.cfg.optimisticAdd && sel.source === 'index' && !match.event.partial) {
          // Optimistic: add from index data while the fresh snapshot is in flight; READY only after verification.
          const local = buildSnapshot(indexPayload(match.event), sel.oddId);
          touchedSlip = true;
          const [snapR, addR] = await Promise.allSettled([fetchSnap(), this.addToBetslip(trace, local, ev, bet.stake?.amount, isLineMarket(bet))]);
          // attribute snapshot problems to the snapshot even though the add ran concurrently
          trace.current = 'snapshot';
          if (snapR.status === 'rejected') throw toEngineError(snapR.reason, 'snapshot');
          snap = inStage('snapshot', () => buildSnapshot(snapR.value, sel.oddId));
          this.checkSnapshot(bet, snap); // a suspended odd is SELECTION_SUSPENDED, not an add failure
          if (addR.status === 'rejected') throw addR.reason;
          optimisticAdded = addR.value;
        } else {
          const payload = await fetchSnap();
          snap = inStage('snapshot', () => buildSnapshot(payload, sel.oddId));
        }
      }

      // ── snapshot checks ─────────────────────────────────────────────────────
      this.checkpoint(trace);
      this.checkSnapshot(bet, snap);
      const tipPrice = bet.odds ? toDecimal(bet.odds) : undefined;
      const policy = bet.pricePolicy ?? this.cfg.pricePolicy;
      const decision = await trace.stage('priceCheck', 'compute', () => evaluatePrice(snap.odd.price, tipPrice, policy), (d) => d.reason);
      resolved = {
        event: { id: ev.id, name: ev.name, league: ev.league, category: ev.category, sportId: ev.sportId, startTime: new Date(ev.startMs).toISOString(), isLive: ev.isLive, home: ev.home, away: ev.away, confidence: +ev.confidence.toFixed(3) },
        market: { id: snap.market.id, typeId: snap.market.typeId, name: snap.market.name, period: bet.market.period, line: sel.line },
        selection: { oddId: snap.odd.id, name: snap.odd.name.replace(/\s+/g, ' ').trim(), side: sel.side, priceDecimal: snap.odd.price, priceAmerican: decimalToAmericanDisplay(snap.odd.price), oddStatus: snap.odd.oddStatus },
        tip: tipPrice !== undefined ? { priceDecimal: +tipPrice.toFixed(4), deltaPct: +(decision.deltaPct ?? 0).toFixed(2) } : undefined,
        source: { event: eventSource, market: sel.source },
      };
      if (!decision.accept) throw new EngineError('ODDS_CHANGED', decision.reason, { stage: 'priceCheck', retryable: true, details: { current: snap.odd.price, tip: tipPrice, policy } });
      if (decision.changed) warnings.push({ code: 'ODDS_CHANGED', message: decision.reason });

      // ── betslip ─────────────────────────────────────────────────────────────
      touchedSlip = true;
      const added = optimisticAdded ?? (await this.addToBetslip(trace, snap, ev, bet.stake?.amount, isLineMarket(bet)));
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
      const inSlip = added.state.selections.find((x) => x.oddId === snap.odd.id);
      if (optimisticAdded && inSlip && Math.abs(inSlip.price - snap.odd.price) > 1e-9) {
        warnings.push({ code: 'BETSLIP_PRICE_REFRESHING', message: `slip shows ${inSlip.price} (index), fresh price ${snap.odd.price}; the SDK refreshes it via GetOddsStates` });
      }
      const v = await trace.stage('betslip.validate', 'compute', () =>
        validateSlip(added.state, {
          oddId: snap.odd.id,
          marketTypeId: snap.market.typeId,
          sv: snap.market.sv,
          stake: bet!.stake?.amount,
          tipPrice,
          // in optimistic mode the price decision was already taken on the fresh snapshot
          pricePolicy: optimisticAdded ? { mode: 'any' } : policy,
          requireLogin: this.cfg.requireLogin,
          requireExpanded: this.cfg.expandBetslip,
        }),
        (r) => (r.ok ? 'OK' : r.errors.map((e) => e.code).join(',')),
      );
      warnings.push(...v.warnings);
      if (!v.ok) {
        const first = v.errors[0]!;
        throw new EngineError(first.code, first.message, { stage: 'betslip.validate', retryable: first.retryable, details: { all: v.errors.map((e) => e.toJSON()), state: added.state } });
      }
      this.checkpoint(trace);
      return this.finish(trace, bet, undefined, warnings, resolved, betslip);
    } catch (e) {
      const err = toEngineError(e, trace.current);
      if (trace.cancelled) {
        // the caller already got TIMEOUT: undo whatever this run put in the slip, record nothing else
        if (touchedSlip && this.driver) await this.driver.clear().catch(() => undefined);
        this.log.warn(`run ${trace.id} stopped after timeout at ${err.stage}${touchedSlip ? ' (betslip cleared)' : ''}`);
        return { requestId: trace.id, status: 'FAILED', error: err.toJSON(), warnings, timings: trace.timings(), attempts: { retries: trace.retries, fallbacks: [...trace.fallbacks] }, finishedAt: new Date().toISOString() };
      }
      if (touchedSlip && this.cfg.clearOnFailure && this.driver) {
        // never leave an unverified / rejected selection visible in the betslip
        await this.driver.clear().then(() => warnings.push({ code: 'BETSLIP_CLEARED', message: 'betslip cleared after failure' })).catch(() => undefined);
      }
      if (BROWSER_STAGES.test(err.stage) && this.driver?.screenshot) {
        const shot = await this.driver.screenshot(`${trace.id}_${err.code}`).catch(() => undefined);
        if (shot) warnings.push({ code: 'SCREENSHOT', message: shot });
      }
      return this.finish(trace, bet, err, warnings, resolved, betslip);
    }
  }

  private finish(trace: Trace, bet: BetRequest | undefined, err: EngineError | undefined, warnings: Warning[], resolved?: ResolvedBet, betslip?: BetslipView): PrepareResult {
    // eslint-disable-next-line no-param-reassign
    const status = !err ? 'READY' : err.code === 'ODDS_CHANGED' ? 'REJECTED' : 'FAILED';
    const seen = new Set<string>();
    warnings = warnings.filter((w) => (w.code === 'SCREENSHOT' || !seen.has(w.code) ? (seen.add(w.code), true) : false));
    const timings = trace.timings(bet?.receivedAt);
    const result: PrepareResult = {
      requestId: bet?.requestId ?? trace.id,
      status,
      error: err ? err.toJSON() : undefined,
      warnings,
      resolved,
      betslip,
      timings,
      attempts: { retries: trace.retries, fallbacks: [...trace.fallbacks] },
      finishedAt: new Date().toISOString(),
    };
    const b = timings.breakdown;
    const tail = `total=${timings.totalMs} ms (network ${b.networkMs} · wait ${b.waitMs} · interaction ${b.interactionMs} · compute ${b.computeMs})${timings.receivedToReadyMs !== undefined ? ` e2e=${timings.receivedToReadyMs} ms` : ''} fallbacks=${trace.fallbacks.length}`;
    trace.mark(status === 'READY' ? `✔ READY ${result.requestId} ${tail}` : `✖ ${status} ${result.requestId} [${err?.code} @ ${err?.stage}] ${err?.message} · ${tail}`);
    for (const w of warnings) if (w.code !== 'SCREENSHOT') this.log.warn(`  ⚠ ${w.code}: ${w.message}`);
    this.metrics.record(result);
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
      if (this.cfg.requireLogin) throw new EngineError('NOT_LOGGED_IN', 'Playdoit session not active — run `npm run login`', { retryable: false });
      warnings.push({ code: 'NOT_LOGGED_IN', message: 'Playdoit session not active (betslip can be prepared, not placed)' });
    }
    if (h.modals.length) warnings.push({ code: 'UNEXPECTED_MODAL', message: h.modals.map((m) => m.text).join(' | ').slice(0, 300) });
  }

  /** An oddId hint must agree with the rest of the request (sport, market kind/period, side). */
  private assertHintConsistent(bet: BetRequest, snap: Snapshot): void {
    if (snap.event.sportId !== SPORT_IDS[bet.sport]) {
      throw new EngineError('WRONG_SELECTION', `hint odd ${snap.odd.id} belongs to sportId ${snap.event.sportId}, not ${bet.sport}`, { stage: 'snapshot', retryable: false });
    }
    const specs =
      bet.market.kind === 'team_total' && !bet.market.team
        ? [marketSpec(bet.sport, 'team_total', bet.market.period, 'home'), marketSpec(bet.sport, 'team_total', bet.market.period, 'away')]
        : [marketSpec(bet.sport, bet.market.kind, bet.market.period, bet.market.team)];
    const ok = specs.some((sp) => !!sp && sp.typeIds.includes(snap.market.typeId) && (!sp.namePattern || sp.namePattern.test(snap.market.name)) && (sp.sides[bet.selection.side] ?? []).includes(snap.odd.typeId));
    if (!ok) {
      throw new EngineError('WRONG_SELECTION', `hint odd ${snap.odd.id} ("${snap.market.name}" / "${snap.odd.name.trim()}") does not match ${bet.market.kind}/${bet.market.period} ${bet.selection.side}`, {
        stage: 'snapshot',
        retryable: false,
        details: { marketTypeId: snap.market.typeId, oddTypeId: snap.odd.typeId },
      });
    }
  }

  private checkSnapshot(bet: BetRequest, snap: Snapshot): void {
    const s = snap.odd.oddStatus;
    if (s === OddStatus.Suspended || s === OddStatus.Disabled) throw new EngineError('SELECTION_SUSPENDED', `${snap.odd.name} suspended (oddStatus ${s})`, { stage: 'snapshot', retryable: true });
    if (s !== OddStatus.Open) throw new EngineError('EVENT_NOT_OPEN', `${snap.odd.name} not open (oddStatus ${s})`, { stage: 'snapshot' });
    const line = bet.selection.line;
    if (line === undefined) return;
    const kind = bet.market.kind === 'handicap' ? 'handicap' : bet.market.kind === 'total' || bet.market.kind === 'team_total' ? 'total' : undefined;
    if (!kind) return;
    const parsed = parseLine(snap.odd.name, kind);
    if (parsed !== undefined && Math.abs(parsed - line) > 1e-6) {
      throw new EngineError('WRONG_SELECTION', `snapshot line ${parsed} ≠ requested ${line}`, { stage: 'snapshot', details: { odd: snap.odd, market: snap.market } });
    }
  }

  /** Fallback ladder: toggleSelections (0 network) → set({oddIds}) → UI click. Each rung validated. */
  private async addToBetslip(trace: Trace, snap: Snapshot, ev: EventInfo, stake: number | undefined, lineMarket: boolean): Promise<{ state: SlipState; method: BetslipMethod }> {
    const d = this.requireDriver();
    const base = { stake, expand: this.cfg.expandBetslip, clear: true, timeoutMs: this.cfg.betslipStepTimeoutMs };
    const rungs: Array<{ method: BetslipMethod; run: () => Promise<InPagePrepareResult> }> = [];
    if (this.cfg.useToggle) rungs.push({ method: 'toggle', run: () => d.prepare({ ...base, selections: [snap.selection] }) });
    rungs.push({ method: 'set_odd_ids', run: () => d.prepare({ ...base, oddIds: [snap.odd.id] }) });
    if (this.cfg.uiFallback && !lineMarket) {
      rungs.push({ method: 'ui', run: () => d.addViaUi({ eventId: ev.id, sportId: ev.sportId, isLive: ev.isLive, marketName: snap.market.name, selectionName: snap.odd.name, stake }) });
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
          const name = `betslip.${st.name}`;
          trace.record({ name, kind, ms: st.ms, ok: r.ok, note: st.name.startsWith('add') ? `[${rung.method}]` : undefined });
        }
        trace.record({ name: 'betslip.roundtrip', kind: 'wait', ms: Math.max(0, total - inPage), ok: true });
        const present = r.state.selections.some((x) => x.oddId === snap.odd.id);
        if (present && !r.ok && r.error === 'STAKE_TIMEOUT' && stake !== undefined) {
          trace.retries++;
          const again = await d.prepare({ skipAdd: true, stake, expand: this.cfg.expandBetslip, clear: false, timeoutMs: this.cfg.betslipStepTimeoutMs });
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
    throw new EngineError('BETSLIP_ADD_FAILED', `could not add odd ${snap.odd.id} to the betslip (${lastError})`, { stage: 'betslip', details: { attempts: trace.fallbacks } });
  }

  private view(state: SlipState, method: BetslipMethod): BetslipView {
    return {
      selections: state.selections.map((s) => ({ oddId: s.oddId, name: String(s.name ?? '').replace(/\s+/g, ' ').trim(), market: s.market, marketTypeId: s.marketTypeId, line: s.sv ?? undefined, event: String(s.event ?? '').replace(/\s+/g, ' ').trim(), eventId: s.eventId, priceDecimal: s.price, oddStatus: s.oddStatus, status: s.status })),
      stake: state.stakes[0] ?? undefined,
      betType: state.betType ?? undefined,
      expanded: state.expanded,
      loggedIn: state.placeButtonText ? !/inici[ae] sesi[oó]n/i.test(state.placeButtonText) : undefined,
      messages: state.messages,
      method,
    };
  }

  private eventInfo(e: IndexedEvent, confidence: number): EventInfo {
    return { id: e.id, name: e.name, league: e.champName, category: e.catName, sportId: e.sportId, startMs: e.startMs, isLive: e.isLive, home: e.home.name, away: e.away.name, confidence };
  }

  private eventInfoFromSnapshot(snap: Snapshot, payload: AListResponse): EventInfo {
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
}

const isLineMarket = (bet: BetRequest) => bet.market.kind === 'total' || bet.market.kind === 'team_total' || bet.market.kind === 'handicap';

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
