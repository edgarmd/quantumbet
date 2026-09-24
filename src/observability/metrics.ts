import fs from 'node:fs';
import path from 'node:path';
import type { PrepareResult } from '../model/result.js';

/** Appends one JSON line per prepared bet to logs/bets-YYYY-MM-DD.jsonl and keeps a session summary. */
export class MetricsSink {
  private readonly session: PrepareResult[] = [];

  constructor(private readonly dir: string | null) {
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }

  record(r: PrepareResult): void {
    this.session.push(r);
    if (this.session.length > 1000) this.session.shift();
    if (!this.dir) return;
    const file = path.join(this.dir, `bets-${r.finishedAt.slice(0, 10)}.jsonl`);
    fs.appendFile(file, JSON.stringify(r) + '\n', () => {});
  }

  summary() {
    return summarize(this.session);
  }
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]! * 10) / 10;
};

export function summarize(results: PrepareResult[]) {
  const ready = results.filter((r) => r.status === 'READY');
  const byStage: Record<string, number[]> = {};
  for (const r of ready) for (const [k, v] of Object.entries(r.timings.stages)) (byStage[k] ??= []).push(v);
  const errors: Record<string, number> = {};
  for (const r of results) if (r.error) errors[r.error.code] = (errors[r.error.code] ?? 0) + 1;
  const methods: Record<string, number> = {};
  for (const r of ready) if (r.betslip?.method) methods[r.betslip.method] = (methods[r.betslip.method] ?? 0) + 1;
  const sources: Record<string, number> = {};
  for (const r of ready) if (r.resolved) { const k = `${r.resolved.source.event}/${r.resolved.source.market}`; sources[k] = (sources[k] ?? 0) + 1; }
  const totals = ready.map((r) => r.timings.totalMs);
  const e2e = ready.map((r) => r.timings.receivedToReadyMs).filter((x): x is number => typeof x === 'number');
  return {
    count: results.length,
    ready: ready.length,
    failed: results.filter((r) => r.status === 'FAILED').length,
    rejected: results.filter((r) => r.status === 'REJECTED').length,
    totalMs: { p50: pct(totals, 0.5), p90: pct(totals, 0.9), p99: pct(totals, 0.99), max: totals.length ? Math.max(...totals) : null },
    receivedToReadyMs: { p50: pct(e2e, 0.5), p90: pct(e2e, 0.9) },
    stages: Object.fromEntries(Object.entries(byStage).map(([k, v]) => [k, { p50: pct(v, 0.5), p90: pct(v, 0.9), n: v.length }])),
    errors,
    methods,
    sources,
    retries: results.reduce((a, r) => a + r.attempts.retries, 0),
    fallbacks: results.reduce((a, r) => a + r.attempts.fallbacks.length, 0),
  };
}
