/**
 * Feed de fútbol de Novibet — solo lectura. Endpoints confirmados en vivo 2026-10-16 (docs/novibet.md §7):
 *
 *  - Listado "Juegos" (todos los partidos de fútbol, todas las ligas mezcladas, con popularidad):
 *      GET /spt/feed/marketviews/location/v2/4324/5117425/<dayOffset>/
 *    `dayOffset` 0=hoy (ventana rodante ~24h desde ahora), 1=mañana, 2=pasado mañana, etc. — es
 *    exactamente el offset que usan los chips "Hoy/Mañana/<día>" del sitio.
 *
 *  - Detalle de un partido (catálogo completo de mercados, por categoría):
 *      GET /spt/feed/marketviews/event/4324/<eventId>?filterAlias=<ALIAS>
 *    Sin `filterAlias` solo trae "Apuestas Principales" (~10 mercados destacados). Los alias
 *    confirmados: MAIN, GOALS, HALVES, PLAYERS, PLAYER_SPECIALS, CORNERS, CARDS, STATS, SPECIALS,
 *    ASIAN, COMBO_BETS, 10_MINUTES_MARKETS.
 *
 * No hace falta sesión de cuenta (verificado con `isAuthenticated: false`); solo la cookie de
 * Cloudflare que entrega el navegador real. `competitionOrdering` (entero bajo = liga destacada;
 * 32767 = sin prioridad explícita) es la señal de popularidad nativa de Novibet — no hace falta
 * replicar el score multi-fuente de `football/ranking.ts` (eso era para Playdoit, que no la expone).
 */
/** Lo único que el feed necesita de una sesión: un GET same-origin que devuelve JSON (NovibetSession y NovibetSlip lo cumplen). */
export interface FeedSession {
  fetchJson<T>(pathAndQuery: string): Promise<T>;
}

const CONTENT_GROUP_ID = 4324;
const SOCCER_COUPON_LOCATION_ID = 5117425;
export const SOCCER_SPORT_ID = 4372606;
/**
 * Cupón diario (todos los partidos del día, ligas mezcladas) por deporte: `dailyCouponInfo.locationId` del cupón de navegación
 * (`navigation/coupon/v2/4324/<deporte>`; recon 2026-10-22, tools/research/novibet-menu-recon.mts). Básquetbol = 4372811.
 */
export const DAILY_LOCATION = { soccer: SOCCER_COUPON_LOCATION_ID, basketball: 5117403 } as const;
export type NovibetFeedSport = keyof typeof DAILY_LOCATION;

const COMMON_QS = 'lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX';

export const MARKET_FILTER_ALIASES = ['MAIN', 'GOALS', 'HALVES', 'PLAYERS', 'PLAYER_SPECIALS', 'CORNERS', 'CARDS', 'STATS', 'SPECIALS', 'ASIAN', 'TEAMS', 'PERIODS'] as const;
export type MarketFilterAlias = (typeof MARKET_FILTER_ALIASES)[number];

export interface NovibetMatch {
  eventId: number;
  competitionId: number;
  home: string;
  away: string;
  competition: string;
  region: string;
  startDateTimeUtc: string;
  startDateTimeUnix: number;
  path: string;
  numMarkets: number;
  /** Bajo = liga destacada por Novibet; 32767 = sin prioridad explícita (ver cabecera del archivo). */
  competitionOrdering: number;
  sportradarMatchId: number | null;
  sport?: NovibetFeedSport;
  /** Se está jugando (viene del listado en vivo): `startDateTimeUtc` no es el saque real, el feed en vivo no lo trae. */
  live?: boolean;
}

interface RawLocationItem {
  eventBetContextId: number;
  /** No viene en el carrusel de populares (sí en el listado diario). */
  competitionId?: number;
  competitionCaption: string;
  regionCaption: string;
  startDateTime: string;
  startDateTimeUnix?: number;
  path: string;
  numMarkets: number;
  competitionOrdering?: number;
  sportradarMatchId: number | null;
  additionalCaptions?: { competitor1?: string; competitor2?: string };
}

interface RawLocationResponse {
  betViews?: Array<{ items?: RawLocationItem[] }>;
}

function matchesOf(raw: RawLocationResponse[]): NovibetMatch[] {
  const items = raw.flatMap((group) => group.betViews?.flatMap((bv) => bv.items ?? []) ?? []).filter((it): it is RawLocationItem => it != null);
  const seen = new Map<number, NovibetMatch>();
  for (const it of items) {
    if (seen.has(it.eventBetContextId)) continue;
    seen.set(it.eventBetContextId, {
      eventId: it.eventBetContextId,
      competitionId: it.competitionId ?? 0,
      home: it.additionalCaptions?.competitor1 ?? '',
      away: it.additionalCaptions?.competitor2 ?? '',
      competition: it.competitionCaption,
      region: it.regionCaption,
      startDateTimeUtc: it.startDateTime,
      startDateTimeUnix: it.startDateTimeUnix ?? Math.round(Date.parse(it.startDateTime) / 1000),
      path: it.path,
      numMarkets: it.numMarkets,
      competitionOrdering: it.competitionOrdering ?? 32767,
      sportradarMatchId: it.sportradarMatchId ?? null,
    });
  }
  return [...seen.values()];
}

/** Partidos de un deporte (fútbol por omisión) para un día (offset desde hoy). Una sola llamada trae todas las ligas mezcladas. */
export async function listMatches(session: FeedSession, dayOffset = 0, sport: NovibetFeedSport = 'soccer'): Promise<NovibetMatch[]> {
  const path = `/spt/feed/marketviews/location/v2/${CONTENT_GROUP_ID}/${DAILY_LOCATION[sport]}/${dayOffset}/?${COMMON_QS}&timestamp=${Date.now()}`;
  return matchesOf(await session.fetchJson<RawLocationResponse[]>(path)).map((m) => ({ ...m, sport }));
}

/**
 * Lo que se está jugando ahora, todos los deportes juntos (recon 2026-10-30, lo pide la página /apuesta-en-vivo):
 *   GET /spt/feed/marketviews/location/v2/4324/4390/ → betViews (uno por deporte) → competitions → events
 * Un partido en juego sale del listado diario, y sin este su equipo caería en el partido siguiente.
 */
const LIVE_LOCATION_ID = 4390;
const LIVE_SPORT: Record<string, NovibetFeedSport> = { SOCCER_MATCH: 'soccer', BASKETBALL_GAME: 'basketball' };

interface RawLiveResponse {
  betViews?: Array<{
    competitions?: Array<{
      competitionId?: number;
      caption: string;
      regionCaption: string;
      events?: Array<{ betContextId: number; eventSysname: string; path: string; additionalCaptions?: { competitor1?: string; competitor2?: string } }>;
    }>;
  }>;
}

export async function listLiveMatches(session: FeedSession): Promise<NovibetMatch[]> {
  const path = `/spt/feed/marketviews/location/v2/${CONTENT_GROUP_ID}/${LIVE_LOCATION_ID}/?${COMMON_QS}&timestamp=${Date.now()}`;
  const raw = await session.fetchJson<RawLiveResponse[]>(path);
  const now = new Date();
  const out: NovibetMatch[] = [];
  for (const bv of raw.flatMap((group) => group.betViews ?? [])) {
    for (const c of bv.competitions ?? []) {
      for (const e of c.events ?? []) {
        const sport = LIVE_SPORT[e.eventSysname];
        if (!sport) continue;
        out.push({
          eventId: e.betContextId,
          competitionId: c.competitionId ?? 0,
          home: e.additionalCaptions?.competitor1 ?? '',
          away: e.additionalCaptions?.competitor2 ?? '',
          competition: c.caption,
          region: c.regionCaption,
          startDateTimeUtc: now.toISOString(),
          startDateTimeUnix: Math.round(now.getTime() / 1000),
          path: e.path,
          numMarkets: 0,
          competitionOrdering: 32767,
          sportradarMatchId: null,
          sport,
          live: true,
        });
      }
    }
  }
  return out;
}

/**
 * Lo que Novibet considera «principal» en fútbol (recon en vivo 2026-10-21, tools/research/novibet-principales-recon.mts):
 *  - el carrusel «Partidos Populares de Fútbol» de la portada (~12 partidos elegidos por la casa, de varios días):
 *      GET /spt/feed/marketviews/location/v2/4324/4807908/
 *  - las «Competiciones populares» del menú de fútbol (`isPopular` en el cupón de navegación: Liga MX, Expansión, Champions,
 *    Libertadores, Sudamericana, Premier, LaLiga, Serie A, Bundesliga, Ligue 1, Primeira, Brasileirao, MLS, Liga Profesional):
 *      GET /spt/feed/navigation/coupon/v2/4324/4372606
 *    Su id (`marketViewGroupId`) NO es el `competitionId` del listado diario: se cruzan por región + nombre.
 */
const POPULAR_SOCCER_LOCATION_ID = 4807908;

export interface PopularCompetition {
  region: string | null;
  competition: string;
}

export async function listPopularMatches(session: FeedSession): Promise<NovibetMatch[]> {
  const path = `/spt/feed/marketviews/location/v2/${CONTENT_GROUP_ID}/${POPULAR_SOCCER_LOCATION_ID}/?${COMMON_QS}&timestamp=${Date.now()}`;
  return matchesOf(await session.fetchJson<RawLocationResponse[]>(path));
}

interface RawCouponNav {
  items?: Array<{ caption?: string; regionCaption?: string | null; isPopular?: boolean; marketViewGroupSysname?: string }>;
}

export async function popularCompetitions(session: FeedSession): Promise<PopularCompetition[]> {
  const raw = await session.fetchJson<RawCouponNav>(`/spt/feed/navigation/coupon/v2/${CONTENT_GROUP_ID}/${SOCCER_SPORT_ID}?${COMMON_QS}`);
  return (raw.items ?? [])
    .filter((i) => i.isPopular && i.caption && i.regionCaption) // sin región = «Anticipadas» (futuros), no son partidos
    .map((i) => ({ region: i.regionCaption ?? null, competition: i.caption! }));
}

export interface NovibetSelection {
  /** The betslip's `betInstanceId` (what `toggleitem` adds). */
  id?: string;
  code: string;
  caption: string;
  instanceCaption: string | null;
  price: number;
  oddsText: string;
  isAvailable: boolean;
}

export interface NovibetMarket {
  marketId: number;
  /** The betslip's `marketInstanceId` (equal to marketId in every payload seen; kept apart in case it differs). */
  marketInstanceId?: number;
  sysname: string;
  caption: string;
  /** Título completo del mercado tal como llega (en los mercados de jugador lleva el nombre: «Frank Boya - Remates a puerta»). */
  rawCaption: string;
  /** El «Prom.» que Novibet muestra junto al mercado (p. ej. goles 2.8, córners 10.3), si lo trae. */
  statistic: number | null;
  groupCaption: string;
  filterAlias: MarketFilterAlias;
  selections: NovibetSelection[];
}

interface RawBetItem {
  id?: string;
  code: string;
  caption: string;
  instanceCaption: string | null;
  price: number;
  oddsText: string;
  isAvailable: boolean;
}
interface RawBetView {
  marketId: number;
  marketInstanceId?: number;
  marketSysname: string;
  caption: string;
  displayCaption?: string;
  marketStatistic?: { value?: string | number } | null;
  betItems: RawBetItem[];
}
interface RawCategoryItem {
  caption: string;
  betViews?: RawBetView[];
}
interface RawEventDetail {
  marketCategories?: Array<{ sysname: string; caption: string; items?: RawCategoryItem[] }>;
  metadata?: { tournamentRound?: string };
}

/** Un filtro (categoría) del detalle de un partido. `undefined` si Novibet no trae esa categoría para este partido. */
export async function eventMarkets(session: FeedSession, eventId: number, filterAlias: MarketFilterAlias): Promise<{ markets: NovibetMarket[]; tournamentRound?: string }> {
  const path = `/spt/feed/marketviews/event/${CONTENT_GROUP_ID}/${eventId}?${COMMON_QS}&filterAlias=${filterAlias}&timestamp=${Date.now()}`;
  const raw = await session.fetchJson<RawEventDetail>(path);
  const markets: NovibetMarket[] = [];
  for (const cat of raw.marketCategories ?? []) {
    for (const item of cat.items ?? []) {
      for (const bv of item.betViews ?? []) {
        if (!bv) continue;
        // Novibet serializa una selección suspendida/no disponible como `null` dentro de betItems
        // (visto en mercados de ligas grandes con muchas props) — se descarta en vez de reventar.
        const betItems = (bv.betItems ?? []).filter((b): b is RawBetItem => b != null);
        markets.push({
          marketId: bv.marketId,
          ...(bv.marketInstanceId ? { marketInstanceId: bv.marketInstanceId } : {}),
          sysname: bv.marketSysname,
          caption: bv.displayCaption ?? bv.caption,
          rawCaption: bv.caption,
          statistic: Number.isFinite(Number(bv.marketStatistic?.value)) && bv.marketStatistic?.value !== undefined ? Number(bv.marketStatistic.value) : null,
          groupCaption: item.caption,
          filterAlias,
          selections: betItems.map((b) => ({ ...(b.id ? { id: String(b.id) } : {}), code: b.code, caption: b.caption, instanceCaption: b.instanceCaption, price: b.price, oddsText: b.oddsText, isAvailable: b.isAvailable })),
        });
      }
    }
  }
  return { markets, tournamentRound: raw.metadata?.tournamentRound };
}

/** Todas las categorías conocidas, fusionadas y sin duplicados (por marketId). Jornada incluida si Novibet la trae. */
export async function eventMarketsAll(session: FeedSession, eventId: number, aliases: readonly MarketFilterAlias[] = MARKET_FILTER_ALIASES): Promise<{ markets: NovibetMarket[]; tournamentRound?: string }> {
  const byId = new Map<number, NovibetMarket>();
  let tournamentRound: string | undefined;
  for (const alias of aliases) {
    const { markets, tournamentRound: round } = await eventMarkets(session, eventId, alias);
    tournamentRound ??= round;
    for (const m of markets) if (!byId.has(m.marketId)) byId.set(m.marketId, m);
  }
  return { markets: [...byId.values()], tournamentRound };
}
