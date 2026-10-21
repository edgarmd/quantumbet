/**
 * Califica un pick con el marcador real, sin IA (2026-10-21): ganado / perdido / nulo, o «unknown» cuando el mercado no se
 * puede decidir con marcador + córners (jugadores, tarjetas, líneas asiáticas de cuarto…). Nunca adivina.
 *
 * El partido se lee como lo deja SofaScore: goles de los 90' (`normaltime` si hubo prórroga), del 1.er tiempo (`period1`) y
 * córners de las estadísticas. `swapped` = nuestro local es su visitante (el tipster escribió «Visita vs Local»).
 */
import type { Leg } from '../model/bet.js';

export type LegVerdict = 'won' | 'lost' | 'void' | 'unknown';

export interface MatchScore {
  home: number;
  away: number;
  /** Goles del 1.er tiempo, si se saben. */
  firstHalf?: { home: number; away: number };
  corners?: { home: number; away: number };
  /** Nombres en SofaScore (para el detalle). */
  homeName: string;
  awayName: string;
}

const isQuarter = (line: number) => Math.abs((line * 4) % 2) === 1; // x.25 / x.75

/** over/under contra una línea: igual a la línea = nulo; líneas de cuarto no se deciden aquí. */
function overUnder(value: number, side: string | undefined, line: number | undefined): LegVerdict {
  if (line === undefined || (side !== 'over' && side !== 'under') || isQuarter(line)) return 'unknown';
  if (value === line) return 'void';
  return (side === 'over') === value > line ? 'won' : 'lost';
}

/** ¿De qué lado (home/away de NUESTRO pick) habla la selección? Por side, o por el nombre del equipo. */
function teamSide(leg: Leg, nameIs: (written: string, side: 'home' | 'away') => boolean): 'home' | 'away' | undefined {
  const s = leg.selection.side;
  if (leg.market.team) return leg.market.team;
  if (s === 'home' || s === 'away') return s;
  const t = leg.selection.team;
  if (t) return nameIs(t, 'home') ? 'home' : nameIs(t, 'away') ? 'away' : undefined;
  return undefined;
}

export function settleLeg(leg: Leg, m: MatchScore, opts: { swapped?: boolean; nameIs?: (written: string, side: 'home' | 'away') => boolean } = {}): { verdict: LegVerdict; detail: string } {
  const period = leg.market.period;
  const goals = period === 'first_half' ? m.firstHalf : period === 'full_game' || period === 'regulation' ? { home: m.home, away: m.away } : undefined;
  const score = `${m.homeName} ${m.home}-${m.away} ${m.awayName}${m.firstHalf ? ` (1T ${m.firstHalf.home}-${m.firstHalf.away})` : ''}`;
  const unknown = (why: string) => ({ verdict: 'unknown' as const, detail: `${why} · ${score}` });
  if (!goals) return unknown(`periodo «${period}» no se califica solo`);
  // marcador visto desde NUESTRO local/visita
  const ours = opts.swapped ? { home: goals.away, away: goals.home } : goals;
  const nameIs = opts.nameIs ?? (() => false);
  const side = teamSide(leg, nameIs);
  const diff = ours.home - ours.away;
  const done = (v: LegVerdict) => ({ verdict: v, detail: score });
  const sel = leg.selection;
  // el texto ORIGINAL manda: «más de 5.5 remates a puerta» o «Yamal más de 1.5 faltas» a veces se normalizan como total de
  // goles; calificarlos con el marcador sería inventar. Lo mismo con jugadores o valores compuestos («home&under»).
  const raw = `${leg.raw?.market ?? ''} ${leg.raw?.selection ?? ''} ${leg.raw?.event ?? ''}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (sel.player || leg.market.player || (sel.value && ['total', 'team_total'].includes(leg.market.kind))) return unknown('pick de jugador o compuesto');
  if (leg.market.kind !== 'corners_total' && /\b(remates?|tiros?|faltas?|tarjetas?|corners?|esquinas?|asistencias?|pases?|rebotes?|aces?|triples?|fueras? de juego)\b/.test(raw)) return unknown('el pick no es de goles/resultado');

  switch (leg.market.kind) {
    case 'moneyline':
    case 'match_result': {
      const want = sel.side === 'draw' ? 'draw' : side;
      if (!want) return unknown('no sé a qué equipo va');
      const res = diff > 0 ? 'home' : diff < 0 ? 'away' : 'draw';
      return done(res === want ? 'won' : 'lost');
    }
    case 'double_chance': {
      const res = diff > 0 ? 'home' : diff < 0 ? 'away' : 'draw';
      const ok = sel.side === 'home_or_draw' ? res !== 'away' : sel.side === 'draw_or_away' ? res !== 'home' : sel.side === 'home_or_away' ? res !== 'draw' : undefined;
      return ok === undefined ? unknown('doble oportunidad sin lado') : done(ok ? 'won' : 'lost');
    }
    case 'draw_no_bet': {
      if (!side) return unknown('no sé a qué equipo va');
      if (diff === 0) return done('void');
      return done((diff > 0) === (side === 'home') ? 'won' : 'lost');
    }
    case 'total':
      return done(overUnder(ours.home + ours.away, sel.side, sel.line));
    case 'team_total': {
      if (!side) return unknown('no sé de qué equipo es el total');
      return done(overUnder(side === 'home' ? ours.home : ours.away, sel.side, sel.line));
    }
    case 'btts': {
      const both = ours.home > 0 && ours.away > 0;
      if (sel.side !== 'yes' && sel.side !== 'no') return unknown('ambos anotan sin sí/no');
      return done(both === (sel.side === 'yes') ? 'won' : 'lost');
    }
    case 'handicap': {
      if (!side || sel.line === undefined || isQuarter(sel.line)) return unknown('hándicap sin equipo/línea o asiático de cuarto');
      const margin = (side === 'home' ? diff : -diff) + sel.line;
      return done(margin > 0 ? 'won' : margin < 0 ? 'lost' : 'void');
    }
    case 'corners_total': {
      if (period !== 'full_game' && period !== 'regulation') return unknown('córners de un tiempo');
      if (!m.corners) return unknown('sin córners en las estadísticas');
      return { verdict: overUnder(m.corners.home + m.corners.away, sel.side, sel.line), detail: `${score} · córners ${m.corners.home + m.corners.away}` };
    }
    default:
      return unknown(`mercado «${leg.market.kind}» no se califica solo`);
  }
}

/** Una combinada: perdida si alguna pierna se perdió; ganada si todas se ganaron (las nulas no cuentan); si no, desconocida. */
export function combine(verdicts: LegVerdict[]): LegVerdict {
  if (verdicts.includes('lost')) return 'lost';
  if (verdicts.includes('unknown')) return 'unknown';
  if (verdicts.every((v) => v === 'void')) return 'void';
  return 'won';
}
