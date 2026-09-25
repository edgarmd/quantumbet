import type { AListResponse } from '../altenar/types.js';
import { ESPORT_SPORT_IDS } from '../altenar/enums.js';
import { homeAwayIds } from '../catalog/event-index.js';
import { normalizeName } from '../catalog/normalize.js';
import { SPORT_BY_ID } from '../altenar/sports.js';
import type { Store } from './db.js';
import { nowIso } from './db.js';

export interface EventRow {
  event_id: number;
  sport: string | null;
  sport_id: number;
  champ_id: number | null;
  league: string | null;
  category: string | null;
  name: string;
  home: string | null;
  away: string | null;
  home_id: number | null;
  away_id: number | null;
  start_time: string;
  status: number | null;
  is_live: number;
  market_count: number | null;
  flags_json: string | null;
  first_seen: string;
  last_seen: string;
}

/**
 * Structured memory of every event the system sees (index refreshes, explorer, bets): the base for
 * future match analysis (`qb football analyze`). Unchanged events are skipped (in-memory fingerprint).
 */
export class EventStore {
  private seen = new Map<number, string>();
  private teamsSeen = new Set<number>();

  constructor(private readonly store: Store) {}

  ingest(p: AListResponse, extraFlags?: (eventId: number) => Record<string, unknown> | undefined): number {
    const champs = new Map((p.champs ?? []).map((c) => [c.id, c.name]));
    const cats = new Map((p.categories ?? []).map((c) => [c.id, c.name]));
    const comps = new Map((p.competitors ?? []).map((c) => [c.id, c]));
    const odds = new Map((p.odds ?? []).map((o) => [o.id, o]));
    const markets = new Map((p.markets ?? []).map((m) => [m.id, m]));
    const now = nowIso();
    let n = 0;
    for (const e of p.events ?? []) {
      if (!e.competitorIds || e.competitorIds.length < 2 || ESPORT_SPORT_IDS.has(e.sportId)) continue;
      const evMarkets = (e.marketIds ?? []).map((id) => markets.get(id)).filter((m): m is NonNullable<typeof m> => !!m);
      const [h, a] = homeAwayIds(e, evMarkets, odds);
      const home = comps.get(h)?.name?.trim() ?? null;
      const away = comps.get(a)?.name?.trim() ?? null;
      const live = 'liveTime' in e && !!e.liveTime ? 1 : 0;
      const flags = extraFlags?.(e.id);
      const fp = [e.startDate, e.status, e.mc ?? '', live, home, away, flags ? JSON.stringify(flags) : ''].join('|');
      if (this.seen.get(e.id) === fp) continue;
      const isNew = !this.seen.has(e.id);
      this.seen.set(e.id, fp);
      n++;
      this.store.run(
        `INSERT INTO events (event_id, sport, sport_id, champ_id, league, category, name, home, away, home_id, away_id, start_time, status, is_live, market_count, flags_json, first_seen, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(event_id) DO UPDATE SET league = COALESCE(excluded.league, league), category = COALESCE(excluded.category, category), name = excluded.name,
           home = COALESCE(excluded.home, home), away = COALESCE(excluded.away, away), home_id = COALESCE(excluded.home_id, home_id), away_id = COALESCE(excluded.away_id, away_id),
           start_time = excluded.start_time, status = excluded.status, is_live = excluded.is_live, market_count = COALESCE(excluded.market_count, market_count),
           flags_json = CASE WHEN excluded.flags_json IS NULL THEN flags_json ELSE json_patch(COALESCE(flags_json, '{}'), excluded.flags_json) END, last_seen = excluded.last_seen`,
        e.id, SPORT_BY_ID[e.sportId] ?? null, e.sportId, e.champId, champs.get(e.champId) ?? null, cats.get(e.catId) ?? null, e.name.replace(/\s+/g, ' ').trim(), home, away, h, a,
        e.startDate, e.status, live, e.mc ?? null, flags ? JSON.stringify(flags) : null, now, now,
      );
      if (isNew) {
        for (const id of [h, a]) {
          const c = comps.get(id);
          if (!c || this.teamsSeen.has(id)) continue;
          this.teamsSeen.add(id);
          this.store.run(
            `INSERT INTO teams (competitor_id, sport_id, name, norm, abbreviation, events_seen, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
             ON CONFLICT(competitor_id) DO UPDATE SET events_seen = events_seen + 1, last_seen = excluded.last_seen, name = excluded.name`,
            id, e.sportId, c.name.trim(), normalizeName(c.name).text, c.abbreviation ?? null, now, now,
          );
        }
      }
    }
    return n;
  }

  get(eventId: number): EventRow | undefined {
    return this.store.get<EventRow>('SELECT * FROM events WHERE event_id = ?', eventId);
  }

  /** Events of a sport starting in [from, to). */
  between(sportId: number, fromIso: string, toIso: string): EventRow[] {
    return this.store.all<EventRow>('SELECT * FROM events WHERE sport_id = ? AND start_time >= ? AND start_time < ? ORDER BY start_time', sportId, fromIso, toIso);
  }

  /** Free-text search by event/team name (for `qb odds <event>`). */
  search(q: string, limit = 10): EventRow[] {
    const like = `%${q.replace(/[%_]/g, '')}%`;
    return this.store.all<EventRow>('SELECT * FROM events WHERE name LIKE ? OR home LIKE ? OR away LIKE ? ORDER BY ABS(julianday(start_time) - julianday(\'now\')) LIMIT ?', like, like, like, limit);
  }

  teamStats(ids: number[]): Map<number, { events_seen: number; first_seen: string }> {
    if (!ids.length) return new Map();
    const rows = this.store.all<{ competitor_id: number; events_seen: number; first_seen: string }>(`SELECT competitor_id, events_seen, first_seen FROM teams WHERE competitor_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    return new Map(rows.map((r) => [r.competitor_id, r]));
  }
}
