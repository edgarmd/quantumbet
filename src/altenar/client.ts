import { EngineError } from '../engine/errors.js';
import type { AEventDetails, AListResponse, AOddState, ASportMenu, OddStateQuery } from './types.js';

export interface AltenarClientOptions {
  baseUrl?: string;
  integration?: string;
  culture?: string;
  timezoneOffset?: number;
  countryCode?: string;
  timeoutMs?: number;
  retries?: number;
  /** Called after every request with its duration (used for metrics). */
  onRequest?: (info: { endpoint: string; ms: number; ok: boolean; status?: number; bytes?: number }) => void;
  fetchImpl?: typeof fetch;
}

/**
 * Read-only client for the public Altenar feed used by the Playdoit sportsbook widget.
 * Node's global fetch (undici) keeps connections alive, which matters: a cold TLS handshake
 * costs +150–450 ms versus ~90 ms per warm request.
 */
export class AltenarClient {
  readonly baseUrl: string;
  private readonly common: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly onRequest?: AltenarClientOptions['onRequest'];
  private readonly fetchImpl: typeof fetch;

  constructor(opts: AltenarClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'https://sb2frontend-altenar2.biahosted.com/api/';
    this.common = {
      culture: opts.culture ?? 'es-ES',
      timezoneOffset: String(opts.timezoneOffset ?? 360),
      integration: opts.integration ?? 'playdoit2',
      deviceType: '1',
      numFormat: 'en-GB',
      countryCode: opts.countryCode ?? 'MX',
    };
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.retries = opts.retries ?? 2;
    this.onRequest = opts.onRequest;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  searchEvents(searchString: string): Promise<AListResponse> {
    return this.get('widget/SearchEvents', { searchString });
  }

  /** Note: the endpoint only honours the first champ id; call once per league. */
  eventsByChamp(champId: number): Promise<AListResponse> {
    return this.get('widget/GetEventsByChamp', { champIds: String(champId) });
  }

  /** Upcoming events of a sport. `page` (1-based) walks the full list (~100 events per page; `pageCount` in the response). */
  upcoming(sportId: number, eventCount = 100, page?: number): Promise<AListResponse> {
    return this.get('widget/GetUpcoming', { sportId: String(sportId), eventCount: String(Math.min(eventCount, 100)), ...(page ? { page: String(page) } : {}) });
  }

  /** Events featured by the operator (curated). */
  topEvents(sportId: number, eventCount = 50): Promise<AListResponse> {
    return this.get('widget/GetTopEvents', { sportId: String(sportId), eventCount: String(eventCount) });
  }

  /** Highlighted events (curated, with header markets). */
  highlights(sportId: number, eventCount = 50): Promise<AListResponse> {
    return this.get('widget/GetHighlights', { sportId: String(sportId), eventCount: String(eventCount) });
  }

  /** Where people bet the most right now. */
  popularBets(sportId: number): Promise<AListResponse> {
    return this.get('widget/GetPopularBets', { sportId: String(sportId) });
  }

  /** Leagues the operator marks as favourites. */
  favouriteChamps(): Promise<{ champs: Array<{ id: number; name: string }> }> {
    return this.get('widget/GetFavouritesChamps', {});
  }

  liveNow(sportId: number, eventCount = 100): Promise<AListResponse> {
    return this.get('widget/GetLivenow', { sportId: String(sportId), eventCount: String(Math.min(eventCount, 100)) });
  }

  eventDetails(eventId: number): Promise<AEventDetails> {
    return this.get('widget/GetEventDetails', { eventId: String(eventId), showNonBoosts: 'false' });
  }

  eventsByOdds(oddIds: number[]): Promise<AListResponse> {
    return this.get('Widget/GetEventsByOdds', { oddIds: oddIds.join(',') });
  }

  sportMenu(): Promise<ASportMenu> {
    return this.get('widget/GetSportMenu', { period: '0' });
  }

  async oddsStates(odds: OddStateQuery[]): Promise<AOddState[]> {
    const body = {
      culture: this.common.culture,
      timezoneOffset: Number(this.common.timezoneOffset),
      integration: this.common.integration,
      deviceType: 1,
      numFormat: 'en-GB',
      countryCode: this.common.countryCode,
      odds: odds.map((o) => ({ ...o, isBoost: false, marketSliceType: 0 })),
    };
    const r = await this.request<{ oddStates: AOddState[] }>('Widget/GetOddsStates', undefined, body);
    return r.oddStates ?? [];
  }

  /**
   * Price of a same-event combo in Playdoit's «Crear apuesta» (Altenar Bet Builder): a read-only calculation, the same call the
   * widget makes on every click in that tab (recon 2026-10-22). `incompatibleOddIds` = what can no longer be added.
   */
  betBuilderPrice(q: { champId: number; eventId: number; sportTypeId: number; odds: Array<{ id: number; marketTypeId: number; typeId: number; price: number }> }): Promise<{ price?: number; isVoidBetBuilder?: boolean; incompatibleOddIds?: number[] }> {
    const body = { culture: this.common.culture, timezoneOffset: Number(this.common.timezoneOffset), integration: this.common.integration, deviceType: 1, numFormat: 'en-GB', countryCode: this.common.countryCode, calculateOdds: true, useItalianMode: false, ...q };
    return this.request(`${this.baseUrl.replace('sb2frontend', 'sb2betbuilder')}widget/BetBuilderWidget/CalculateBetbuilder`, undefined, body);
  }

  get<T>(endpoint: string, params: Record<string, string>): Promise<T> {
    return this.request<T>(endpoint, params);
  }

  private async request<T>(endpoint: string, params?: Record<string, string>, body?: unknown): Promise<T> {
    const qs = new URLSearchParams(body ? {} : { ...this.common, ...params }).toString();
    const url = `${/^https?:/.test(endpoint) ? endpoint : `${this.baseUrl}${endpoint}`}${qs ? `?${qs}` : ''}`;
    const attempts = body ? 1 + Math.min(this.retries, 1) : 1 + this.retries;
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      const s = performance.now();
      try {
        const res = await this.fetchImpl(url, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        this.onRequest?.({ endpoint, ms: performance.now() - s, ok: res.ok, status: res.status, bytes: text.length });
        if (!res.ok) {
          lastErr = new EngineError('NETWORK_ERROR', `${endpoint} → HTTP ${res.status}`, { details: { status: res.status, body: text.slice(0, 300) } });
          // 403/408/429 son casi siempre un bloqueo o límite pasajero del feed (visto en widget/GetEventDetails
          // con mercados que sí existen) — se reintentan como un 5xx; solo 400/404/etc. se dan por perdidos de una vez.
          if (res.status >= 400 && res.status < 500 && ![403, 408, 429].includes(res.status)) break;
        } else {
          return JSON.parse(text) as T;
        }
      } catch (e) {
        this.onRequest?.({ endpoint, ms: performance.now() - s, ok: false });
        lastErr = e;
      }
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, i === 0 ? 150 : 400));
    }
    if (lastErr instanceof EngineError) throw lastErr;
    throw new EngineError('NETWORK_ERROR', `${endpoint} failed: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`, { cause: lastErr });
  }
}
