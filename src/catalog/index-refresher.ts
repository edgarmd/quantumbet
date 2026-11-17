import type { AltenarClient } from '../altenar/client.js';
import type { AListResponse, ASportMenu } from '../altenar/types.js';
import type { Logger } from '../observability/logger.js';
import { silentLogger } from '../observability/logger.js';
import type { EventIndex } from './event-index.js';
import { normalizeName } from './normalize.js';

export interface IndexRefresherOptions {
  /** League names as shown by Playdoit (resolved to champ ids through GetSportMenu). */
  leagues: string[];
  /** Extra champ ids to always index. */
  champIds?: number[];
  /** Sports (menu ids) whose live list and next upcoming events are indexed. */
  sportIds: number[];
  leagueRefreshMs: number;
  liveRefreshMs: number;
  upcomingRefreshMs: number;
  concurrency?: number;
  /** Called with every list payload ingested (odds memory / events store). Runs after ingest. */
  onPayload?: (payload: AListResponse, source: string) => void;
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = { status: 'fulfilled', value: await fn(items[idx]!) };
      } catch (e) {
        out[idx] = { status: 'rejected', reason: e };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** How the background refresh is going (for the health checks and the daily summary). */
export interface RefreshStatus {
  /** Last refresh pass that brought data (any of leagues / live / upcoming). */
  lastSuccessAt?: number;
  /** Last failure (all requests of a pass failed, or some of them): the cause in one line. */
  lastError?: string;
  lastErrorAt?: number;
  /** Start of the current streak of fully failed passes (undefined = the last pass brought data). */
  failingSince?: number;
}

/** A failing refresh is logged once when it starts, then at most every 10 min while it lasts (live runs every 10 s). */
const FAIL_LOG_EVERY_MS = 10 * 60_000;

/** Keeps the EventIndex warm in the background so resolution never waits on the network. */
export class IndexRefresher {
  private timers: NodeJS.Timeout[] = [];
  private champIds: number[] = [];
  private menu?: ASportMenu;
  private running = new Set<string>();
  private readonly st: RefreshStatus = {};
  /** Per pass name: failing streak and when it was last logged. */
  private readonly streak = new Map<string, { since: number; fails: number; loggedAt: number }>();

  constructor(
    private readonly client: AltenarClient,
    private readonly index: EventIndex,
    private readonly opts: IndexRefresherOptions,
    private readonly log: Logger = silentLogger,
  ) {}

  get trackedChampIds(): number[] {
    return [...this.champIds];
  }

  /** Resolve league names → champ ids (exact normalized name match, first match wins). */
  resolveLeagues(menu: ASportMenu, names: string[]): number[] {
    const ids = new Set<number>(this.opts.champIds ?? []);
    for (const n of names) {
      const target = normalizeName(n).text;
      const hit = menu.champs.find((c) => normalizeName(c.name).text === target);
      if (hit) ids.add(hit.id);
      else this.log.warn('league not found in sport menu', { league: n });
    }
    return [...ids];
  }

  /** The sport menu (league names → ids). It can fail with Cloudflare's 403 before the browser window exists: then it is retried. */
  private async loadMenu(quiet = false): Promise<boolean> {
    try {
      this.menu = await this.client.sportMenu();
      const ids = this.resolveLeagues(this.menu, this.opts.leagues);
      this.champIds = [...new Set([...ids, ...this.champIds])];
      return true;
    } catch (e) {
      if (!this.champIds.length) this.champIds = [...(this.opts.champIds ?? [])];
      if (!quiet) this.log.warn('sport menu unavailable; indexing configured champ ids only (se reintenta en cada actualización)', { error: String(e) });
      return false;
    }
  }

  /** false while the league list is only the configured ids (sport menu still unread). */
  get hasMenu(): boolean {
    return !!this.menu;
  }

  /** Last success / last error of the background refresh (2026-11-10: 403s for days and not a single line in the log). */
  status(): RefreshStatus {
    return { ...this.st };
  }

  /**
   * One line per failing pass at most: the first failure of a streak, then a reminder every 10 min with how many in a row; and one
   * line when it recovers. `failed` = every request failed (nothing new in the index); `partial` = some failed.
   */
  private record(name: string, outcome: 'ok' | 'partial' | 'failed', error?: string, now = Date.now()): void {
    if (outcome !== 'failed') {
      this.st.lastSuccessAt = now;
      this.st.failingSince = undefined;
      const s = this.streak.get(name);
      if (s) {
        this.streak.delete(name);
        this.log.info(`index refresh ${name} recovered after ${s.fails} failed passes`);
      }
    } else this.st.failingSince ??= now;
    if (!error) return;
    this.st.lastError = error;
    this.st.lastErrorAt = now;
    if (outcome !== 'failed') return void this.log.debug(`index refresh ${name} partial`, { error });
    const s = this.streak.get(name) ?? { since: now, fails: 0, loggedAt: 0 };
    s.fails++;
    this.streak.set(name, s);
    if (s.fails === 1 || now - s.loggedAt >= FAIL_LOG_EVERY_MS) {
      s.loggedAt = now;
      this.log.warn(`index refresh ${name} failed${s.fails > 1 ? ` (${s.fails} in a row since ${new Date(s.since).toISOString()})` : ''}`, { error });
    }
  }

  /** Ingest the fulfilled payloads of a pass and record how it went. */
  private settle(name: string, res: PromiseSettledResult<AListResponse>[], source: string): void {
    let ok = 0;
    let firstError: string | undefined;
    for (const r of res) {
      if (r.status === 'fulfilled') { ok++; this.index.ingest(r.value); this.emit(r.value, source); }
      else firstError ??= errText(r.reason);
    }
    if (!res.length) return; // nothing to ask (no league known yet): neither a success nor a failure
    const failed = res.length - ok;
    this.record(name, !failed ? 'ok' : ok ? 'partial' : 'failed', failed ? `${failed}/${res.length} requests failed: ${firstError}` : undefined);
  }

  async warmUp(): Promise<void> {
    const s = performance.now();
    await this.loadMenu();
    await Promise.all([this.refreshLeagues(), this.refreshLive(), this.refreshUpcoming()]);
    this.log.info(`index warm: ${this.index.size} events in ${Math.round(performance.now() - s)} ms`, { leagues: this.champIds.length });
  }

  start(): void {
    this.stop();
    this.timers.push(setInterval(() => void this.refreshLeagues(), this.opts.leagueRefreshMs));
    this.timers.push(setInterval(() => void this.refreshLive(), this.opts.liveRefreshMs));
    this.timers.push(setInterval(() => void this.refreshUpcoming(), this.opts.upcomingRefreshMs));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** Index one league on demand (used by the resolver fallback). Adds it to the tracked set. */
  async ingestChamp(champId: number): Promise<number> {
    const r = await this.client.eventsByChamp(champId);
    if (!this.champIds.includes(champId)) this.champIds.push(champId);
    this.emit(r, 'champ');
    return this.index.ingest(r);
  }

  private emit(p: AListResponse, source: string): void {
    if (!this.opts.onPayload) return;
    // off the refresh path: observers write to disk
    setImmediate(() => { try { this.opts.onPayload!(p, source); } catch (e) { this.log.warn('index observer failed', { error: String(e) }); } });
  }

  private async guard(name: string, fn: () => Promise<void>) {
    if (this.running.has(name)) return;
    this.running.add(name);
    const s = performance.now();
    try {
      await fn();
      this.log.debug(`index refresh ${name}`, { ms: Math.round(performance.now() - s), events: this.index.size });
    } catch (e) {
      this.record(name, 'failed', errText(e));
    } finally {
      this.running.delete(name);
    }
  }

  refreshLeagues(): Promise<void> {
    return this.guard('leagues', async () => {
      if (!this.menu && (await this.loadMenu(true))) this.log.info(`sport menu recovered: ${this.champIds.length} leagues`);
      const res = await mapLimit(this.champIds, this.opts.concurrency ?? 6, (id) => this.client.eventsByChamp(id));
      this.settle('leagues', res, 'league');
      this.index.prune();
    });
  }

  refreshLive(): Promise<void> {
    return this.guard('live', async () => {
      const res = await mapLimit(this.opts.sportIds, this.opts.concurrency ?? 6, (id) => this.client.liveNow(id, 100));
      this.settle('live', res, 'live');
    });
  }

  refreshUpcoming(): Promise<void> {
    return this.guard('upcoming', async () => {
      const res = await mapLimit(this.opts.sportIds, this.opts.concurrency ?? 6, (id) => this.client.upcoming(id, 100));
      this.settle('upcoming', res, 'upcoming');
    });
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
