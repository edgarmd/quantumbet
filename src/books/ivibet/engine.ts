/**
 * IvibetEngine — F1 only (dryRun resolution, no cupón yet). Implements the minimal `BookEngine`
 * contract (src/books/types.ts) so the future ticket flow can call it the same way as PlaydoitEngine.
 * One request at a time: Brave's profile lock means only one session can be open at once anyway.
 */
import { EventEmitter } from 'node:events';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { parseAnyBet, type Bet } from '../../model/bet.js';
import type { BetResult, LegOutcome } from '../../model/result.js';
import { toEngineError } from '../../engine/errors.js';
import type { BookEngine, PrepareOpts } from '../types.js';
import { loadIvibetConfig, type IvibetConfig } from './config.js';
import { resolveIvibetEventPage, resolveIvibetMarket } from './resolver.js';
import { withIvibetSession } from './session.js';

export class IvibetEngine implements BookEngine {
  readonly id = 'ivibet' as const;
  readonly events = new EventEmitter();
  private readonly cfg: IvibetConfig;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(cfg: Partial<IvibetConfig> = {}, private readonly log: Logger = silentLogger) {
    this.cfg = { ...loadIvibetConfig(), ...cfg };
  }

  async start(): Promise<void> {
    // nothing to warm up: the browser opens on demand, per prepareBet call (see session.ts)
  }

  async stop(): Promise<void> {
    await this.queue.catch(() => undefined);
  }

  async health(): Promise<Record<string, unknown>> {
    return { book: 'ivibet', mode: 'dryRun-only' };
  }

  prepareBet(input: unknown, opts: PrepareOpts = {}): Promise<BetResult> {
    const job = this.queue.then(() => this.run(input, opts));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async run(input: unknown, opts: PrepareOpts): Promise<BetResult> {
    const t0 = performance.now();
    const requestId = (input as { requestId?: string } | null)?.requestId ?? `ivibet-${Date.now()}`;
    let bet: Bet;
    try {
      bet = parseAnyBet(input);
    } catch (e) {
      return this.finish(requestId, 'single', [], toEngineError(e, 'validate'), t0);
    }
    if (!opts.dryRun) {
      // F1 only resolves; preparing a real selection (clicking it) is F3, gated behind identifying
      // each book's real placement endpoint first — see docs/casas-de-apuestas.md §1.1.1 and the plan.
      return this.finish(requestId, bet.type, [], toEngineError(new Error('ivibet: solo dryRun por ahora (F1); el cupón real llega en F3'), 'prepare'), t0);
    }

    try {
      const legs = await withIvibetSession(this.cfg, this.log, async (session) => {
        const page = session.requirePage();
        const out: LegOutcome[] = [];
        // one event page serves every leg that shares it (a same-match parlay leg), but legs usually
        // differ in event too — resolve sequentially, each leg does its own search+navigate.
        for (let i = 0; i < bet.legs.length; i++) {
          const leg = bet.legs[i]!;
          try {
            const evt = await resolveIvibetEventPage(page, leg);
            const outcome = await resolveIvibetMarket(page, leg, { eventId: evt.eventId, eventName: `${evt.homeLabel} vs ${evt.awayLabel}`, homeLabel: evt.homeLabel, awayLabel: evt.awayLabel }, i);
            out.push(outcome);
          } catch (e) {
            out.push({ index: i, status: 'NOT_FOUND', error: toEngineError(e, 'resolve').toJSON() });
          }
        }
        return out;
      });
      return this.finish(requestId, bet.type, legs, undefined, t0);
    } catch (e) {
      return this.finish(requestId, bet.type, [], toEngineError(e, 'ivibet.session'), t0);
    }
  }

  private finish(requestId: string, type: Bet['type'], legs: LegOutcome[], error: ReturnType<typeof toEngineError> | undefined, t0: number): BetResult {
    const failedLegs = legs.map((l, i) => (l.status === 'RESOLVED' ? -1 : i)).filter((i) => i >= 0);
    const status = error ? 'FAILED' : failedLegs.length ? 'UNAVAILABLE' : legs.length ? 'READY' : 'FAILED';
    return {
      requestId,
      type,
      status,
      legs,
      failedLegs,
      error: error?.toJSON(),
      warnings: [],
      timings: { totalMs: performance.now() - t0, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } },
      attempts: { retries: 0, fallbacks: [] },
      finishedAt: new Date().toISOString(),
    };
  }
}
