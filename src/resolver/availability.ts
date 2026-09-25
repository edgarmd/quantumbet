import { decimalToAmericanDisplay } from '../altenar/odds.js';
import { selectionLabel, type MarketKind, type Period, type Side } from '../model/market.js';
import type { AvailabilityReport, MarketOption } from '../model/result.js';
import type { FamilyOption } from './selection-resolver.js';

export interface Requested {
  kind: MarketKind;
  period: Period;
  side?: Side;
  line?: number;
  player?: string;
  value?: string;
  team?: string;
}

/** Last known state of the requested selection (odds memory). */
export type LastKnownLookup = (q: { eventId: number; typeIds: number[]; oddTypeIds?: number[]; side?: Side; line?: number; player?: string; label?: string }) => AvailabilityReport['lastKnown'] | undefined;

const SIDE_ORDER: Side[] = ['home', 'draw', 'away', 'over', 'under', 'yes', 'no', 'home_or_draw', 'home_or_away', 'draw_or_away', 'odd', 'even', 'first', 'anytime', 'last'];

export function toOption(o: FamilyOption): MarketOption {
  return { label: o.label, oddId: o.oddId, side: o.side, line: o.line, player: o.player, priceDecimal: o.odd.price, priceAmerican: decimalToAmericanDisplay(o.odd.price), open: o.open };
}

/**
 * Build the report shown when the requested selection is not offered: market found (or not), what
 * was asked, and every option currently offered in that market family, sorted by side then line.
 * For player markets only the requested player's options (or the nearest players) are listed.
 */
export function buildAvailability(args: {
  event: { id: number; name: string };
  requested: Requested;
  reason: AvailabilityReport['reason'];
  options: FamilyOption[];
  marketFound?: { typeId: number; name: string } | null;
  typeIds: number[];
  /** odd.typeIds of the requested side (narrows the last-known lookup). */
  oddTypeIds?: number[];
  lastKnown?: LastKnownLookup;
  limit?: number;
}): AvailabilityReport {
  const { requested: r } = args;
  let opts = dedupe(args.options);
  if (r.player) {
    const same = opts.filter((o) => o.player && o.player.toLowerCase() === r.player!.toLowerCase());
    if (same.length) opts = same;
  }
  opts.sort((a, b) => SIDE_ORDER.indexOf(a.side ?? 'home') - SIDE_ORDER.indexOf(b.side ?? 'home') || (a.line ?? 0) - (b.line ?? 0) || a.label.localeCompare(b.label));
  const label = selectionLabel(r.kind, { side: r.side, team: r.team, line: r.line, player: r.player, value: r.value });
  const report: AvailabilityReport = {
    event: args.event,
    marketFound: args.marketFound ?? (args.options[0] ? { typeId: args.options[0].market.typeId, name: args.options[0].market.name.replace(/\s+/g, ' ').trim() } : null),
    requested: { kind: r.kind, period: r.period, side: r.side, line: r.line, player: r.player, value: r.value, label },
    reason: args.reason,
    available: opts.slice(0, args.limit ?? 40).map(toOption),
  };
  const lk = args.lastKnown?.({ eventId: args.event.id, typeIds: args.typeIds, oddTypeIds: args.oddTypeIds, side: r.side, line: r.line, player: r.player, label });
  if (lk) report.lastKnown = lk;
  return report;
}

function dedupe(options: FamilyOption[]): FamilyOption[] {
  const seen = new Set<number>();
  return options.filter((o) => (seen.has(o.oddId) ? false : (seen.add(o.oddId), true)));
}
