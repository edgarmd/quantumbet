/** Types of the public Altenar sportsbook feed used by Playdoit (integration `playdoit2`). */

export interface AOdd {
  id: number;
  typeId: number;
  name: string;
  price: number;
  oddStatus: number;
  competitorId?: number;
  isMB?: boolean;
  isDBB?: boolean;
  offers?: Array<{ type: number; parameter?: number }>;
}

export interface AMarket {
  id: number;
  typeId: number;
  sportMarketId?: number;
  name: string;
  oddIds: number[];
  /** Line ("special value") for totals/handicaps, e.g. "2.5", "-4.5". Present in list payloads. */
  sv?: string;
  sn?: string;
  variant?: number;
}

export interface AEvent {
  id: number;
  name: string;
  sportId: number;
  catId: number;
  champId: number;
  startDate: string;
  status: number;
  competitorIds: number[];
  marketIds: number[];
  liveTime?: string;
  score?: number[];
  extId?: string;
  code?: number;
  isBooked?: boolean;
  isParlay?: boolean;
  offers?: Array<{ type: number; parameter?: number }>;
  mc?: number;
  [k: string]: unknown;
}

export interface ASport {
  id: number;
  typeId: number;
  name: string;
  iconName?: string;
  catIds?: number[];
  count?: number;
  hasLiveEvents?: boolean;
}

export interface ACategory {
  id: number;
  name: string;
  iso?: string;
  champIds?: number[];
  hasLiveEvents?: boolean;
}

export interface AChamp {
  id: number;
  name: string;
  offers?: Array<{ type: number; parameter?: number }>;
  hasLiveEvents?: boolean;
}

export interface ACompetitor {
  id: number;
  name: string;
  abbreviation?: string;
  [k: string]: unknown;
}

/** Normalized list payload shared by GetEventsByChamp / GetUpcoming / GetLivenow / GetEventsByOdds / SearchEvents. */
export interface AListResponse {
  events: AEvent[];
  markets?: AMarket[];
  odds?: AOdd[];
  sports?: ASport[];
  categories?: ACategory[];
  champs?: AChamp[];
  competitors?: ACompetitor[];
  pageCount?: number;
  page?: number;
}

export interface ADetailsMarket {
  id: number;
  typeId: number;
  sportMarketId?: number;
  name: string;
  desktopOddIds: Array<number | number[]>;
  mobileOddIds?: Array<number | number[]>;
  variant?: number;
  sv?: string;
  so?: number;
  isBB?: boolean;
  competitorId?: number;
  shortName?: string;
  childName?: string;
}

export interface AEventDetails {
  id: number;
  feedEventId?: number;
  name: string;
  startDate: string;
  sport: ASport;
  champ: AChamp;
  category: ACategory;
  competitors: ACompetitor[];
  marketGroups: Array<{ id: number; name: string; type: number; marketIds: number[] }>;
  markets: ADetailsMarket[];
  childMarkets: ADetailsMarket[];
  odds: AOdd[];
  liveTime?: string;
  score?: number[];
  [k: string]: unknown;
}

export interface AOddState {
  id: number;
  price: number;
  oddStatus: number;
  isLive: boolean;
  intSelectionId?: number;
  intEventId?: number;
}

export interface ASportMenu {
  sports: ASport[];
  categories: ACategory[];
  champs: AChamp[];
}

export interface OddStateQuery {
  oddId: number;
  price: number;
  eventId: number;
  marketTypeId: number;
  selectionTypeId: number;
  sportTypeId: number;
  spov?: string;
}
