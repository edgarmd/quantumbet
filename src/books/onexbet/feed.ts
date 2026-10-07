/**
 * 1xBet México's public line feed (https://1-x.mx/service-api/main-line-feed/v3) — the same JSON the website
 * itself reads, with no session, cookies or browser (verified 2026-10-07 from Node, from Mexico). Read-only:
 * the only verb used is GET.
 *
 * Learned from the site's own requests:
 *  - The query string MUST be in alphabetical (ASCII) order: the same parameters in another order are rejected
 *    with 400 `InvalidQueryParametersException`. `query()` sorts them.
 *  - `games1x2` lists events (max 50 per request, no pagination parameter). `selectedMs` is a list of
 *    `<marketColumn>.<sportId>[.<leagueId>]` (columns 1..10); passing the columns of ONE sport returns that sport,
 *    adding the league id narrows it to one league. `leftMenuSports` with the same `selectedMs` expands the
 *    leagues of that sport (football: `subLigas`, other sports: a flat list).
 *  - `gameEvents` returns EVERY market of one event (group id + type + parameter + decimal price).
 *  - `fcountry`, `gr` and `ref` are the site's own constants for 1xBet México (bff-api/config).
 */
import { EngineError } from '../../engine/errors.js';

export const ONEXBET_HOST = 'https://1-x.mx';
export const ONEXBET_API = `${ONEXBET_HOST}/service-api/main-line-feed/v3`;

/** 1xBet sport ids (leftMenuSports) for the sports the system handles. */
export const ONEXBET_SPORT_IDS = { soccer: 1, basketball: 3, tennis: 4, baseball: 5 } as const;
export type OneXSportKey = keyof typeof ONEXBET_SPORT_IDS;
export const ONEXBET_SPORT_SLUGS: Record<OneXSportKey, string> = { soccer: 'football', basketball: 'basketball', tennis: 'tennis', baseball: 'baseball' };

export interface OneXOutcome {
  /** Market-specific selection code (1 = home, 2 = draw, 3 = away, 9/10 = over/under, 180/181 = BTTS yes/no …). */
  type: number;
  /** Decimal price. */
  cf: number;
  /** American display ("+188"), as the site shows it. */
  cfView?: string;
  /** Line (total / handicap). Absent = 0 for handicaps. */
  parameter?: number;
}

export interface OneXGroup {
  groupId: number;
  shortGroupId?: number;
  /** Columns of selections; a column holds one outcome per line for line markets. */
  events: OneXOutcome[][];
}

export interface OneXEvent {
  /** Id to ask `gameEvents` for. */
  id: number;
  /** The id the website puts in its URLs. */
  constId: number;
  startTs: number;
  countryId?: number;
  sport: { id: number; nameEng?: string; name?: string };
  liga: { id: number; name: string; nameEng?: string; countryName?: string };
  opponent1: { fullName: string; fullNameEng?: string; opps?: Array<{ id: number }> };
  opponent2: { fullName: string; fullNameEng?: string; opps?: Array<{ id: number }> };
  eventGroups: OneXGroup[];
  centralBlockEventGroups?: OneXGroup[];
}

export interface OneXGameEvents {
  id: number;
  constId: number;
  eventGroups: OneXGroup[];
  eventsCount?: number;
}

export interface OneXLeague {
  id: number;
  name: string;
  gamesCount: number;
}

export interface OneXFeedOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** The site's constants for 1xBet México. */
  fcountry?: number;
  gr?: number;
  ref?: number;
  lng?: string;
  /** Parallel league requests when indexing a sport. Kept low on purpose: a burst gets the IP throttled. */
  concurrency?: number;
  /** Pause each worker takes between two requests. */
  delayMs?: number;
}

export interface UpcomingOptions {
  onError?: (league: OneXLeague, e: unknown) => void;
  /** Crawl only the leagues this accepts (e.g. by name). */
  filter?: (league: OneXLeague) => boolean;
  /** Crawl only these league ids (light refresh of the leagues known to have events). */
  only?: ReadonlySet<number>;
}

/** Query string with the keys in ASCII order (the feed rejects any other order). */
export function query(params: Record<string, string | number>): string {
  return Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
}

/** The ten market columns of one sport (optionally of one league), as the site sends them. */
export function columns(sportId: number, leagueId?: number): string {
  return Array.from({ length: 10 }, (_, i) => `${i + 1}.${sportId}${leagueId !== undefined ? `.${leagueId}` : ''}`).join(',');
}

export class OneXBetFeed {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly site: Record<string, string | number>;
  readonly concurrency: number;
  private readonly delayMs: number;

  constructor(opts: OneXFeedOptions = {}) {
    this.baseUrl = opts.baseUrl ?? ONEXBET_API;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.site = { fcountry: opts.fcountry ?? 120, gr: opts.gr ?? 669, ref: opts.ref ?? 235, lng: opts.lng ?? 'mx' };
    this.concurrency = opts.concurrency ?? 3;
    this.delayMs = opts.delayMs ?? 150;
  }

  private async get<T>(path: string, params: Record<string, string | number>): Promise<T> {
    const url = `${this.baseUrl}/${path}?${query({ ...this.site, ...params })}`;
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' } }).catch((e) => {
      throw new EngineError('NETWORK_ERROR', `onexbet ${path} failed: ${e instanceof Error ? e.message : e}`, { stage: 'onexbet.feed' });
    });
    if (!res.ok) throw new EngineError('NETWORK_ERROR', `onexbet ${path} returned ${res.status}`, { stage: 'onexbet.feed' });
    return (await res.json()) as T;
  }

  /** Leagues of a sport that have events (the menu expands only the sport whose columns are selected). */
  async leagues(sportId: number): Promise<OneXLeague[]> {
    const menu = await this.get<Array<{ sports: Array<{ id: number; ligas?: Array<{ id?: number; name?: string; gamesCount?: number; subLigas?: Array<{ id: number; name: string; gamesCount?: number }> }> }> }>>('leftMenuSports', { selectedMs: columns(sportId) });
    const out = new Map<number, OneXLeague>();
    for (const sec of menu) {
      for (const sp of sec.sports) {
        if (sp.id !== sportId) continue;
        for (const l of sp.ligas ?? []) {
          for (const x of l.subLigas ?? (l.id !== undefined ? [{ id: l.id, name: l.name ?? '', gamesCount: l.gamesCount }] : [])) {
            if (x.id !== undefined && (x.gamesCount ?? 1) > 0) out.set(x.id, { id: x.id, name: x.name, gamesCount: x.gamesCount ?? 0 });
          }
        }
      }
    }
    return [...out.values()];
  }

  /** Up to 50 events of one league (the feed's page limit). */
  leagueGames(sportId: number, leagueId: number): Promise<OneXEvent[]> {
    return this.get<OneXEvent[]>('games1x2', { cfView: 2, count: 50, grMode: 4, selectedMs: columns(sportId, leagueId) });
  }

  /** The first 50 events of a sport (soonest / most popular), one request. */
  topGames(sportId: number): Promise<OneXEvent[]> {
    return this.get<OneXEvent[]>('games1x2', { cfView: 2, count: 50, grMode: 4, selectedMs: columns(sportId) });
  }

  /** Every market of one event. */
  eventMarkets(gameId: number): Promise<OneXGameEvents> {
    return this.get<OneXGameEvents>('gameEvents', { cfView: 2, countEvents: 250, gameId, grMode: 4, marketType: 1 });
  }

  /** Every upcoming event of a sport: the league menu, then each league (low concurrency, paced). A failing league is skipped. */
  async upcoming(sportId: number, o: UpcomingOptions = {}): Promise<OneXEvent[]> {
    const leagues = (await this.leagues(sportId)).filter((l) => (!o.only || o.only.has(l.id)) && (!o.filter || o.filter(l)));
    const events = new Map<number, OneXEvent>();
    let next = 0;
    const worker = async () => {
      for (;;) {
        const l = leagues[next++];
        if (!l) return;
        try {
          for (const e of await this.leagueGames(sportId, l.id)) events.set(e.id, e);
        } catch (e) {
          o.onError?.(l, e);
        }
        if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, leagues.length) }, worker));
    return [...events.values()];
  }
}

/** The page of an event on the website (for the human to open and place the bet). The router resolves it by id. */
export function eventUrl(sport: OneXSportKey, e: Pick<OneXEvent, 'id' | 'liga' | 'opponent1' | 'opponent2'>): string {
  const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${ONEXBET_HOST}/mx/line/${ONEXBET_SPORT_SLUGS[sport]}/${e.liga.id}-${slug(e.liga.nameEng ?? e.liga.name)}/${e.id}-${slug(e.opponent1.fullNameEng ?? e.opponent1.fullName)}-${slug(e.opponent2.fullNameEng ?? e.opponent2.fullName)}`;
}
