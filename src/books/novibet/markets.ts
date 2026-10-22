/**
 * Novibet market → the Altenar/UOF market and selection ids of src/markets/catalog (the SAME markets Playdoit,
 * Ivibet and Betway expose). Pure functions: Novibet already names each market with a canonical
 * `marketSysname` (`SOCCER_UNDER_OVER`, …; some arrive with a `_PRELIVE` suffix) and each selection with a short
 * `code` (`1`/`X`/`2`, `O`/`U`, `Y`/`N`, `1X`/`X2`/`12`), so this is a transcription table, not inference.
 *
 * Only sysnames SEEN in real payloads (tests/fixtures/novibet, live feed 2026-10-16) are mapped. A market not in the
 * table is NOT offered — never guessed.
 *
 * SOCCER_POINT_CARDS_UNDER_OVER (+ _FIRST_HALF_) → `cards_total`, a BEST-EFFORT mapping the user asked for. Evidence:
 * Novibet itself names it «Total de tarjetas» (the red cards are a separate market, «Total de tarjetas rojas») and shows
 * a match average of 3.6 next to it. Caveat: the sysname says POINT, and Novibet does not publish its scoring rule, so
 * a red card may weigh differently than in Playdoit's «Total de tarjetas». The cupón shows the house's own name for the
 * market, which is what the user confirms. Per-team totals (_HOME/_AWAY_) are mapped since 2026-10-22; result and handicap
 * card markets are not.
 *
 * Deliberately left out:
 *   SOCCER_CORNERS_MATCH_RESULT / _HANDICAP, SOCCER_TEAM_TO_SCORE_GOAL_N, player props — no catalog equivalent.
 *   SOCCER_*_UNDER_OVER_3_WAY ("Más de 7 / Exacta 7 / Menos de 7") — NOT a normal over/under (it has a middle outcome).
 * The same sysname appears in MAIN (the main line) and in GOALS/CORNERS (the other lines) with different marketIds:
 * each line is its own marketId.
 *
 * Basketball (live NBA feed 2026-10-22, tools/research/novibet-menu-recon.mts): «Ganador» (NODRAW, incl. prórroga) → 219,
 * «Handicap» / «Handicap (adicional)» → 223 (the line is in each selection's caption, «CLE Cavaliers +2.5»), «Total de puntos»
 * (+ adicional) → 225, per-team totals → 227/228, and the 1st-half versions → 64/66/68/69/70 (US template of the catalog).
 * BASKETBALL_MATCH_RESULT (3 options, regulation time) has no catalog equivalent for basketball and is left out.
 */
import type { SportKey } from '../../model/market.js';
import { oddName } from '../ivibet/convert.js';
import type { NovibetMarket, NovibetSelection } from './feed.js';

export type NovibetSport = Extract<SportKey, 'soccer' | 'basketball'>;

type Shape = 'win3' | 'win2' | 'hcp2' | 'ehcp3' | 'dc' | 'overUnder' | 'overUnderAlt' | 'yesNo';

/** Soccer market type ids by period (src/markets/catalog/soccer.ts). */
const TABLE: Record<string, { shape: Shape; typeId: number }> = {
  SOCCER_MATCH_RESULT: { shape: 'win3', typeId: 1 },
  SOCCER_FIRST_HALF_RESULT: { shape: 'win3', typeId: 60 },
  SOCCER_DOUBLE_CHANCE: { shape: 'dc', typeId: 10 },
  SOCCER_UNDER_OVER: { shape: 'overUnder', typeId: 18 },
  SOCCER_FIRST_HALF_UNDER_OVER: { shape: 'overUnder', typeId: 68 },
  SOCCER_CORNERS_UNDER_OVER: { shape: 'overUnder', typeId: 166 },
  SOCCER_CORNERS_FIRST_HALF_UNDER_OVER: { shape: 'overUnder', typeId: 177 },
  SOCCER_BOTH_TEAMS_TO_SCORE: { shape: 'yesNo', typeId: 29 },
  // cards: see the POINT_CARDS note in the header — mapped on the user's decision (best effort)
  SOCCER_POINT_CARDS_UNDER_OVER: { shape: 'overUnder', typeId: 139 },
  SOCCER_POINT_CARDS_FIRST_HALF_UNDER_OVER: { shape: 'overUnder', typeId: 152 },
  // team totals (goals): the team is in the sysname (HOME/AWAY), the line in the caption "Más de 0.5". Sysnames
  // verified on the real feed of 6 matches (GOALS/HALVES tabs) by the Bet Builder session, 2026-10-16
  SOCCER_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 19 },
  SOCCER_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 20 },
  SOCCER_FIRST_HALF_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 69 },
  SOCCER_FIRST_HALF_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 70 },
  SOCCER_SECOND_HALF_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 91 },
  SOCCER_SECOND_HALF_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 92 },
  // shots (pestaña «Estadísticas», recon 2026-10-22 en Flamengo vs Estudiantes): la línea principal trae Más/Menos; las alternativas,
  // solo «Más de» (overUnderAlt). Del partido y por equipo; los de 1ª mitad no tienen equivalente en el catálogo.
  SOCCER_SHOTSONTARGET_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15737 },
  SOCCER_SHOTSONTARGET_HOME_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15726 },
  SOCCER_SHOTSONTARGET_AWAY_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15727 },
  SOCCER_SHOTS_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15738 },
  SOCCER_SHOTS_HOME_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15728 },
  SOCCER_SHOTS_AWAY_UNDER_OVER: { shape: 'overUnderAlt', typeId: 15729 },
  // 3-way (European) handicap «Resultado con hándicap» (recon 2026-10-22): «1: Flamengo RJ +1 · X: Empate (Estudiantes -1) · 2:
  // Estudiantes -1». The home line goes as UOF «goals given» («1:0» / «0:1»), like Betway's 3-way handicap
  SOCCER_MATCH_RESULT_HANDICAP: { shape: 'ehcp3', typeId: 14 },
  SOCCER_FIRST_HALF_RESULT_HANDICAP: { shape: 'ehcp3', typeId: 65 },
  SOCCER_SECOND_HALF_RESULT_HANDICAP: { shape: 'ehcp3', typeId: 87 },
  // corners / cards of one team (recon 2026-10-22, Flamengo vs Estudiantes: CORNERS / CARDS tabs)
  SOCCER_CORNERS_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 167 },
  SOCCER_CORNERS_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 168 },
  SOCCER_CORNERS_FIRST_HALF_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 178 },
  SOCCER_CORNERS_FIRST_HALF_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 179 },
  SOCCER_POINT_CARDS_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 140 },
  SOCCER_POINT_CARDS_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 141 },
  // basketball (US template: src/markets/catalog/us-sports.ts)
  BASKETBALL_MATCH_RESULT_NODRAW: { shape: 'win2', typeId: 219 },
  BASKETBALL_MATCH_RESULT_HANDICAP: { shape: 'hcp2', typeId: 223 },
  BASKETBALL_MATCH_RESULT_HANDICAP_ADDITIONAL: { shape: 'hcp2', typeId: 223 },
  BASKETBALL_UNDER_OVER: { shape: 'overUnder', typeId: 225 },
  BASKETBALL_UNDER_OVER_ADDITIONAL: { shape: 'overUnder', typeId: 225 },
  BASKETBALL_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 227 },
  BASKETBALL_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 228 },
  BASKETBALL_FIRST_HALF_RESULT_NODRAW: { shape: 'win2', typeId: 64 },
  BASKETBALL_FIRST_HALF_RESULT_HANDICAP: { shape: 'hcp2', typeId: 66 },
  BASKETBALL_FIRST_HALF_UNDER_OVER: { shape: 'overUnder', typeId: 68 },
  BASKETBALL_FIRST_HALF_HOME_UNDER_OVER: { shape: 'overUnder', typeId: 69 },
  BASKETBALL_FIRST_HALF_AWAY_UNDER_OVER: { shape: 'overUnder', typeId: 70 },
};

const OUT = { home: 1, draw: 2, away: 3, hOrD: 9, hOrA: 10, dOrA: 11, over: 12, under: 13, yes: 74, no: 76, hcpHome: 1714, hcpAway: 1715, euHome: 1711, euDraw: 1712, euAway: 1713 };

/** Novibet appends `_PRELIVE` to some sysnames on pre-match markets (`SOCCER_MATCH_RESULT_PRELIVE`). */
export const baseSysname = (sysname: string): string => sysname.replace(/_PRELIVE$/, '');

export interface MappedOutcome {
  selection: NovibetSelection;
  typeId: number;
  name: string;
}
export interface Mapped {
  /** Altenar market type id. */
  typeId: number;
  /** Line carried as `sv` (totals; the HOME line for handicaps). */
  sv?: string;
  outcomes: MappedOutcome[];
}

/** The line of an over/under selection: `instanceCaption` when present, else the number in "Más de 2.5". */
export function lineOf(s: NovibetSelection): string | undefined {
  if (s.instanceCaption && /^[+-]?\d+(\.\d+)?$/.test(s.instanceCaption)) return s.instanceCaption;
  return s.caption.match(/(\d+(?:\.\d+)?)\s*$/)?.[1];
}

/** The signed line of a handicap selection: «CLE Cavaliers +2.5» → +2.5 (or its `instanceCaption`). */
export function handicapOf(s: NovibetSelection): number | undefined {
  const t = s.instanceCaption && /^[+-]?\d+(\.\d+)?$/.test(s.instanceCaption) ? s.instanceCaption : s.caption.match(/([+-]\d+(?:\.\d+)?)\s*$/)?.[1];
  return t === undefined ? undefined : Number(t);
}

/** Maps every selection or drops the whole market (never a partial family). */
function all(sels: NovibetSelection[], pick: (s: NovibetSelection) => { typeId: number; name: string } | undefined): MappedOutcome[] | undefined {
  const out: MappedOutcome[] = [];
  for (const s of sels) {
    const m = pick(s);
    if (!m) return undefined;
    out.push({ selection: s, ...m });
  }
  return out.length ? out : undefined;
}

export function classify(market: Pick<NovibetMarket, 'sysname' | 'selections'>, home: string, away: string): Mapped | undefined {
  const entry = TABLE[baseSysname(market.sysname)];
  if (!entry) return undefined;
  const sels = market.selections;
  const n = (typeId: number, spec: Record<string, string> = {}) => ({ typeId, name: oddName(typeId, spec, home, away) });
  switch (entry.shape) {
    case 'win3': {
      const outcomes = all(sels, (s) => (s.code === '1' ? n(OUT.home) : s.code === 'X' ? n(OUT.draw) : s.code === '2' ? n(OUT.away) : undefined));
      return outcomes && outcomes.length === 3 ? { typeId: entry.typeId, outcomes } : undefined;
    }
    case 'win2': {
      const outcomes = all(sels, (s) => (s.code === '1' ? n(OUT.home) : s.code === '2' ? n(OUT.away) : undefined));
      return outcomes && outcomes.length === 2 ? { typeId: entry.typeId, outcomes } : undefined;
    }
    case 'hcp2': {
      const h = sels.find((s) => s.code === '1');
      const a = sels.find((s) => s.code === '2');
      const hl = h && handicapOf(h);
      const al = a && handicapOf(a);
      // the two sides must mirror each other (home -2.5 / away +2.5); anything else is not offered
      if (hl === undefined || al === undefined || hl !== -al || sels.length !== 2) return undefined;
      const spec = { hcp: String(hl) };
      return { typeId: entry.typeId, sv: String(hl), outcomes: [{ selection: h!, ...n(OUT.hcpHome, spec) }, { selection: a!, ...n(OUT.hcpAway, spec) }] };
    }
    case 'ehcp3': {
      const h = sels.find((s) => s.code === '1');
      const hl = h && handicapOf(h);
      if (hl === undefined || !Number.isInteger(hl) || sels.length !== 3) return undefined;
      const spec = { hcp: hl >= 0 ? `${hl}:0` : `0:${-hl}` };
      const outcomes = all(sels, (s) => (s.code === '1' ? n(OUT.euHome, spec) : s.code === 'X' ? n(OUT.euDraw, spec) : s.code === '2' ? n(OUT.euAway, spec) : undefined));
      return outcomes && outcomes.length === 3 ? { typeId: entry.typeId, sv: spec.hcp, outcomes } : undefined;
    }
    case 'dc': {
      const outcomes = all(sels, (s) => (s.code === '1X' ? n(OUT.hOrD) : s.code === '12' ? n(OUT.hOrA) : s.code === 'X2' ? n(OUT.dOrA) : undefined));
      return outcomes && outcomes.length === 3 ? { typeId: entry.typeId, outcomes } : undefined;
    }
    case 'yesNo': {
      const outcomes = all(sels, (s) => (s.code === 'Y' ? n(OUT.yes) : s.code === 'N' ? n(OUT.no) : undefined));
      return outcomes && outcomes.length === 2 ? { typeId: entry.typeId, outcomes } : undefined;
    }
    case 'overUnder':
    case 'overUnderAlt': {
      const lines = new Set(sels.map(lineOf));
      const line = [...lines][0];
      // both sides must sit on the same line; a market with mixed/unknown lines is not offered
      if (lines.size !== 1 || line === undefined) return undefined;
      const spec = { total: line };
      const outcomes = all(sels, (s) => (s.code === 'O' ? n(OUT.over, spec) : s.code === 'U' ? n(OUT.under, spec) : undefined));
      const enough = entry.shape === 'overUnderAlt' ? outcomes?.length : outcomes?.length === 2;
      return outcomes && enough ? { typeId: entry.typeId, sv: line, outcomes } : undefined;
    }
  }
}
