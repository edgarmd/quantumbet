/**
 * Odds memory: remembers every price/status the system has seen, so that when a selection can no
 * longer be prepared the last known state is still available (and for later analysis).
 *
 *   odds_latest   one row per oddId, updated on every change (never deleted: keeps the last state
 *                 of selections that disappeared)
 *   odds_history  append-only: every change of odds involved in bets or event details, plus a
 *                 sampled point per odd for the rest (QB_ODDS_HISTORY_SAMPLE_MS) — bounded volume
 *
 * observe*() only queues work (setImmediate); nothing here runs on the critical path.
 */
import type { AEventDetails, AListResponse, AOdd } from '../altenar/types.js';
import type { AvailabilityReport } from '../model/result.js';
import type { LastKnownLookup } from '../resolver/availability.js';
import { parseLine } from '../resolver/market-resolver.js';
import type { Store } from '../store/db.js';
import { nowIso } from '../store/db.js';
import type { EventStore } from '../store/events.js';

export interface OddsMemoryOptions {
  /** Minimum spacing of sampled history points for odds not involved in bets. */
  historySampleMs: number;
  /** Max hot entries kept in memory. */
  maxHot?: number;
}

interface Hot {
  price: number;
  status: number;
  histAt: number;
}

interface Obs {
  odd: AOdd;
  eventId: number;
  market: { id: number; typeId: number; name: string; sv?: string };
}

const HIGH_VALUE_SOURCES = new Set(['bet', 'details']);

export interface OddsRow {
  odd_id: number;
  event_id: number;
  market_type_id: number;
  market_name: string | null;
  odd_type_id: number | null;
  name: string | null;
  line: number | null;
  price: number;
  status: number;
  observed_at: string;
  source: string | null;
}

export class OddsMemory {
  private hot = new Map<number, Hot>();
  private pending: Array<() => void> = [];
  private scheduled = false;
  private readonly opts: Required<OddsMemoryOptions>;
  stats = { observed: 0, latestWrites: 0, historyWrites: 0 };

  constructor(private readonly store: Store, private readonly events?: EventStore, opts: Partial<OddsMemoryOptions> = {}) {
    this.opts = { historySampleMs: 15 * 60_000, maxHot: 200_000, ...opts };
  }

  /**
   * Borra cuotas observadas hace más de `days` días (historial y «últimas» de partidos ya jugados). Sin esto la base creció a
   * 416 MB en 7 semanas (1.7 M filas de historial, 2026-11-17). Las apuestas y su registro no se tocan.
   */
  prune(days = 30, now = Date.now()): { history: number; latest: number } {
    const cut = new Date(now - days * 86_400_000).toISOString();
    const h = this.store.run('DELETE FROM odds_history WHERE observed_at < ?', cut);
    const l = this.store.run('DELETE FROM odds_latest WHERE observed_at < ?', cut);
    return { history: Number(h.changes), latest: Number(l.changes) };
  }

  /** List payload (index refresh, explorer, bet snapshot). */
  observeList(p: AListResponse, source: string): void {
    this.queue(() => {
      this.events?.ingest(p);
      const markets = p.markets ?? [];
      const odds = new Map((p.odds ?? []).map((o) => [o.id, o]));
      const evByMarket = new Map<number, number>();
      for (const e of p.events ?? []) for (const id of e.marketIds ?? []) evByMarket.set(id, e.id);
      const obs: Obs[] = [];
      for (const m of markets) {
        const eventId = evByMarket.get(m.id);
        if (!eventId) continue;
        for (const oid of m.oddIds) {
          const o = odds.get(oid);
          if (o) obs.push({ odd: o, eventId, market: { id: m.id, typeId: m.typeId, name: m.name, sv: m.sv } });
        }
      }
      this.write(obs, source);
    });
  }

  /** Event details (all markets of one event). */
  observeDetails(d: AEventDetails): void {
    this.queue(() => {
      const odds = new Map(d.odds.map((o) => [o.id, o]));
      const obs: Obs[] = [];
      for (const m of [...d.markets, ...(d.childMarkets ?? [])]) {
        for (const oid of (m.desktopOddIds ?? []).flat()) {
          const o = odds.get(oid as number);
          if (o) obs.push({ odd: o, eventId: d.id, market: { id: m.id, typeId: m.typeId, name: (m.childName ? `${m.name} · ${m.childName}` : m.name), sv: m.sv } });
        }
      }
      this.write(obs, 'details');
    });
  }

  private queue(fn: () => void): void {
    this.pending.push(fn);
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => this.drain());
  }

  /** Process queued observations now (tests, shutdown, before reads). */
  drain(): void {
    this.scheduled = false;
    const q = this.pending;
    this.pending = [];
    if (!q.length) return;
    try {
      this.store.tx(() => { for (const fn of q) fn(); });
    } catch {
      for (const fn of q) { try { this.store.tx(fn); } catch { /* dropped */ } }
    }
  }

  private write(obs: Obs[], source: string): void {
    const now = Date.now();
    const iso = nowIso();
    const high = HIGH_VALUE_SOURCES.has(source);
    for (const { odd, eventId, market } of obs) {
      this.stats.observed++;
      const prev = this.hot.get(odd.id);
      const changed = !prev || Math.abs(prev.price - odd.price) > 1e-9 || prev.status !== odd.oddStatus;
      if (!changed && !(high && prev && now - prev.histAt > 60_000)) continue;
      const line = lineOf(odd.name, market.name);
      if (changed) {
        this.store.run(
          `INSERT INTO odds_latest (odd_id, event_id, market_id, market_type_id, market_name, odd_type_id, name, line, sv, price, status, observed_at, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(odd_id) DO UPDATE SET price = excluded.price, status = excluded.status, observed_at = excluded.observed_at, source = excluded.source, line = COALESCE(excluded.line, line), market_name = excluded.market_name`,
          odd.id, eventId, market.id, market.typeId, market.name.replace(/\s+/g, ' ').trim(), odd.typeId, odd.name.replace(/\s+/g, ' ').trim(), line, market.sv ?? null, odd.price, odd.oddStatus, iso, source,
        );
        this.stats.latestWrites++;
      }
      const sampleDue = !prev || now - prev.histAt >= this.opts.historySampleMs;
      let histAt = prev?.histAt ?? 0;
      if ((high && changed) || sampleDue || source === 'bet') {
        this.store.run(
          'INSERT INTO odds_history (odd_id, event_id, market_type_id, odd_type_id, name, line, price, status, observed_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          odd.id, eventId, market.typeId, odd.typeId, odd.name.replace(/\s+/g, ' ').trim(), line, odd.price, odd.oddStatus, iso, source,
        );
        this.stats.historyWrites++;
        histAt = now;
      }
      this.hot.set(odd.id, { price: odd.price, status: odd.oddStatus, histAt });
    }
    if (this.hot.size > this.opts.maxHot) {
      const drop = this.hot.size - this.opts.maxHot;
      let i = 0;
      for (const k of this.hot.keys()) { if (i++ >= drop) break; this.hot.delete(k); }
    }
  }

  /**
   * Last known state of a selection by semantic key (event + market type + selection type + line
   * [+ player/label]) — works even when the odd disappeared from the feed.
   */
  readonly lastKnown: LastKnownLookup = (q) => {
    this.drain();
    if (!q.typeIds.length) return undefined;
    const params: unknown[] = [q.eventId, ...q.typeIds];
    let sql = `SELECT * FROM odds_latest WHERE event_id = ? AND market_type_id IN (${q.typeIds.map(() => '?').join(',')})`;
    if (q.oddTypeIds?.length) { sql += ` AND odd_type_id IN (${q.oddTypeIds.map(() => '?').join(',')})`; params.push(...q.oddTypeIds); }
    if (q.line !== undefined) { sql += ' AND line IS NOT NULL AND ABS(line - ?) < 0.000001'; params.push(q.line); }
    if (q.player) { sql += ' AND (market_name LIKE ? OR name LIKE ?)'; params.push(`%${q.player}%`, `%${q.player}%`); }
    sql += ' ORDER BY observed_at DESC LIMIT 1';
    const r = this.store.get<OddsRow>(sql, ...params);
    if (!r) return undefined;
    const out: NonNullable<AvailabilityReport['lastKnown']> = { priceDecimal: r.price, open: r.status === 0, observedAt: r.observed_at, oddId: r.odd_id };
    if (r.name) out.name = r.name;
    return out;
  };

  /** Latest odds of an event, grouped by market (qb odds). */
  eventOdds(eventId: number): OddsRow[] {
    this.drain();
    return this.store.all<OddsRow>('SELECT * FROM odds_latest WHERE event_id = ? ORDER BY market_type_id, market_name, odd_type_id, line', eventId);
  }

  history(oddId: number, limit = 50): OddsRow[] {
    this.drain();
    return this.store.all<OddsRow>('SELECT * FROM odds_history WHERE odd_id = ? ORDER BY observed_at DESC LIMIT ?', oddId, limit);
  }
}

function lineOf(oddName: string, marketName: string): number | null {
  const s = oddName.replace(/\s+/g, ' ').trim();
  if (/\([+-]?\d+(?:[.,]\d+)?\)\s*$/.test(s)) return parseLine(s, 'handicap') ?? null;
  if (/\(\d+:\d+\)\s*$/.test(s)) return parseLine(s, 'euro_handicap') ?? null;
  if (/(m[aá]s|menos)\s+de\s+\d/i.test(s)) return parseLine(s, 'total') ?? null;
  void marketName;
  return null;
}
