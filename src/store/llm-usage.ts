/**
 * LLM usage ledger: every model call is recorded (tokens + estimated cost) so the monthly spend can be
 * summed and capped in pesos. Estimates only; the provider's invoice is the source of truth.
 */
import type { Store } from './db.js';
import { localDay, nowIso } from './db.js';

export interface UsageRecord {
  provider: string;
  model: string;
  /** extract | verify | results */
  kind: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  thoughtTokens: number;
  searches?: number;
  costUsd: number;
  costMxn: number;
}

export interface MonthSummary {
  month: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  costUsd: number;
  costMxn: number;
  byKind: Array<{ kind: string; calls: number; costMxn: number }>;
}

export class LlmUsageStore {
  constructor(private readonly store: Store, private readonly timeZone = 'America/Mexico_City') {}

  monthOf(iso: string = nowIso()): string {
    return localDay(iso, this.timeZone).slice(0, 7);
  }

  record(r: UsageRecord, ts: string = nowIso()): void {
    this.store.run(
      `INSERT INTO llm_usage (ts, month, provider, model, kind, input_tokens, output_tokens, cached_tokens, thought_tokens, searches, cost_usd, cost_mxn)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ts, this.monthOf(ts), r.provider, r.model, r.kind, r.inputTokens, r.outputTokens, r.cachedTokens, r.thoughtTokens, r.searches ?? 0, r.costUsd, r.costMxn,
    );
  }

  monthSpentMxn(month: string = this.monthOf()): number {
    return this.store.get<{ t: number | null }>('SELECT SUM(cost_mxn) AS t FROM llm_usage WHERE month = ?', month)?.t ?? 0;
  }

  summary(month: string = this.monthOf()): MonthSummary {
    const t = this.store.get<{ calls: number; i: number | null; o: number | null; s: number | null; usd: number | null; mxn: number | null }>(
      'SELECT COUNT(*) AS calls, SUM(input_tokens) AS i, SUM(output_tokens + thought_tokens) AS o, SUM(searches) AS s, SUM(cost_usd) AS usd, SUM(cost_mxn) AS mxn FROM llm_usage WHERE month = ?', month,
    );
    const byKind = this.store.all<{ kind: string; calls: number; mxn: number }>('SELECT kind, COUNT(*) AS calls, SUM(cost_mxn) AS mxn FROM llm_usage WHERE month = ? GROUP BY kind ORDER BY mxn DESC', month);
    return { month, calls: t?.calls ?? 0, inputTokens: t?.i ?? 0, outputTokens: t?.o ?? 0, searches: t?.s ?? 0, costUsd: t?.usd ?? 0, costMxn: t?.mxn ?? 0, byKind: byKind.map((k) => ({ kind: k.kind, calls: k.calls, costMxn: k.mxn })) };
  }

  /** One-shot flags (budget alerts): returns true the FIRST time `key` is claimed. */
  claimFlag(key: string): boolean {
    const had = this.store.get('SELECT 1 AS x FROM kv_flags WHERE key = ?', key);
    if (had) return false;
    this.store.run('INSERT INTO kv_flags (key, value, updated_at) VALUES (?, ?, ?)', key, '1', nowIso());
    return true;
  }
}
