/** Enums extracted from the Altenar WSDK bundles (see docs/investigacion/04-api-red-y-modelo-de-datos.md). */

export const OddStatus = { Open: 0, Win: 1, Lost: 2, Deleted: 4, HalfLost: 5, HalfWin: 6, Suspended: 7, Disabled: 8 } as const;
export const SelectionStatus = { Ok: 0, Suspended: 1, Incompatible: 2 } as const;
export const BetType = { Single: 0, Multiple: 1, System: 2, Teaser: 3 } as const;
export const OddsFormat = { Decimal: 0, Fractional: 1, American: 2 } as const;
export const OddsChangeAction = { AlwaysAsk: 0, AcceptHigherOdds: 1, AcceptAnyOddsChange: 2, TryAcceptInitialOdds: 3 } as const;

/** odd.typeId → meaning */
export const SelectionType = {
  Home: 1,
  Draw: 2,
  Away: 3,
  Over: 12,
  Under: 13,
  Yes: 74,
  No: 76,
  HomeOrDraw: 9,
  HomeOrAway: 10,
  DrawOrAway: 11,
  HandicapHome: 1714,
  HandicapAway: 1715,
  EuroHandicapHome: 1711,
  EuroHandicapDraw: 1712,
  EuroHandicapAway: 1713,
  None: 7,
} as const;

/** Playdoit sportId (Altenar menu id) for each supported sport key. */
export const SPORT_IDS = {
  soccer: 66,
  basketball: 67,
  tennis: 68,
  ice_hockey: 70,
  american_football: 75,
  baseball: 76,
} as const;

/** Altenar "sportTypeId" (used by GetOddsStates) per sport key. */
export const SPORT_TYPE_IDS = {
  soccer: 1,
  tennis: 4,
  basketball: 12,
  baseball: 13,
  ice_hockey: 16,
  american_football: 20,
} as const;

/** Sport ids of e-sports/virtual products that must never match a real-sport tip. */
export const ESPORT_SPORT_IDS = new Set([145, 146, 147, 148, 183]);

/** Placement / account-mutating endpoints. Blocked by default in the automation browser. */
export const FORBIDDEN_ENDPOINT_PATTERNS: RegExp[] = [
  /\/api\/widget\/placeWidget/i,
  /\/api\/widget\/placeToto/i,
  /\/api\/WidgetBetOperations\//i,
  /\/api\/SkinConfig\//i,
  /\/api\/Betslip\/reserveBet/i,
];
