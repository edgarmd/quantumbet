/**
 * Canonical market ↔ Ivibet mapping, P0 (tennis only so far). Confirmed live 2026-10-01 by adding/
 * removing real selections with a deny-by-default network guard (see docs/casas-de-apuestas.md §1.1.1):
 *
 *   kind        ivibet name        marketId  vendorMarketId  outcomes
 *   moneyline   "Ganador"          910       186             competitor1=4, competitor2=5 (specifiers: "")
 *   total       "Partidos totales" 711       189             over=12, under=13 (specifiers: "total=<line>")
 *   handicap    "Hándicap de juego" 1081     187             NOT YET CONFIRMED — wasn't offered live for
 *                                                             the match tested. Values below are the best-
 *                                                             effort guess by analogy with moneyline
 *                                                             (competitor1/competitor2 outcomes) and the
 *                                                             totals specifier convention ("hcp=<line>").
 *                                                             `ivibetName` (used for DOM matching) is
 *                                                             confirmed from the public catalog regardless;
 *                                                             only `outcomeId`/`specifiers` need live
 *                                                             confirmation before this market is used to
 *                                                             build a real coupon/add request.
 *
 * `marketId`/`vendorMarketId` are kept for documentation/validation (e.g. a future SafetyGuard
 * allowlist), not for building requests by hand — in practice a real selection is added by clicking
 * the matching DOM element (see page-reader.ts), the same way a human would.
 */
import type { MarketKind } from '../../model/market.js';

export interface IvibetMarketMapping {
  kind: MarketKind;
  /** Exact Spanish section name as rendered on ivibettnow.com — used to locate the DOM section. */
  ivibetName: string;
  marketId: number;
  vendorMarketId: string;
  outcomes: { competitor1: number; competitor2: number };
  specifierKey: 'hcp' | 'total' | null;
  confirmed: boolean;
}

export const IVIBET_TENNIS_MARKETS: IvibetMarketMapping[] = [
  { kind: 'moneyline', ivibetName: 'Ganador', marketId: 910, vendorMarketId: '186', outcomes: { competitor1: 4, competitor2: 5 }, specifierKey: null, confirmed: true },
  { kind: 'total', ivibetName: 'Partidos totales', marketId: 711, vendorMarketId: '189', outcomes: { competitor1: 12, competitor2: 13 }, specifierKey: 'total', confirmed: true },
  { kind: 'handicap', ivibetName: 'Hándicap de juego', marketId: 1081, vendorMarketId: '187', outcomes: { competitor1: 4, competitor2: 5 }, specifierKey: 'hcp', confirmed: false },
];

export function findMapping(sport: 'tennis', kind: MarketKind): IvibetMarketMapping | undefined {
  if (sport !== 'tennis') return undefined;
  return IVIBET_TENNIS_MARKETS.find((m) => m.kind === kind);
}

export function mappingByIvibetName(sport: 'tennis', name: string): IvibetMarketMapping | undefined {
  if (sport !== 'tennis') return undefined;
  const norm = name.trim().toLowerCase();
  return IVIBET_TENNIS_MARKETS.find((m) => m.ivibetName.toLowerCase() === norm);
}
