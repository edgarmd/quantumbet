/**
 * OneXBetEngine — DRAFT-only resolution over 1xBet México's public line feed (src/books/onexbet/feed.ts): no
 * browser, no session, no login, no cupón. A pick is resolved to an event, a market and a selection with its
 * current price and a link to the event page, so the human can open it and place the bet. The shared machinery
 * (index, resolvers, statuses, the "no dryRun → fail" guard) lives in `BaseBookEngine`; this class only knows how
 * to crawl 1xBet, read an event's markets and build its link.
 */
import type { AEventDetails } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import type { SportKey } from '../../model/market.js';
import type { BetResult, LegOutcome } from '../../model/result.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { BaseBookEngine, type BaseEngineOptions, type LoadContext, type LoadedSport } from '../kit/base-engine.js';
import { toEventDetails, toIndexedEvent, type OneXBetRef, type OneXDetails } from './convert.js';
import { eventUrl, ONEXBET_SPORT_IDS, OneXBetFeed, type OneXEvent, type OneXLeague, type OneXSportKey } from './feed.js';

/** A resolved 1xBet leg carries the cupón reference of its selection and the event page. */
export interface OneXLegInfo {
  ref?: OneXBetRef;
  url: string;
}
export const onexInfoOf = (r: BetResult): OneXLegInfo[] => r.legs.map((l) => (l as LegOutcome & { onexbet?: OneXLegInfo }).onexbet).filter((x): x is OneXLegInfo => !!x);

export interface OneXBetEngineOptions extends BaseEngineOptions {
  feed?: OneXBetFeed;
  /** Index only the leagues this accepts (tools / tests). */
  leagueFilter?: (league: OneXLeague) => boolean;
}

export class OneXBetEngine extends BaseBookEngine<OneXEvent, OneXBetRef> {
  readonly id = 'onexbet' as const;
  private readonly feed: OneXBetFeed;
  private readonly leagueFilter?: (league: OneXLeague) => boolean;

  constructor(opts: OneXBetEngineOptions = {}, log: Logger = silentLogger) {
    super({ id: 'onexbet', sports: Object.keys(ONEXBET_SPORT_IDS) as SportKey[], sportId: (s) => ONEXBET_SPORT_IDS[s as OneXSportKey], infoField: 'onexbet', mode: 'borrador (solo lectura de cuotas, REST público)' }, opts, log);
    this.feed = opts.feed ?? new OneXBetFeed();
    this.leagueFilter = opts.leagueFilter;
  }

  protected async loadSport(sport: SportKey, ctx: LoadContext): Promise<LoadedSport<OneXEvent>> {
    const all = await this.feed.upcoming(ONEXBET_SPORT_IDS[sport as OneXSportKey], {
      onError: (l, e) => this.log.warn(`[onexbet] league ${l.id} (${l.name}) skipped: ${e instanceof Error ? e.message : e}`),
      filter: this.leagueFilter,
      ...(ctx.full ? {} : { only: ctx.activeGroups }),
    });
    const events: IndexedEvent[] = [];
    const raw = new Map<number, OneXEvent>();
    const activeGroups = new Set<number>();
    for (const e of all) {
      const ms = e.startTs * 1000;
      if (ms < ctx.t0 - 3 * 3600_000 || ms > ctx.windowEndMs) continue;
      const ie = toIndexedEvent(e, sport as OneXSportKey, ctx.t0);
      if (!ie || raw.has(e.id)) continue;
      events.push(ie);
      raw.set(e.id, e);
      activeGroups.add(e.liga.id);
    }
    return { events, raw, activeGroups };
  }

  protected async detailsFor(ev: IndexedEvent, _raw: OneXEvent, sport: SportKey): Promise<OneXDetails> {
    return toEventDetails(ev, await this.feed.eventMarkets(ev.id), sport as OneXSportKey);
  }

  protected refOf(details: AEventDetails, oddId: number): OneXBetRef | undefined {
    return (details as OneXDetails).onexRefs?.[oddId];
  }

  protected linkFor(sport: SportKey, raw: OneXEvent): string {
    return eventUrl(sport as OneXSportKey, raw);
  }
}
