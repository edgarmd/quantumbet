import type { AltenarClient } from '../altenar/client.js';
import type { AEventDetails, AMarket, AOdd } from '../altenar/types.js';
import type { IndexedEvent } from '../catalog/event-index.js';
import { teamSimilarity } from '../catalog/normalize.js';
import { EngineError } from '../engine/errors.js';
import type { BetRequest, Side } from '../model/bet.js';
import type { Orientation } from './event-resolver.js';
import { marketSpec, type MarketSpec } from './market-catalog.js';

export interface SelectionMatch {
  oddId: number;
  odd: AOdd;
  market: { id: number; typeId: number; name: string; sv?: string };
  side: Side;
  line?: number;
  source: 'index' | 'details' | 'hint';
  warnings: string[];
}

const FLIP: Partial<Record<Side, Side>> = { home: 'away', away: 'home', home_or_draw: 'draw_or_away', draw_or_away: 'home_or_draw' };
const EPS = 1e-6;

/** Line embedded in an odd name: "Más de 2.5" → 2.5, "GB Packers (-4.5)" → -4.5, "Xolos (+0)" → 0. */
export function parseLine(oddName: string, kind: 'total' | 'handicap'): number | undefined {
  const s = oddName.replace(/\s+/g, ' ').trim();
  if (kind === 'handicap') {
    const m = s.match(/\(([+-]?\d+(?:[.,]\d+)?)\)\s*$/);
    return m ? Number(m[1]!.replace(',', '.')) : undefined;
  }
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*$/);
  return m ? Number(m[1]!.replace(',', '.')) : undefined;
}

/** Expected odd line for the bet. Handicap lines are from the selection's point of view. */
function oddLineMatches(odd: AOdd, market: { sv?: string }, spec: MarketSpec, side: Side, line: number | undefined): boolean {
  if (!spec.lineKind || line === undefined) return true;
  const parsed = parseLine(odd.name, spec.lineKind);
  if (parsed !== undefined) return Math.abs(parsed - line) < EPS;
  if (market.sv === undefined) return false;
  // sv can be composite: "7.5|1" (quarter totals: line|period), "1|12.5" (tennis set totals: set|line)
  const parts = String(market.sv).split('|').map(Number).filter((x) => !Number.isNaN(x));
  if (spec.lineKind === 'total') return parts.some((p) => Math.abs(p - line) < EPS);
  // handicap sv refers to the home side
  return parts.some((p) => Math.abs((side === 'home' ? p : -p) - line) < EPS);
}

/**
 * Resolves (market kind, period, side, line) to one oddId on a resolved event. Uses the markets kept in
 * the warm index first (main lines) and falls back to GetEventDetails for alternative lines/markets.
 */
export class MarketResolver {
  constructor(private readonly client: AltenarClient) {}

  /**
   * Decide the effective side. A team name that clearly points to one side wins (for home/away,
   * double chance "team or draw" and team totals); otherwise the tip's own frame is mapped onto the
   * event through `orientation`.
   */
  effectiveSide(bet: BetRequest, ev: IndexedEvent, orientation: Orientation): { side: Side; team?: 'home' | 'away'; warnings: string[] } {
    const warnings: string[] = [];
    let side = bet.selection.side;
    let team = bet.market.team;
    const named = bet.selection.team;
    let which: 'home' | 'away' | undefined;
    if (named) {
      const sh = teamSimilarity(named, ev.home.norm);
      const sa = teamSimilarity(named, ev.away.norm);
      which = sh - sa > 0.15 ? 'home' : sa - sh > 0.15 ? 'away' : undefined;
    }
    if (which) {
      let want: Side = side;
      if (side === 'home' || side === 'away') want = which;
      else if (side === 'home_or_draw' || side === 'draw_or_away') want = which === 'home' ? 'home_or_draw' : 'draw_or_away';
      if (want !== side) warnings.push(`side corrected ${side}→${want} from team "${named}"`);
      side = want;
      // market.team is expressed in the tip's frame; the named team is authoritative
      if (bet.market.kind === 'team_total') team = which;
      return { side, team, warnings };
    }
    if (orientation === 'swapped') {
      const f = FLIP[side];
      if (f) {
        warnings.push(`tip orientation swapped: side ${side}→${f}`);
        side = f;
      }
      if (team) team = team === 'home' ? 'away' : 'home';
    }
    return { side, team, warnings };
  }

  async resolve(bet: BetRequest, ev: IndexedEvent, orientation: Orientation): Promise<SelectionMatch> {
    const { side, team, warnings } = this.effectiveSide(bet, ev, orientation);
    const spec = marketSpec(bet.sport, bet.market.kind, bet.market.period, team);
    if (!spec) {
      const why = bet.market.kind === 'team_total' && !team ? ' (team_total needs market.team or selection.team)' : '';
      throw new EngineError('MARKET_NOT_SUPPORTED', `${bet.sport}/${bet.market.kind}/${bet.market.period} not in catalog${why}`);
    }
    const oddTypes = spec.sides[side];
    if (!oddTypes) throw new EngineError('SELECTION_NOT_FOUND', `side "${side}" not valid for ${bet.market.kind}`, { retryable: false });
    const line = bet.selection.line;

    // 1) index (main markets)
    const fromIndex = this.findInList(ev.markets, ev.odds, spec, oddTypes, side, line);
    if (fromIndex.hit) return { ...fromIndex.hit, side, line, source: 'index', warnings };

    // 2) event details (alternative lines / non-header markets)
    const details = await this.client.eventDetails(ev.id);
    const fromDetails = this.findInDetails(details, spec, oddTypes, side, line);
    if (fromDetails.hit) return { ...fromDetails.hit, side, line, source: 'details', warnings };

    const lines = [...new Set([...fromIndex.lines, ...fromDetails.lines])].sort((a, b) => a - b);
    if (fromIndex.marketSeen || fromDetails.marketSeen) {
      if (spec.lineKind && line !== undefined) {
        throw new EngineError('LINE_NOT_FOUND', `line ${line} not offered for ${bet.market.kind} (${side})`, { details: { available: lines } });
      }
      throw new EngineError('SELECTION_NOT_FOUND', `selection ${side} not found in ${bet.market.kind}`);
    }
    throw new EngineError('MARKET_NOT_FOUND', `${bet.market.kind}/${bet.market.period} not offered for "${ev.name}"`, { details: { typeIds: spec.typeIds } });
  }

  private findInList(markets: AMarket[], odds: Map<number, AOdd>, spec: MarketSpec, oddTypes: number[], side: Side, line?: number) {
    const lines: number[] = [];
    let marketSeen = false;
    for (const typeId of spec.typeIds) {
      for (const mk of markets) {
        if (mk.typeId !== typeId || (spec.namePattern && !spec.namePattern.test(mk.name))) continue;
        marketSeen = true;
        for (const oid of mk.oddIds) {
          const o = odds.get(oid);
          if (!o || !oddTypes.includes(o.typeId)) continue;
          if (spec.lineKind) { const l = parseLine(o.name, spec.lineKind); if (l !== undefined) lines.push(l); }
          if (oddLineMatches(o, mk, spec, side, line)) {
            return { hit: { oddId: o.id, odd: o, market: { id: mk.id, typeId: mk.typeId, name: mk.name, sv: mk.sv } }, lines, marketSeen };
          }
        }
      }
    }
    return { hit: undefined, lines, marketSeen };
  }

  private findInDetails(d: AEventDetails, spec: MarketSpec, oddTypes: number[], side: Side, line?: number) {
    const odds = new Map(d.odds.map((o) => [o.id, o]));
    const lines: number[] = [];
    let marketSeen = false;
    for (const typeId of spec.typeIds) {
      for (const mk of [...d.markets, ...d.childMarkets]) {
        if (mk.typeId !== typeId || (spec.namePattern && !spec.namePattern.test(mk.name))) continue;
        marketSeen = true;
        const ids = (mk.desktopOddIds ?? []).flatMap((r) => (Array.isArray(r) ? r : [r]));
        for (const oid of ids) {
          const o = odds.get(oid);
          if (!o || !oddTypes.includes(o.typeId)) continue;
          if (spec.lineKind) { const l = parseLine(o.name, spec.lineKind); if (l !== undefined) lines.push(l); }
          if (oddLineMatches(o, mk, spec, side, line)) {
            return { hit: { oddId: o.id, odd: o, market: { id: mk.id, typeId: mk.typeId, name: mk.name, sv: mk.sv } }, lines, marketSeen };
          }
        }
      }
    }
    return { hit: undefined, lines, marketSeen };
  }
}
