import type { Store } from './db.js';
import { nowIso } from './db.js';
import { phraseKey } from '../markets/text.js';

export type AliasScope = 'market' | 'selection' | 'team' | 'player' | 'league';
export type AliasStatus = 'unknown' | 'suggested' | 'validated' | 'rejected';
export type AliasSource = 'seed' | 'llm' | 'fuzzy' | 'manual' | 'resolution';

export interface AliasRow {
  id: number;
  scope: AliasScope;
  sport: string;
  phrase: string;
  phrase_norm: string;
  target: Record<string, unknown>;
  status: AliasStatus;
  source: AliasSource;
  hits: number;
  first_seen: string;
  last_seen: string;
  example_bet_id: string | null;
  note: string | null;
}

/**
 * Known equivalences between tipster wording and canonical values.
 *
 *   unknown   — phrase seen, nobody knows what it means
 *   suggested — the system has a guess (LLM / fuzzy / resolution); NEVER used automatically
 *   validated — approved (seed or `qb aliases approve`); the only status used to resolve
 *   rejected  — explicitly wrong; never suggested again
 */
export class AliasStore {
  private cache = new Map<string, AliasRow>();

  constructor(private readonly store: Store) {
    this.reload();
  }

  private key(scope: string, sport: string, phrase: string) {
    return `${scope}|${sport}|${phrase}`;
  }

  reload(): void {
    this.cache.clear();
    for (const r of this.store.all<Record<string, unknown>>("SELECT * FROM aliases WHERE status = 'validated'")) {
      const row = toRow(r);
      this.cache.set(this.key(row.scope, row.sport, row.phrase_norm), row);
    }
  }

  /** Validated alias for a phrase (sport-specific first, then any sport). Cheap: in-memory. */
  lookup(scope: AliasScope, sport: string, phrase: string): AliasRow | undefined {
    const k = phraseKey(phrase);
    const hit = this.cache.get(this.key(scope, sport, k)) ?? this.cache.get(this.key(scope, '*', k));
    if (hit) this.store.defer(() => this.store.run('UPDATE aliases SET hits = hits + 1, last_seen = ? WHERE id = ?', nowIso(), hit.id));
    return hit;
  }

  validated(scope: AliasScope): AliasRow[] {
    return [...this.cache.values()].filter((r) => r.scope === scope);
  }

  /** Insert validated seed entries that do not exist yet (idempotent). */
  seed(entries: ReadonlyArray<{ scope: AliasScope; sport?: string; phrase: string; target: object }>): number {
    let n = 0;
    const now = nowIso();
    this.store.tx(() => {
      for (const e of entries) {
        const k = phraseKey(e.phrase);
        const exists = this.store.get('SELECT id FROM aliases WHERE scope = ? AND sport = ? AND phrase_norm = ?', e.scope, e.sport ?? '*', k);
        if (exists) continue;
        this.store.run('INSERT INTO aliases (scope, sport, phrase, phrase_norm, target_json, status, source, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', e.scope, e.sport ?? '*', e.phrase, k, JSON.stringify(e.target), 'validated', 'seed', now, now);
        n++;
      }
    });
    if (n) this.reload();
    return n;
  }

  /**
   * Record a phrase the system met while processing a bet (status unknown or suggested). Never
   * overrides a validated/rejected decision; repeated sightings only bump hits.
   */
  record(e: { scope: AliasScope; sport?: string; phrase: string; target?: Record<string, unknown>; status: 'unknown' | 'suggested'; source: AliasSource; betId?: string; note?: string }): void {
    const k = phraseKey(e.phrase);
    if (!k) return;
    const sport = e.sport ?? '*';
    const target = JSON.stringify(e.target ?? {});
    this.store.defer(() => {
      const decided = this.store.get<{ id: number }>("SELECT id FROM aliases WHERE scope = ? AND sport IN (?, '*') AND phrase_norm = ? AND status IN ('validated','rejected') AND (target_json = ? OR status = 'validated')", e.scope, sport, k, target);
      if (decided) return;
      const now = nowIso();
      const upd = this.store.run('UPDATE aliases SET hits = hits + 1, last_seen = ?, status = CASE WHEN status = \'unknown\' THEN ? ELSE status END WHERE scope = ? AND sport = ? AND phrase_norm = ? AND target_json = ?', now, e.status, e.scope, sport, k, target);
      if (Number(upd.changes) > 0) return;
      this.store.run('INSERT INTO aliases (scope, sport, phrase, phrase_norm, target_json, status, source, hits, first_seen, last_seen, example_bet_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)', e.scope, sport, e.phrase, k, target, e.status, e.source, now, now, e.betId ?? null, e.note ?? null);
    });
  }

  list(opts: { status?: AliasStatus | AliasStatus[]; scope?: AliasScope; limit?: number } = {}): AliasRow[] {
    this.store.flush();
    const st = opts.status ? (Array.isArray(opts.status) ? opts.status : [opts.status]) : ['unknown', 'suggested', 'validated', 'rejected'];
    const rows = this.store.all<Record<string, unknown>>(
      `SELECT * FROM aliases WHERE status IN (${st.map(() => '?').join(',')}) ${opts.scope ? 'AND scope = ?' : ''} ORDER BY CASE status WHEN 'suggested' THEN 0 WHEN 'unknown' THEN 1 ELSE 2 END, hits DESC, last_seen DESC LIMIT ?`,
      ...st, ...(opts.scope ? [opts.scope] : []), opts.limit ?? 50,
    );
    return rows.map(toRow);
  }

  get(id: number): AliasRow | undefined {
    this.store.flush();
    const r = this.store.get<Record<string, unknown>>('SELECT * FROM aliases WHERE id = ?', id);
    return r ? toRow(r) : undefined;
  }

  setStatus(id: number, status: 'validated' | 'rejected', target?: Record<string, unknown>): AliasRow | undefined {
    this.store.flush();
    const now = nowIso();
    if (target) this.store.run('UPDATE aliases SET status = ?, target_json = ?, last_seen = ? WHERE id = ?', status, JSON.stringify(target), now, id);
    else this.store.run('UPDATE aliases SET status = ?, last_seen = ? WHERE id = ?', status, now, id);
    this.reload();
    return this.get(id);
  }

  add(scope: AliasScope, sport: string, phrase: string, target: Record<string, unknown>): AliasRow {
    const now = nowIso();
    const k = phraseKey(phrase);
    this.store.flush();
    this.store.run(
      "INSERT INTO aliases (scope, sport, phrase, phrase_norm, target_json, status, source, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 'validated', 'manual', ?, ?) ON CONFLICT(scope, sport, phrase_norm, target_json) DO UPDATE SET status = 'validated', last_seen = excluded.last_seen",
      scope, sport, phrase, k, JSON.stringify(target), now, now,
    );
    this.reload();
    return this.cache.get(this.key(scope, sport, k))!;
  }
}

function toRow(r: Record<string, unknown>): AliasRow {
  return { ...(r as unknown as AliasRow), target: JSON.parse(String(r.target_json ?? '{}')) };
}
