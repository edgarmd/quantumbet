/**
 * Settles bets the bot did NOT place, once their event has ended: looks up the real result on the web
 * (Claude + web_search) and marks each won / lost / void. Efficient by design:
 *   - one batched request for all pending bets (not one per bet);
 *   - only bets whose event already ended, not placed by the bot, not yet settled (SQL filter);
 *   - a bet settled once is never queried again.
 *
 * The web lookup is injected (`lookup`) so the orchestration is unit-tested without the API.
 */
import type { BetStore, LegRow } from '../store/bets.js';
import type { Logger } from '../observability/logger.js';
import { silentLogger } from '../observability/logger.js';
import { KIND_LABEL, SPORT_LABEL, type MarketKind, type SportKey } from '../model/market.js';

export type Verdict = 'won' | 'lost' | 'void' | 'unknown';

/** One bet described for the web lookup (what is needed to judge won/lost). */
export interface VerifyItem {
  id: string;
  sport: string;
  event: string;
  startsAt: string | null;
  /** "Total de goles: Más de 2.5", "Ganador: Países Bajos", "Hándicap: Bélgica -1" … */
  selection: string;
  parlay: boolean;
}

export interface VerdictRow {
  id: string;
  result: Verdict;
  detail?: string;
}

export type LookupFn = (items: VerifyItem[]) => Promise<VerdictRow[]>;

function legDescription(l: LegRow): string {
  const kind = KIND_LABEL[(l.market_kind ?? '') as MarketKind] ?? l.market_kind ?? 'mercado';
  const pick = l.raw_selection || [l.odd_name, l.side, l.team, l.player, l.value, l.line].filter((x) => x !== null && x !== undefined && x !== '').join(' ');
  return `${kind}: ${pick}`.trim();
}

export function toItem(bet: { id: string; type: string; starts_at: string | null }, legs: LegRow[]): VerifyItem {
  const first = legs[0];
  const sport = SPORT_LABEL[(first?.sport ?? '') as SportKey] ?? first?.sport ?? '';
  const event = first?.event_name || first?.event_text || 'evento';
  const selection = bet.type === 'parlay' ? legs.map(legDescription).join(' + ') : legDescription(first ?? ({} as LegRow));
  return { id: bet.id, sport, event, startsAt: bet.starts_at, selection, parlay: bet.type === 'parlay' };
}

export class ResultVerifier {
  constructor(private readonly bets: BetStore, private readonly lookup: LookupFn, private readonly log: Logger = silentLogger) {}

  /** Verifies up to `limit` finished, unsettled, non-bot bets in one lookup. Returns how many settled. */
  async run(opts: { now?: number; graceMs?: number; limit?: number } = {}): Promise<{ checked: number; settled: number }> {
    const now = opts.now ?? Date.now();
    // only events that ended a while ago (a match lasts ~2 h; wait longer so the final result is public)
    const before = new Date(now - (opts.graceMs ?? 3 * 3600_000)).toISOString();
    const pending = this.bets.pendingVerification(before, opts.limit ?? 30);
    if (!pending.length) return { checked: 0, settled: 0 };
    const items = pending.map((p) => {
      const g = this.bets.get(p.id);
      return g ? toItem(g.bet, g.legs) : { id: p.id, sport: '', event: p.title, startsAt: p.startsAt, selection: p.title, parlay: false };
    });
    let verdicts: VerdictRow[] = [];
    try {
      verdicts = await this.lookup(items);
    } catch (e) {
      this.log.warn(`[verify] lookup failed: ${e instanceof Error ? e.message : e}`);
      return { checked: items.length, settled: 0 };
    }
    let settled = 0;
    const byId = new Map(verdicts.map((v) => [v.id, v]));
    for (const it of items) {
      const v = byId.get(it.id);
      if (!v || v.result === 'unknown') continue;
      this.bets.setResult(it.id, v.result, 'web');
      this.bets.log(it.id, 'result_verified', { result: v.result, detail: v.detail });
      settled++;
    }
    this.log.info(`[verify] ${settled}/${items.length} apuestas verificadas por web`);
    return { checked: items.length, settled };
  }
}
