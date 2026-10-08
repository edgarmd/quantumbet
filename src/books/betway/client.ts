/**
 * Betway México's public content API (read-only), the same JSON the website reads. Confirmed 2026-10-08 from plain
 * Node `fetch` — no browser, cookies or session (Cloudflare fronts it but does not challenge normal requests; it
 * DID challenge a clean browser profile on 2026-10-01, so the Playwright/real-browser fallback stays documented in
 * docs/betway.md). Betway reads through POST, so the transport allow-list names exactly the read endpoints:
 *
 *   getTopGroups            leagues of a sport (`GroupLimit` up to 200 returns all of them)
 *   getGroup                the events of one league (`EventSummaries` with start times)
 *   getEventsWithMultipleMarkets   light event headers for up to 15 ids per request (a dummy market name → no markets)
 *   getEventDetails         ONE event with EVERY market and outcome (~350 KB for football)
 *   GET …/sports/cat/<sport>/calendar   HTML whose payload lists today's/tomorrow's event ids for every league
 *
 * Anything else (placing a bet, login, the betslip) is refused by `HttpTransport` before it reaches the network.
 */
import { HttpTransport, type AllowRule } from '../kit/http.js';

export const BETWAY_HOST = 'https://betway.mx';
const API = `${BETWAY_HOST}/mx/api/sports/content`;

/** Constants of Betway México the site sends in every body. */
export const BETWAY_CONTEXT = { BrandId: 3, LanguageId: 26, TerritoryId: 143, TerritoryCode: 'MX', ClientTypeId: 2, JurisdictionId: 7, ClientIntegratorId: 1 } as const;

export const BETWAY_ALLOW: AllowRule[] = [
  { method: 'POST', path: /^\/mx\/api\/sports\/content\/(getTopGroups|getGroup|getEventsWithMultipleMarkets|getEventDetails)$/ },
  { method: 'GET', path: /^\/mx\/es-mx\/sports\/cat\/[a-z-]+\/calendar$/ },
];

export interface BetwayGroupRef {
  SubCategoryCName: string;
  GroupCName: string;
  GroupName: string;
  FixturesCount: number;
}

export interface BetwayEvent {
  Id: number;
  EventName: string;
  HomeTeamName: string;
  AwayTeamName: string;
  HomeTeamCName: string;
  AwayTeamCName: string;
  /** Kick-off, ms since epoch (UTC). */
  Milliseconds: number;
  GroupName: string;
  GroupCName: string;
  SubCategoryName: string;
  SubCategoryCName: string;
  CategoryCName: string;
  /** Sportradar match id: the same number as Ivibet's `sr:match:<id>` (cross-book key). */
  SportsRadarId?: number | null;
  IsLive: boolean;
  IsOutright?: boolean;
  IsVirtual?: boolean;
  IsSuspended?: boolean;
}

export interface BetwayMarket {
  Id: number;
  EventId: number;
  Title: string;
  TypeCName: string;
  MarketCName: string;
  TemplateId: number;
  Handicap: number;
  IsSuspended: boolean;
}

export interface BetwayOutcome {
  Id: number;
  MarketId: number;
  EventId: number;
  BetName: string;
  CouponName?: string;
  /** `--home-team-` · `--away-team-` · `draw` · `over` · `yes` · `1x` · a player id … */
  TeamCName: string | null;
  OddsDecimal: number;
  Handicap: number | null;
  IsActive: boolean;
  IsDisplay: boolean;
}

export interface BetwayDetails {
  Event: BetwayEvent;
  Markets: BetwayMarket[];
  Outcomes: BetwayOutcome[];
}

export interface BetwayClientOptions {
  transport?: HttpTransport;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  delayMs?: number;
  uuid?: () => string;
}

export class BetwayClient {
  private readonly http: HttpTransport;
  private readonly uuid: () => string;

  constructor(opts: BetwayClientOptions = {}) {
    this.http = opts.transport ?? new HttpTransport({ book: 'betway', allow: BETWAY_ALLOW, concurrency: opts.concurrency ?? 3, delayMs: opts.delayMs ?? 150, timeoutMs: 15_000, headers: { origin: BETWAY_HOST, referer: `${BETWAY_HOST}/mx/es-mx/sports` } }, opts.fetchImpl);
    this.uuid = opts.uuid ?? (() => crypto.randomUUID());
  }

  private post<T>(method: string, body: Record<string, unknown>): Promise<T> {
    return this.http.post<T>(`${API}/${method}`, { ...BETWAY_CONTEXT, CorrelationId: this.uuid(), ...body });
  }

  /** Leagues of a category with at least one fixture. */
  async topGroups(category: string): Promise<BetwayGroupRef[]> {
    const r = await this.post<{ Groups?: BetwayGroupRef[] }>('getTopGroups', { GroupLimit: 200, CategoryCName: category, SportsOrderingAreaId: 3 });
    return (r.Groups ?? []).filter((g) => g.FixturesCount > 0);
  }

  /** Upcoming events of one league. */
  async groupEvents(category: string, g: Pick<BetwayGroupRef, 'GroupCName' | 'SubCategoryCName'>): Promise<Array<{ eventId: number; startMs: number }>> {
    const r = await this.post<{ EventSummaries?: Array<{ EventId: number; StartTime: string; IsOutright?: boolean }> }>('getGroup', { GroupCName: g.GroupCName, CategoryCName: category, SubCategoryCName: g.SubCategoryCName, PremiumOnly: false });
    return (r.EventSummaries ?? []).filter((e) => !e.IsOutright).map((e) => ({ eventId: e.EventId, startMs: Date.parse(e.StartTime.endsWith('Z') ? e.StartTime : `${e.StartTime}Z`) }));
  }

  /** Event ids of today's and tomorrow's calendar (every league, including the ones getTopGroups does not list). */
  async calendarEventIds(category: string): Promise<number[]> {
    const html = (await this.http.text(`${BETWAY_HOST}/mx/es-mx/sports/cat/${category}/calendar`)).replace(/\\"/g, '"');
    return [...new Set([...html.matchAll(/"order":\[([\d,]+)\]/g)].flatMap((m) => m[1]!.split(',').map(Number)))];
  }

  /** Light headers (names, start, ids) for any number of events, 15 per request like the site does. */
  async events(ids: number[]): Promise<BetwayEvent[]> {
    const batches: number[][] = [];
    for (let i = 0; i < ids.length; i += 15) batches.push(ids.slice(i, i + 15));
    const out = await Promise.all(batches.map((b) => this.post<{ Events?: BetwayEvent[] }>('getEventsWithMultipleMarkets', { EventMarketSets: [{ EventIds: b, IncludeAllMarkets: false, MarketCNames: ['none'] }] })));
    return out.flatMap((r) => r.Events ?? []);
  }

  /** One event with every market and outcome. */
  eventDetails(id: number): Promise<BetwayDetails> {
    return this.post<BetwayDetails>('getEventDetails', { EventId: id, ScoreboardRequest: { IncidentRequest: {}, ScoreboardType: 3 } });
  }
}

export const eventUrl = (id: number): string => `${BETWAY_HOST}/mx/es-mx/sports/event/${id}`;
