/**
 * BetwayEngine — DRAFT-only resolution over Betway México's public content API (client.ts): no browser, no login, no
 * betslip. A pick is resolved to an event, a market and a selection with its current price and the link to the event
 * page (the human places the bet). Shared machinery lives in `BaseBookEngine`; this class knows how to index Betway
 * (leagues → events → light headers), read one event's markets and build its link.
 *
 * Index sources: `getTopGroups` (all leagues of the sport) → `getGroup` per league (upcoming events, any date in the
 * window), plus — on full crawls — the sport's calendar page, which also lists today's/tomorrow's events of leagues
 * that getTopGroups does not return. Events are then fetched in batches of 15. Live events and virtual (eSports)
 * events are not indexed.
 */
import type { AEventDetails } from '../../altenar/types.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import type { SportKey } from '../../model/market.js';
import type { BetResult, LegOutcome } from '../../model/result.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { BaseBookEngine, type BaseEngineOptions, type LoadContext, type LoadedSport } from '../kit/base-engine.js';
import { BetwayClient, eventUrl, type BetwayEvent, type BetwayGroupRef } from './client.js';
import { groupKey, hashId, toEventDetails, toIndexedEvent, type BetwayEventDetails, type BetwayRef } from './convert.js';
import { BETWAY_CATEGORIES, type BetwaySport } from './markets.js';

/** A resolved Betway leg carries the betslip reference of its selection and the event page. */
export interface BetwayLegInfo {
  ref?: BetwayRef;
  url: string;
}
export const betwayInfoOf = (r: BetResult): BetwayLegInfo[] => r.legs.map((l) => (l as LegOutcome & { betway?: BetwayLegInfo }).betway).filter((x): x is BetwayLegInfo => !!x);

export interface BetwayEngineOptions extends BaseEngineOptions {
  client?: BetwayClient;
  /** Index only the leagues this accepts (tools / tests). */
  leagueFilter?: (group: BetwayGroupRef) => boolean;
  /** Also read the calendar page on full crawls (default true). */
  calendar?: boolean;
}

export class BetwayEngine extends BaseBookEngine<BetwayEvent, BetwayRef> {
  readonly id = 'betway' as const;
  private readonly client: BetwayClient;
  private readonly leagueFilter?: (group: BetwayGroupRef) => boolean;
  private readonly calendar: boolean;

  constructor(opts: BetwayEngineOptions = {}, log: Logger = silentLogger) {
    const sports = Object.keys(BETWAY_CATEGORIES) as SportKey[];
    super({ id: 'betway', sports, sportId: (s) => sports.indexOf(s) + 1, infoField: 'betway', mode: 'borrador (solo lectura de cuotas, API pública)' }, opts, log);
    this.client = opts.client ?? new BetwayClient();
    this.leagueFilter = opts.leagueFilter;
    this.calendar = opts.calendar ?? true;
  }

  protected async loadSport(sport: SportKey, ctx: LoadContext): Promise<LoadedSport<BetwayEvent>> {
    const category = BETWAY_CATEGORIES[sport as BetwaySport];
    const warn = (what: string) => (e: unknown) => this.log.warn(`[betway] ${what} skipped: ${e instanceof Error ? e.message : e}`);
    let groups = await this.client.topGroups(category);
    if (this.leagueFilter) groups = groups.filter(this.leagueFilter);
    if (!ctx.full) groups = groups.filter((g) => ctx.activeGroups?.has(hashId(groupKey(g))));
    const ids = new Set<number>();
    await Promise.all(groups.map((g) => this.client.groupEvents(category, g).then((list) => { for (const e of list) if (e.startMs >= ctx.t0 - 3 * 3600_000 && e.startMs <= ctx.windowEndMs) ids.add(e.eventId); }, warn(`league ${groupKey(g)}`))));
    if (ctx.full && this.calendar && !this.leagueFilter) await this.client.calendarEventIds(category).then((list) => { for (const id of list) ids.add(id); }, warn('calendar'));
    const headers = ids.size ? await this.client.events([...ids]) : [];
    const events: IndexedEvent[] = [];
    const raw = new Map<number, BetwayEvent>();
    const activeGroups = new Set<number>();
    for (const e of headers) {
      if (e.IsLive || e.IsOutright || e.IsVirtual || e.CategoryCName !== category) continue;
      if (e.Milliseconds < ctx.t0 - 3 * 3600_000 || e.Milliseconds > ctx.windowEndMs) continue;
      const ie = toIndexedEvent(e, sport as BetwaySport, ctx.t0);
      if (!ie || raw.has(e.Id)) continue;
      events.push(ie);
      raw.set(e.Id, e);
      activeGroups.add(hashId(groupKey(e)));
    }
    return { events, raw, activeGroups };
  }

  protected async detailsFor(ev: IndexedEvent, _raw: BetwayEvent, sport: SportKey): Promise<BetwayEventDetails> {
    return toEventDetails(ev, await this.client.eventDetails(ev.id), sport as BetwaySport);
  }

  protected refOf(details: AEventDetails, oddId: number): BetwayRef | undefined {
    return (details as BetwayEventDetails).betwayRefs?.[oddId];
  }

  protected linkFor(_sport: SportKey, raw: BetwayEvent): string {
    return eventUrl(raw.Id);
  }
}
