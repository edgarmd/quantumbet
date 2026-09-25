/**
 * Transparent relevance score (0–100) for upcoming football matches. Every component comes from an
 * observable source; a component that is not available simply adds nothing. See docs/football-events.md.
 *
 *   top      +25  operator's featured events (GetTopEvents)
 *   highlight +15 operator's highlights (GetHighlights)
 *   popular  +10  where people bet (GetPopularBets)
 *   favourite +10 operator's favourite leagues (GetFavouritesChamps)
 *   tier     +30/+18/+8  editable league tiers; unlisted leagues → menu order, up to +10
 *   depth    up to +20  number of markets offered (log scale; ~300+ markets = 20)
 *   history  up to +10  QuantumBet's own data: how often the teams were seen / bet on
 *   penalties youth −15 · reserves −15 · women −10 (flags, not exclusions)
 */
import { normalizeName } from '../catalog/normalize.js';
import { norm } from '../markets/text.js';
import { LEAGUE_TIERS, TIER_POINTS } from './league-tiers.js';

export interface RankInput {
  id: number;
  league: string;
  category: string;
  champId: number;
  marketCount: number;
  home: string;
  away: string;
  homeId?: number;
  awayId?: number;
  top?: boolean;
  highlight?: boolean;
  popular?: boolean;
  favourite?: boolean;
  /** Position of the category / champ in the operator's sport menu (0 = first). */
  menu?: { cat: number; champ: number };
  teamSeen?: number;
  teamBets?: number;
}

export interface RankResult {
  score: number;
  components: Record<string, number>;
  flags: string[];
  tier?: 1 | 2 | 3;
}

const key = (category: string, league: string) => `${norm(category)} / ${norm(league)}`;
const TIER_INDEX = new Map<string, 1 | 2 | 3>();
for (const t of [1, 2, 3] as const) for (const n of LEAGUE_TIERS[t]) { const [c, l] = n.split(' / '); TIER_INDEX.set(key(c!, l!), t); }

/** Tier of a league identified by its menu category (country/region) AND name. */
export function leagueTier(category: string, league: string): 1 | 2 | 3 | undefined {
  return TIER_INDEX.get(key(category, league));
}

export function rank(e: RankInput): RankResult {
  const c: Record<string, number> = {};
  const flags: string[] = [];
  if (e.top) c.top = 25;
  if (e.highlight) c.highlight = 15;
  if (e.popular) c.popular = 10;
  if (e.favourite) c.favourite = 10;
  const tier = leagueTier(e.category, e.league);
  if (tier) c.tier = TIER_POINTS[tier];
  else if (e.menu) c.menu = +(10 * Math.exp(-e.menu.cat / 6) * Math.exp(-e.menu.champ / 3)).toFixed(1);
  if (e.marketCount > 0) c.depth = +Math.min(20, (20 * Math.log10(1 + e.marketCount)) / Math.log10(301)).toFixed(1);
  const hist = Math.min(5, Math.log2(1 + (e.teamSeen ?? 0))) + Math.min(5, e.teamBets ?? 0);
  if (hist > 0) c.history = +hist.toFixed(1);
  const hn = normalizeName(e.home);
  const an = normalizeName(e.away);
  const lg = e.league.toLowerCase();
  if (hn.flags.youth || an.flags.youth || /\bsub[\s-]?\d{2}|\bu\d{2}\b|juvenil/.test(lg)) { c.youth = -15; flags.push('juvenil'); }
  if (hn.flags.reserve || an.flags.reserve) { c.reserve = -15; flags.push('reservas'); }
  if (hn.flags.women || an.flags.women || /femenil|femenin|women|mujeres/.test(lg)) { c.women = -10; flags.push('femenil'); }
  if (/amistos|friendl/.test(lg)) flags.push('amistoso');
  const score = Math.max(0, Math.min(100, Object.values(c).reduce((a, b) => a + b, 0)));
  return { score: +score.toFixed(1), components: c, flags, tier };
}
