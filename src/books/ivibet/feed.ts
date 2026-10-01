/**
 * Ivibet's public REST feed (platform.ivibettnow.com) — events AND their prematch odds, with no
 * session, cookies or browser (verified 2026-10-01 from Node). This replaces the Brave/DOM path for
 * dry-run resolution: one GET per page of events, one GET per event's odds. Read-only by nature:
 * the only verb used is GET.
 *
 * Query syntax learned from the site's own requests: `<field>_<op>` filters (`sportId_eq`, `status_in`,
 * `time_gte`/`time_lte` in UTC "YYYY-MM-DD HH:MM:SS", `leagueId_in`, `competitor1Id_in`…), repeated
 * `relations=` for side data, `limit` ≤ 100 (more returns an empty page), `page` from 1. Unknown
 * filters are ignored silently, and results are NOT ordered by time.
 */
import { EngineError } from '../../engine/errors.js';

export const IVIBET_API = 'https://platform.ivibettnow.com/api/';

/** Ivibet sport ids for the sports the system handles (from /api/sport/list). */
export const IVIBET_SPORT_IDS = { soccer: 1, basketball: 2, tennis: 3, ice_hockey: 4, baseball: 5, american_football: 17 } as const;
export type IvibetSportKey = keyof typeof IVIBET_SPORT_IDS;

export interface IvibetEvent {
  id: number;
  vendorEventId?: string;
  sportId: number;
  sportCategoryId: number;
  leagueId: number;
  status: number;
  competitor1Id: number;
  competitor2Id: number;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  time: string;
  translationSlug?: string;
}

export interface IvibetCompetitor {
  id: number;
  name: string;
}

export interface IvibetLeague {
  id: number;
  name: string;
  sportCategoryId?: number;
}

export interface IvibetCategory {
  id: number;
  name: string;
}

export interface IvibetOutcome {
  id: number;
  vendorOutcomeId?: string;
  odds: number;
  active: number;
  /** Sent back as `outcomeType` when adding the selection to the cupón. */
  type?: number;
}

export interface IvibetMarket {
  id: number;
  vendorMarketId: number | string;
  specifiers: string | null;
  status: number;
  outcomes: IvibetOutcome[];
}

export interface IvibetEventPage {
  items: IvibetEvent[];
  competitors: IvibetCompetitor[];
  leagues: IvibetLeague[];
  categories: IvibetCategory[];
  odds: Record<string, IvibetMarket[]>;
  page: number;
  lastPage: number;
  totalCount: number;
}

export interface IvibetFeedOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

export class IvibetFeed {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: IvibetFeedOptions = {}) {
    this.baseUrl = opts.baseUrl ?? IVIBET_API;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async list(params: Array<[string, string | number]>): Promise<IvibetEventPage> {
    const qs = new URLSearchParams([['lang', 'es'], ['_trlang', 'mx'], ...params.map(([k, v]) => [k, String(v)] as [string, string])]);
    const url = `${this.baseUrl}event/list?${qs}`;
    const res = await this.fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(this.timeoutMs) }).catch((e) => {
      throw new EngineError('NETWORK_ERROR', `ivibet event/list: ${e instanceof Error ? e.message : e}`, { stage: 'ivibet.feed', retryable: true });
    });
    if (!res.ok) throw new EngineError('NETWORK_ERROR', `ivibet event/list returned ${res.status}`, { stage: 'ivibet.feed', retryable: res.status >= 500 });
    const body = (await res.json()) as { status: string; data?: { items?: IvibetEvent[]; page?: number; lastPage?: number; totalCount?: number; relations?: Record<string, unknown> } };
    if (body.status !== 'ok' || !body.data) throw new EngineError('NETWORK_ERROR', `ivibet event/list status=${body.status}`, { stage: 'ivibet.feed', retryable: true });
    const rel = body.data.relations ?? {};
    return {
      items: body.data.items ?? [],
      competitors: (rel.competitors as IvibetCompetitor[] | undefined) ?? [],
      leagues: (rel.league as IvibetLeague[] | undefined) ?? [],
      categories: (rel.sportCategories as IvibetCategory[] | undefined) ?? [],
      odds: (rel.odds as Record<string, IvibetMarket[]> | undefined) ?? {},
      page: body.data.page ?? 1,
      lastPage: body.data.lastPage ?? 1,
      totalCount: body.data.totalCount ?? 0,
    };
  }

  /** Every not-started event of a sport between `fromMs` and `toMs` (all pages, no odds). */
  async upcoming(sport: IvibetSportKey, fromMs: number, toMs: number): Promise<IvibetEventPage> {
    const base: Array<[string, string | number]> = [['sportId_eq', IVIBET_SPORT_IDS[sport]], ['status_in', 0], ['time_gte', utc(fromMs)], ['time_lte', utc(toMs)], ['limit', 100], ['relations', 'competitors'], ['relations', 'league'], ['relations', 'sportCategories']];
    const first = await this.list([...base, ['page', 1]]);
    const out: IvibetEventPage = { ...first };
    for (let p = 2; p <= Math.min(first.lastPage, 60); p++) {
      const next = await this.list([...base, ['page', p]]);
      out.items.push(...next.items);
      out.competitors.push(...next.competitors);
      out.leagues.push(...next.leagues);
      out.categories.push(...next.categories);
    }
    return out;
  }

  /** One event with all its prematch markets, addressed by league + both competitors (id filters are ignored by the API). */
  async eventOdds(ev: Pick<IvibetEvent, 'id' | 'leagueId' | 'competitor1Id' | 'competitor2Id'>): Promise<{ event?: IvibetEvent; markets: IvibetMarket[]; competitors: IvibetCompetitor[] }> {
    const page = await this.list([['status_in', 0], ['leagueId_in', ev.leagueId], ['competitor1Id_in', ev.competitor1Id], ['competitor2Id_in', ev.competitor2Id], ['relations', 'odds'], ['relations', 'competitors'], ['main', 0], ['limit', 20]]);
    const event = page.items.find((e) => e.id === ev.id);
    return { event, markets: event ? page.odds[String(event.id)] ?? [] : [], competitors: page.competitors };
  }
}
