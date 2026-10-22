/**
 * Seed of VALIDATED market aliases: Playdoit's own market names (from the catalog labels) plus the
 * usual tipster abbreviations. Loaded into the aliases table on first start (idempotent).
 */
import type { MarketKind, Period, SportKey } from '../model/market.js';
import { CATALOG } from './catalog/index.js';
import { phraseKey } from './text.js';

export interface MarketTarget {
  kind: MarketKind;
  period?: Period;
  team?: 'home' | 'away';
}

type Entry = { sport?: SportKey | '*'; phrases: string[]; target: MarketTarget };

const CURATED: Entry[] = [
  { phrases: ['ml', 'moneyline', 'money line', 'ganador', 'ganador del partido', 'match winner', 'winner', 'straight', 'directo', 'victoria'], target: { kind: 'moneyline' } },
  { phrases: ['1x2', 'resultado final', 'match result', 'full time result', 'resultado 1x2', '3 vias'], target: { kind: 'match_result' } },
  { phrases: ['doble oportunidad', 'double chance', 'dc'], target: { kind: 'double_chance' } },
  { phrases: ['dnb', 'draw no bet', 'empate no accion', 'apuesta sin empate', 'sin empate'], target: { kind: 'draw_no_bet' } },
  { phrases: ['total', 'totales', 'over/under', 'o/u', 'ou', 'altas y bajas', 'altas/bajas', 'mas/menos'], target: { kind: 'total' } },
  { sport: 'soccer', phrases: ['total de goles', 'goles', 'total goals', 'goals', 'goles totales'], target: { kind: 'total' } },
  { sport: 'basketball', phrases: ['total de puntos', 'puntos totales', 'total points'], target: { kind: 'total' } },
  { sport: 'tennis', phrases: ['total de juegos', 'juegos totales', 'total games', 'juegos'], target: { kind: 'total' } },
  { phrases: ['handicap', 'handicap asiatico', 'asian handicap', 'ah', 'hcp', 'spread', 'linea', 'run line', 'linea de carreras', 'puck line'], target: { kind: 'handicap' } },
  { sport: 'tennis', phrases: ['handicap de juegos', 'games handicap', 'handicap juegos'], target: { kind: 'handicap' } },
  { sport: 'tennis', phrases: ['handicap de sets', 'set handicap', 'handicap sets'], target: { kind: 'set_handicap' } },
  { phrases: ['handicap europeo', 'european handicap', 'handicap 1x2', '3-way handicap', 'resultado con handicap', 'handicap 3 opciones', 'handicap (3 opciones)', 'handicap de 3 opciones', 'handicap 3 formas', 'handicap 3 vias', 'handicap resultado del partido', 'handicap resultado'], target: { kind: 'euro_handicap' } },
  { phrases: ['ambos marcan', 'ambos anotan', 'ambos equipos marcan', 'ambos equipos anotan', 'btts', 'both teams to score'], target: { kind: 'btts' } },
  { phrases: ['corners', 'tiros de esquina', 'total corners', 'total de corners', 'total tiros de esquina', 'esquinas'], target: { kind: 'corners_total' } },
  { phrases: ['tarjetas', 'total de tarjetas', 'cards', 'total cards'], target: { kind: 'cards_total' } },
  { sport: 'soccer', phrases: ['remates a puerta', 'tiros a puerta', 'tiros al arco', 'remates al arco', 'disparos a puerta', 'total de remates a puerta', 'remates a puerta totales', 'shots on target'], target: { kind: 'shots_on_target_total' } },
  { sport: 'soccer', phrases: ['remates', 'remates totales', 'total de remates', 'tiros totales', 'disparos', 'total shots'], target: { kind: 'shots_total' } },
  { phrases: ['marcador exacto', 'resultado exacto', 'correct score', 'exact score'], target: { kind: 'correct_score' } },
  { phrases: ['medio tiempo/final', 'ht/ft', 'descanso/final', 'primera mitad/final'], target: { kind: 'ht_ft' } },
  { phrases: ['par/impar', 'odd/even'], target: { kind: 'odd_even' } },
  { phrases: ['porteria a cero', 'clean sheet', 'valla invicta'], target: { kind: 'clean_sheet' } },
  { phrases: ['gana a cero', 'win to nil'], target: { kind: 'win_to_nil' } },
  { sport: 'soccer', phrases: ['goleador', 'anotador', 'anytime goalscorer', 'goleador en cualquier momento', 'anota en cualquier momento'], target: { kind: 'goalscorer' } },
  { sport: 'basketball', phrases: ['puntos jugador', 'puntos del jugador', 'player points', 'pts jugador'], target: { kind: 'player_points' } },
  { sport: 'basketball', phrases: ['rebotes jugador', 'rebotes del jugador', 'player rebounds'], target: { kind: 'player_rebounds' } },
  { sport: 'basketball', phrases: ['asistencias jugador', 'asistencias del jugador', 'player assists'], target: { kind: 'player_assists' } },
  { sport: 'basketball', phrases: ['triples jugador', 'triples del jugador', 'player threes', 'player 3pm'], target: { kind: 'player_threes' } },
  { sport: 'basketball', phrases: ['pra', 'pts+reb+ast', 'puntos rebotes asistencias'], target: { kind: 'player_pra' } },
  { sport: 'tennis', phrases: ['gana un set', 'to win a set'], target: { kind: 'wins_a_set' } },
];

export interface SeedAlias {
  scope: 'market';
  sport: SportKey | '*';
  phrase: string;
  target: MarketTarget;
}

/** Curated phrases + Playdoit labels. Labels that map to two different markets in a sport are skipped. */
export function marketSeed(): SeedAlias[] {
  const out = new Map<string, SeedAlias | null>();
  const put = (sport: SportKey | '*', phrase: string, target: MarketTarget) => {
    const k = `${sport}|${phraseKey(phrase)}`;
    const prev = out.get(k);
    if (prev === undefined) out.set(k, { scope: 'market', sport, phrase, target });
    else if (prev && JSON.stringify(prev.target) !== JSON.stringify(target)) out.set(k, null); // ambiguous → no alias
  };
  for (const e of CURATED) for (const p of e.phrases) put(e.sport ?? '*', p, e.target);
  for (const [sport, specs] of Object.entries(CATALOG) as Array<[SportKey, (typeof CATALOG)[SportKey]]>) {
    for (const s of specs) {
      if (s.period === 'regulation' && sport === 'soccer') continue;
      for (const label of s.labels) {
        if (label.length < 4) continue;
        put(sport, label, { kind: s.kind, ...(s.period !== 'full_game' ? { period: s.period } : {}), ...(s.team ? { team: s.team } : {}) });
      }
    }
  }
  return [...out.values()].filter((x): x is SeedAlias => !!x);
}
