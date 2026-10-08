/**
 * Betway market → the Altenar/UOF market and selection ids of src/markets/catalog (the SAME markets Playdoit and
 * Ivibet expose). Pure functions, driven by the three things Betway puts on every market:
 *   MarketCName   a slug with the period and team folded in: `-1st-half-----total-goals---2-5`,
 *                 `-puebla---total-goals---0-5`, `both-teams-to-score`, `-point-spread---3`…
 *   Handicap      the line (total / handicap from the home side)
 *   outcome.TeamCName   `--home-team-` · `--away-team-` · `draw` · `over` · `under` · `yes` · `no` · `1x` …
 * Verified on live events 2026-10-08 (soccer: Liga MX, Premier, La Liga, Bundesliga, Serie A, MLS; basketball:
 * NBA/WNBA; baseball: MLB; tennis: ATP; NFL). A market not in the table is NOT offered — never guessed.
 *
 * Not offered by Betway (so not mapped): soccer 2-way Asian handicap, match total cards, clean sheet; player markets are
 * out of scope on purpose (Ivibet does not map them either). Hockey is pending a live NHL event to verify its slugs.
 */
import type { SportKey } from '../../model/market.js';
import { oddName } from '../ivibet/convert.js';
import type { BetwayEvent, BetwayMarket, BetwayOutcome } from './client.js';

export type BetwaySport = Extract<SportKey, 'soccer' | 'basketball' | 'tennis' | 'baseball' | 'american_football'>;
/** Betway's category slug per sport. */
export const BETWAY_CATEGORIES: Record<BetwaySport, string> = { soccer: 'soccer', basketball: 'basketball', tennis: 'tennis', baseball: 'baseball', american_football: 'american-football' };

type Period = 'full' | 'h1' | 'h2';
type Triple = { full: number; h1: number; h2: number };

/** Soccer market type ids by period (src/markets/catalog/soccer.ts). */
const SOC = {
  match: { full: 1, h1: 60, h2: 83 } as Triple,
  dc: { full: 10, h1: 63, h2: 85 } as Triple,
  dnb: { full: 11, h1: 64, h2: 86 } as Triple,
  total: { full: 18, h1: 68, h2: 90 } as Triple,
  btts: { full: 29, h1: 75, h2: 95 } as Triple,
  euro: { full: 14, h1: 65, h2: 87 } as Triple,
  oddEven: { full: 26, h1: 74, h2: 94 } as Triple,
  correct: { full: 45, h1: 81, h2: 98 } as Triple,
  corners: { full: 166, h1: 177, h2: 0 } as Triple,
  teamTotal: { home: { full: 19, h1: 69, h2: 91 } as Triple, away: { full: 20, h1: 70, h2: 92 } as Triple },
  winToNil: { home: 33, away: 34 },
  htft: 47,
  resultBtts: 35,
  totalBtts: 36,
};
/** Other sports (full game only): [moneyline, handicap, total, home team total, away team total]. */
const OTHER: Record<Exclude<BetwaySport, 'soccer'>, { ml: number; hcp: number; total: number; teamTotal: [number, number]; totalCore: string }> = {
  basketball: { ml: 219, hcp: 223, total: 225, teamTotal: [227, 228], totalCore: 'total-points' },
  american_football: { ml: 219, hcp: 223, total: 225, teamTotal: [227, 228], totalCore: 'total-points' },
  baseball: { ml: 251, hcp: 256, total: 258, teamTotal: [260, 261], totalCore: 'total-runs' },
  tennis: { ml: 186, hcp: 187, total: 189, teamTotal: [0, 0], totalCore: 'total-games' },
};
const TENNIS_SET_WINNER = 202;

/** One classified outcome: the catalog selection id and the name Playdoit would show. */
export interface MappedOutcome {
  outcome: BetwayOutcome;
  typeId: number;
  name: string;
}
export interface Mapped {
  /** Altenar market type id. */
  typeId: number;
  /** Line carried as `sv` (total / home handicap). */
  sv?: string;
  /** Specifier used by `oddName` ({ total } | { hcp }). */
  spec: Record<string, string>;
  outcomes: MappedOutcome[];
}

const OUT = { home: 1, draw: 2, away: 3, hOrD: 9, hOrA: 10, dOrA: 11, over: 12, under: 13, yes: 74, no: 76, odd: 70, even: 72, hcpHome: 1714, hcpAway: 1715, euHome: 1711, euDraw: 1712, euAway: 1713 };

interface Parsed {
  period: Period;
  team?: 'home' | 'away';
  /** The market core: `total-goals---2-5` → `total-goals`, `both-teams-to-score`… (line suffix stripped). */
  core: string;
}

/** Period and team prefixes of a MarketCName, and its core without the numeric suffix. */
export function parseCName(cname: string, ev: Pick<BetwayEvent, 'HomeTeamCName' | 'AwayTeamCName'>): Parsed {
  let rest = cname;
  let period: Period = 'full';
  const p = rest.match(/^-?(1st|2nd)-half-+/);
  if (p) {
    period = p[1] === '1st' ? 'h1' : 'h2';
    rest = rest.slice(p[0].length);
  }
  rest = rest.replace(/^-/, '');
  let team: 'home' | 'away' | undefined;
  for (const [side, slug] of [['home', ev.HomeTeamCName], ['away', ev.AwayTeamCName]] as const) {
    // `-puebla---total-goals---1-5` (3 dashes) but `-atlanta-dream-----total-points---172-5` (5): both occur
    const t = slug ? rest.match(new RegExp(`^${slug.replace(/[^a-z0-9-]/gi, '')}-{3,5}`)) : null;
    if (t) {
      team = side;
      rest = rest.slice(t[0].length);
      break;
    }
  }
  // numeric index/line suffix: `---0`, `---2-5`, `----3`
  return { period, team, core: rest.replace(/-{3,4}\d+(?:-\d+)?$/, '') };
}

const tc = (o: BetwayOutcome) => (o.TeamCName ?? '').toLowerCase();
const isHome = (o: BetwayOutcome, ev: BetwayEvent) => ['--home-team-', '1'].includes(tc(o)) || o.BetName === ev.HomeTeamName;
const isAway = (o: BetwayOutcome, ev: BetwayEvent) => ['--away-team-', '2'].includes(tc(o)) || o.BetName === ev.AwayTeamName;

/** Maps every outcome with `pick`; the whole market is dropped when any outcome is unknown (never a partial family). */
function all(os: BetwayOutcome[], pick: (o: BetwayOutcome) => { typeId: number; name: string } | undefined): MappedOutcome[] | undefined {
  const out: MappedOutcome[] = [];
  for (const o of os) {
    const m = pick(o);
    if (!m) return undefined;
    out.push({ outcome: o, ...m });
  }
  return out.length ? out : undefined;
}

/** Value markets (scores, combos) list many outcomes, some without a Playdoit equivalent ("otro marcador"): keep the mappable ones. */
function some(os: BetwayOutcome[], pick: (o: BetwayOutcome) => { typeId: number; name: string } | undefined): MappedOutcome[] | undefined {
  const out: MappedOutcome[] = [];
  for (const o of os) {
    const m = pick(o);
    if (m) out.push({ outcome: o, ...m });
  }
  return out.length ? out : undefined;
}

export function classify(sport: BetwaySport, ev: BetwayEvent, m: BetwayMarket, os: BetwayOutcome[]): Mapped | undefined {
  const { period, team, core } = parseCName(m.MarketCName, ev);
  const home = ev.HomeTeamName;
  const away = ev.AwayTeamName;
  const line = m.Handicap;
  const lineStr = String(line);
  const n = (typeId: number, spec: Record<string, string> = {}) => ({ typeId, name: oddName(typeId, spec, home, away) });
  const mapped = (typeId: number, outcomes: MappedOutcome[] | undefined, sv?: string, spec: Record<string, string> = {}): Mapped | undefined => (outcomes && typeId ? { typeId, outcomes, ...(sv !== undefined ? { sv } : {}), spec } : undefined);

  // two-way over/under on a line, shared by totals and team totals
  const overUnder = (typeId: number) => mapped(typeId, all(os, (o) => (tc(o) === 'over' ? n(OUT.over, { total: lineStr }) : tc(o) === 'under' ? n(OUT.under, { total: lineStr }) : undefined)), lineStr, { total: lineStr });
  const yesNo = (typeId: number) => mapped(typeId, all(os, (o) => (tc(o) === 'yes' ? n(OUT.yes) : tc(o) === 'no' ? n(OUT.no) : undefined)));
  const win2 = (typeId: number) => mapped(typeId, all(os, (o) => (isHome(o, ev) ? n(OUT.home) : isAway(o, ev) ? n(OUT.away) : undefined)));
  const hcp2 = (typeId: number) => {
    const homeO = os.find((o) => isHome(o, ev));
    if (homeO?.Handicap == null) return undefined;
    const h = homeO.Handicap;
    const spec = { hcp: String(h) };
    return mapped(typeId, all(os, (o) => (isHome(o, ev) ? n(OUT.hcpHome, spec) : isAway(o, ev) ? n(OUT.hcpAway, spec) : undefined)), String(h), spec);
  };

  if (sport === 'soccer') {
    if (team) {
      if (core === 'total-goals') return overUnder(SOC.teamTotal[team][period]);
      if (core === 'win-to-nil' && period === 'full') return yesNo(SOC.winToNil[team]);
      return undefined;
    }
    switch (core) {
      case 'win-draw-win':
        return mapped(SOC.match[period], all(os, (o) => (isHome(o, ev) ? n(OUT.home) : isAway(o, ev) ? n(OUT.away) : ['draw', 'x'].includes(tc(o)) ? n(OUT.draw) : undefined)));
      case 'double-chance':
        return mapped(SOC.dc[period], all(os, (o) => (tc(o) === '1x' ? n(OUT.hOrD) : tc(o) === '12' ? n(OUT.hOrA) : tc(o) === '2x' ? n(OUT.dOrA) : undefined)));
      case 'draw-no-bet':
        return win2(SOC.dnb[period]);
      case 'both-teams-to-score':
        return yesNo(SOC.btts[period]);
      case 'total-goals':
        return overUnder(SOC.total[period]);
      case 'total-corners':
        return overUnder(SOC.corners[period]);
      case 'total-goals-odd-even':
      case 'total-goals---odd-even':
        return mapped(SOC.oddEven[period], all(os, (o) => (tc(o) === 'odd' ? n(OUT.odd) : tc(o) === 'even' ? n(OUT.even) : undefined)));
      case 'handicap---3-way': {
        // 3-way (European) handicap. Betway's Handicap is the home line; UOF writes it as `home:away` goals given
        const homeO = os.find((o) => isHome(o, ev));
        if (homeO?.Handicap == null) return undefined;
        const h = homeO.Handicap;
        const hcp = h >= 0 ? `${h}:0` : `0:${-h}`;
        const spec = { hcp };
        return mapped(SOC.euro[period], all(os, (o) => (isHome(o, ev) ? n(OUT.euHome, spec) : isAway(o, ev) ? n(OUT.euAway, spec) : tc(o) === 'draw' ? n(OUT.euDraw, spec) : undefined)), undefined, spec);
      }
      case 'correct-score':
        return mapped(SOC.correct[period], some(os, (o) => (/^\d+-\d+$/.test(o.BetName) ? { typeId: 0, name: o.BetName.replace('-', ':') } : undefined)));
      case 'half-time---full-time':
        if (period !== 'full') return undefined;
        return mapped(SOC.htft, some(os, (o) => {
          const parts = o.BetName.split(' - ');
          return parts.length === 2 ? { typeId: 0, name: `${parts[0]}/${parts[1]}` } : undefined;
        }));
      case 'win-draw-win-and-both-teams-to-score':
      case 'win-draw-win---and---both-teams-to-score':
        if (period !== 'full') return undefined;
        return mapped(SOC.resultBtts, some(os, (o) => {
          const r = o.BetName.match(/^(.*?) gana y (Sí|No)$/i) ?? o.BetName.match(/^(Empate) y (Sí|No)$/i);
          return r ? { typeId: 0, name: `${r[1]} y ${r[2]!.toLowerCase()}` } : undefined;
        }));
      case 'both-teams-to-score-and-total-goals':
        if (period !== 'full') return undefined;
        return mapped(SOC.totalBtts, some(os, (o) => {
          const r = tc(o).match(/^(yes|no)-and-(over|under)-(\d+)-(\d+)-goals$/);
          return r ? { typeId: 0, name: `${r[2] === 'over' ? 'Más de' : 'Menos de'} ${r[3]}.${r[4]} y ${r[1] === 'yes' ? 'sí' : 'no'}` } : undefined;
        }));
      default:
        return undefined;
    }
  }

  // ── other sports: full game only (tennis also set winners) ───────────────────
  const t = OTHER[sport];
  if (sport === 'tennis') {
    const set = m.MarketCName.match(/^-set-(\d)---winner---\d+(?:-\d+)?$/);
    if (set) return mapped(TENNIS_SET_WINNER, all(os, (o) => (isHome(o, ev) ? n(OUT.home) : isAway(o, ev) ? n(OUT.away) : undefined)));
    if (m.MarketCName === 'match-winner') return win2(t.ml);
    if (/^-game---handicap---\d+(?:-\d+)?$/.test(m.MarketCName)) return hcp2(t.hcp);
    if (/^-set-handicap-{3,4}\d+(?:-\d+)?$/.test(m.MarketCName)) return hcp2(188);
    if (core === 'total-games') return overUnder(t.total);
    return undefined;
  }
  if (period !== 'full') return undefined;
  if (team) return core === t.totalCore && t.teamTotal[0] ? overUnder(t.teamTotal[team === 'home' ? 0 : 1]) : undefined;
  if (m.MarketCName === 'money-line') return win2(t.ml);
  if (core === t.totalCore) return overUnder(t.total);
  if (core === 'point-spread' || core === 'run-line') return hcp2(t.hcp);
  return undefined;
}
