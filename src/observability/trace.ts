import { clock, type Logger, silentLogger } from './logger.js';
import type { Timings } from '../model/result.js';

export type TimeKind = 'network' | 'wait' | 'interaction' | 'compute';

export interface StageRecord {
  name: string;
  kind: TimeKind;
  ms: number;
  ok: boolean;
  note?: string;
}

/**
 * Per-bet timing trace. Stages are measured with performance.now() and classified by kind so the
 * final report can split total latency into network / wait / interaction / compute.
 */
export class Trace {
  readonly id: string;
  readonly startedAt = new Date();
  private readonly t0 = performance.now();
  private readonly records: StageRecord[] = [];
  retries = 0;
  readonly fallbacks: string[] = [];
  /** Name of the stage currently running (used to attribute errors). */
  current = 'init';
  /** Set when the caller was already answered with TIMEOUT: the run must stop and clean up. */
  cancelled = false;

  constructor(id: string, private readonly log: Logger = silentLogger) {
    this.id = id;
  }

  elapsed(): number {
    return performance.now() - this.t0;
  }

  mark(text: string): void {
    this.log.line(`[${clock()}] ${text}`);
  }

  /** Measure an async stage. `note` may be a string or a function of the result. */
  async stage<T>(name: string, kind: TimeKind | ((r: T) => TimeKind), fn: () => Promise<T> | T, note?: string | ((r: T) => string | undefined)): Promise<T> {
    const s = performance.now();
    this.current = name;
    try {
      const r = await fn();
      this.record({ name, kind: typeof kind === 'function' ? kind(r) : kind, ms: performance.now() - s, ok: true, note: typeof note === 'function' ? note(r) : note });
      return r;
    } catch (e) {
      this.record({ name, kind: typeof kind === 'function' ? 'network' : kind, ms: performance.now() - s, ok: false, note: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  /** Record externally measured sub-steps (e.g. timings returned from inside the page). */
  record(r: StageRecord): void {
    this.records.push(r);
    const ms = r.ms < 10 ? r.ms.toFixed(1) : r.ms.toFixed(0);
    this.log.line(`[${clock()}]   ${(r.ok ? '' : '✖ ') + r.name.padEnd(28)} ${ms.padStart(7)} ms${r.note ? '   ' + r.note : ''}`);
  }

  stages(): StageRecord[] {
    return [...this.records];
  }

  timings(receivedAt?: string): Timings {
    const stages: Record<string, number> = {};
    const breakdown = { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 };
    for (const r of this.records) {
      stages[r.name] = round((stages[r.name] ?? 0) + r.ms);
      breakdown[`${r.kind}Ms` as keyof typeof breakdown] += r.ms;
    }
    for (const k of Object.keys(breakdown) as Array<keyof typeof breakdown>) breakdown[k] = round(breakdown[k]);
    const totalMs = round(this.elapsed());
    const t: Timings = { totalMs, stages, breakdown };
    if (receivedAt) {
      const rec = Date.parse(receivedAt);
      if (!Number.isNaN(rec)) t.receivedToReadyMs = Math.max(0, Date.now() - rec);
    }
    return t;
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
