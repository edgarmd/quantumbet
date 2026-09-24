import type { AListResponse, AMarket, AOdd, AEvent } from '../altenar/types.js';
import { EngineError } from '../engine/errors.js';

/** Object shape the WSDK betslip stores per selection (see docs/investigacion/05). */
export interface WsdkSelection {
  odd: AOdd;
  market: AMarket;
  event: AEvent;
  championship: unknown;
  category: unknown;
  sport: unknown;
  competitors: unknown[];
  widgetInfo: { widget: number; page: null; tabIndex: null; tipsterId: null; suggestionType: null };
}

export interface Snapshot {
  odd: AOdd;
  market: AMarket;
  event: AEvent;
  selection: WsdkSelection;
}

/**
 * Builds the betslip selection object for `oddId` from a normalized list payload (the response of
 * GetEventsByOdds, identical to what the widget itself uses in `set({ oddIds })`).
 */
export function buildSnapshot(payload: AListResponse, oddId: number): Snapshot {
  const odd = payload.odds?.find((o) => o.id === oddId);
  if (!odd) throw new EngineError('SELECTION_NOT_FOUND', `odd ${oddId} not returned by GetEventsByOdds (closed or removed)`);
  const market = payload.markets?.find((m) => m.oddIds.includes(oddId));
  if (!market) throw new EngineError('MARKET_NOT_FOUND', `market for odd ${oddId} not returned`);
  const event = payload.events.find((e) => e.marketIds.includes(market.id));
  if (!event) throw new EngineError('EVENT_NOT_OPEN', `event for odd ${oddId} not returned`);
  const selection: WsdkSelection = {
    odd,
    market,
    event,
    championship: payload.champs?.find((c) => c.id === event.champId),
    category: payload.categories?.find((c) => c.id === event.catId),
    sport: payload.sports?.find((s) => s.id === event.sportId),
    competitors: event.competitorIds.map((id) => payload.competitors?.find((c) => c.id === id)).filter(Boolean),
    widgetInfo: { widget: 30, page: null, tabIndex: null, tipsterId: null, suggestionType: null },
  };
  if (!selection.championship || !selection.sport) {
    throw new EngineError('STRUCTURE_CHANGED', 'GetEventsByOdds payload missing sport/championship entities', { details: { keys: Object.keys(payload) } });
  }
  return { odd, market, event, selection };
}
