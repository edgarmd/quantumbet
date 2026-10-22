/**
 * NovibetEngine — DRAFT-only resolution over Novibet México's feed (feed.ts, read through a real-browser
 * `NovibetSession` because Cloudflare rejects plain HTTP — docs/novibet.md §2). A pick is resolved to an event, a
 * market and a selection with its current price; the human places the bet. No login, no betslip here.
 * Shared machinery lives in `BaseBookEngine`; this class knows how to index Novibet (one feed call per day offset →
 * every soccer match of that day, all leagues mixed) and read one event's markets (one call per category alias).
 *
 * Soccer and basketball (2026-10-22): the two daily coupons feed.ts reads (DAILY_LOCATION).
 */
import type { AEventDetails } from '../../altenar/types.js';
import { EngineError } from '../../engine/errors.js';
import type { IndexedEvent } from '../../catalog/event-index.js';
import type { SportKey } from '../../model/market.js';
import type { BetResult, LegOutcome } from '../../model/result.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { BaseBookEngine, type BaseEngineOptions, type LoadContext, type LoadedSport } from '../kit/base-engine.js';
import { toEventDetails, toIndexedEvent, type NovibetEventDetails, type NovibetRef } from './convert.js';
import { eventMarketsAll, listMatches, type FeedSession, type MarketFilterAlias, type NovibetFeedSport, type NovibetMatch } from './feed.js';
import { NovibetSession } from './session.js';

/** Tabs that hold what markets.ts maps (main lines, goals/team totals, halves, corners, cards, shots in STATS); PLAYERS/SPECIALS/ASIAN/… have nothing mapped. */
const MAPPED_ALIASES: readonly MarketFilterAlias[] = ['MAIN', 'GOALS', 'HALVES', 'CORNERS', 'CARDS', 'STATS'];
/** Basketball: winner/handicaps/totals (MAIN), 1st half (HALVES) and the other team-total lines (TEAMS). */
const BASKETBALL_ALIASES: readonly MarketFilterAlias[] = ['MAIN', 'HALVES', 'TEAMS'];
const FEED_SPORT = (s: SportKey): NovibetFeedSport => (s === 'basketball' ? 'basketball' : 'soccer');
/** Novibet takes the pre-match markets down about 2 min before kickoff; refuse a little earlier. */
const LIVE_SOON_MS = 3 * 60_000;
export const NOVIBET_SPORTS_URL = 'https://www.novibet.mx/apuestas-deportivas';
/** The event page (confirmed in the UI 2026-10-16): `/apuestas-deportivas/<feed path>/e<eventId>`, feed path = `matches/<slug>`. */
export const matchUrl = (m: Pick<NovibetMatch, 'path' | 'eventId'>): string => `${NOVIBET_SPORTS_URL}/${m.path}/e${m.eventId}`;

/** A resolved Novibet leg carries the reference of its selection and the sportsbook link. */
export interface NovibetLegInfo {
  ref?: NovibetRef;
  url: string;
}
export const novibetInfoOf = (r: BetResult): NovibetLegInfo[] => r.legs.map((l) => (l as LegOutcome & { novibet?: NovibetLegInfo }).novibet).filter((x): x is NovibetLegInfo => !!x);

export interface NovibetEngineOptions extends BaseEngineOptions {
  /** Inject a session (tests / sharing one browser); otherwise the engine opens and owns its own. */
  session?: FeedSession;
  /** Market categories read per event. Default: the ones holding markets markets.ts can map (5 calls instead of 10 per match). */
  aliases?: readonly MarketFilterAlias[];
}

export class NovibetEngine extends BaseBookEngine<NovibetMatch, NovibetRef> {
  readonly id = 'novibet' as const;
  private readonly session: FeedSession;
  private readonly ownsSession: boolean;
  private readonly aliases?: readonly MarketFilterAlias[];

  constructor(opts: NovibetEngineOptions = {}, log: Logger = silentLogger) {
    super({ id: 'novibet', sports: ['soccer', 'basketball'], sportId: (s) => (s === 'basketball' ? 2 : 1), infoField: 'novibet', mode: 'borrador (solo lectura de cuotas, navegador real por Cloudflare)' }, opts, log);
    this.ownsSession = !opts.session;
    this.session = opts.session ?? new NovibetSession({}, log);
    this.aliases = opts.aliases;
  }

  protected async loadSport(sport: SportKey, ctx: LoadContext): Promise<LoadedSport<NovibetMatch>> {
    // offset 0 = rolling ~24 h from now, 1 = tomorrow, … : enough days to cover the window
    const days = Math.max(1, Math.ceil((ctx.windowEndMs - ctx.t0) / (24 * 3600_000)));
    const events: IndexedEvent[] = [];
    const raw = new Map<number, NovibetMatch>();
    const activeGroups = new Set<number>();
    for (let offset = 0; offset <= days; offset++) {
      const matches = await listMatches(this.session, offset, FEED_SPORT(sport)).catch((e) => {
        this.log.warn(`[novibet] ${sport} day +${offset} skipped: ${e instanceof Error ? e.message : e}`);
        return [] as NovibetMatch[];
      });
      for (const m of matches) {
        if (raw.has(m.eventId)) continue;
        const ie = toIndexedEvent(m, ctx.t0, FEED_SPORT(sport));
        if (!ie || ie.startMs < ctx.t0 - 3 * 3600_000 || ie.startMs > ctx.windowEndMs) continue;
        events.push(ie);
        raw.set(m.eventId, m);
        activeGroups.add(m.competitionId);
      }
    }
    return { events, raw, activeGroups };
  }

  protected async detailsFor(ev: IndexedEvent, _raw: NovibetMatch, sport: SportKey): Promise<NovibetEventDetails> {
    // Novibet moves a match to «en vivo» ~2 min before kickoff and the pre-match markets vanish from the page, even
    // if the feed still lists them for a few minutes (seen live 2026-10-16: the cupón could not find them)
    if (ev.startMs - this.opts.now() < LIVE_SOON_MS) throw new EngineError('EVENT_NOT_OPEN', `Novibet: «${ev.name}» arranca en menos de ${LIVE_SOON_MS / 60_000} min y la casa lo pasa a en vivo: ya no ofrece el mercado pre-partido`, { stage: 'novibet.details', retryable: false });
    const { markets } = await eventMarketsAll(this.session, ev.id, this.aliases ?? (sport === 'basketball' ? BASKETBALL_ALIASES : MAPPED_ALIASES));
    return toEventDetails(ev, markets);
  }

  protected refOf(details: AEventDetails, oddId: number): NovibetRef | undefined {
    return (details as NovibetEventDetails).novibetRefs?.[oddId];
  }

  protected linkFor(_sport: SportKey, raw: NovibetMatch): string {
    return matchUrl(raw);
  }

  override async stop(): Promise<void> {
    await super.stop();
    if (this.ownsSession) await (this.session as NovibetSession).stop();
  }
}
