/**
 * Canonical vocabulary shared by the whole system (parser, normalizer, resolver, store, CLI).
 * A market is described semantically — (sport, kind, period, team?, player?) — never by the
 * bookmaker's display name, which depends on culture and sport. See docs/markets.md.
 */
export const BET_TYPES = ['single', 'parlay'] as const; // future: 'system', 'bet_builder'
export const SPORTS = ['soccer', 'basketball', 'american_football', 'baseball', 'ice_hockey', 'tennis'] as const;

export const PERIODS = [
  'full_game', 'regulation', 'first_half', 'second_half',
  'q1', 'q2', 'q3', 'q4', 'first_period',
  'set_1', 'set_2', 'set_3', 'set_4', 'set_5',
  /** v1 name of set_1 (kept for backwards compatibility). */
  'first_set',
] as const;

export const MARKET_KINDS = [
  // result
  'moneyline', 'match_result', 'double_chance', 'draw_no_bet',
  // lines
  'total', 'handicap', 'euro_handicap', 'team_total', 'set_handicap',
  // specials
  'btts', 'odd_even', 'correct_score', 'ht_ft', 'result_btts', 'result_total', 'total_btts',
  'clean_sheet', 'win_to_nil', 'corners_total', 'cards_total', 'wins_a_set',
  // shots (soccer): «remates a puerta» = «tiros a puerta» = «tiros al arco» (shots on target); «remates» = all shots
  'shots_on_target_total', 'team_shots_on_target', 'shots_total', 'team_shots',
  // corners / cards of ONE team («Más de +1.5: OFI Crete Total de Tarjetas»)
  'team_corners', 'team_cards',
  // players
  'goalscorer', 'player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_pra',
  // combinados de dos estadísticas (NBA en Playdoit: «20+ puntos y asistencias»)
  'player_pts_reb', 'player_pts_ast', 'player_reb_ast',
] as const;

export const SIDES = [
  'home', 'away', 'draw', 'over', 'under', 'yes', 'no', 'odd', 'even',
  'home_or_draw', 'home_or_away', 'draw_or_away', 'first', 'last', 'anytime',
] as const;

export type BetType = (typeof BET_TYPES)[number];
export type SportKey = (typeof SPORTS)[number];
export type Period = (typeof PERIODS)[number];
export type MarketKind = (typeof MARKET_KINDS)[number];
export type Side = (typeof SIDES)[number];

/** Markets whose selection carries a numeric line. */
export const LINE_KINDS = new Set<MarketKind>(['total', 'handicap', 'euro_handicap', 'team_total', 'set_handicap', 'corners_total', 'cards_total', 'shots_on_target_total', 'team_shots_on_target', 'shots_total', 'team_shots', 'team_corners', 'team_cards', 'team_corners', 'team_cards']);
/** Over/under markets. */
export const OU_KINDS = new Set<MarketKind>(['total', 'team_total', 'corners_total', 'cards_total', 'shots_on_target_total', 'team_shots_on_target', 'shots_total', 'team_shots', 'team_corners', 'team_cards', 'player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_pra', 'player_pts_reb', 'player_pts_ast', 'player_reb_ast']);
/** Markets about one player (name in the odd/market name). */
export const PLAYER_KINDS = new Set<MarketKind>(['goalscorer', 'player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_pra', 'player_pts_reb', 'player_pts_ast', 'player_reb_ast']);
/** Markets selected by value ("2:1", "home/draw", "home&yes"). */
export const VALUE_KINDS = new Set<MarketKind>(['correct_score', 'ht_ft', 'result_btts', 'result_total', 'total_btts']);
/** Markets scoped to one team (market.team or selection.team decides which). */
export const TEAM_SCOPED_KINDS = new Set<MarketKind>(['team_total', 'clean_sheet', 'win_to_nil', 'wins_a_set', 'team_shots_on_target', 'team_shots', 'team_corners', 'team_cards']);

export const normalizePeriod = (p: Period): Period => (p === 'first_set' ? 'set_1' : p);

export const SPORT_LABEL: Record<SportKey, string> = {
  soccer: 'Fútbol', basketball: 'Básquetbol', tennis: 'Tenis', american_football: 'Fútbol americano', baseball: 'Béisbol', ice_hockey: 'Hockey',
};

export const PERIOD_LABEL: Record<Period, string> = {
  full_game: '', regulation: 'tiempo reg.', first_half: '1ª mitad', second_half: '2ª mitad',
  q1: '1er cuarto', q2: '2º cuarto', q3: '3er cuarto', q4: '4º cuarto', first_period: '1er periodo',
  set_1: '1er set', set_2: '2º set', set_3: '3er set', set_4: '4º set', set_5: '5º set', first_set: '1er set',
};

export const KIND_LABEL: Record<MarketKind, string> = {
  moneyline: 'Ganador', match_result: '1X2', double_chance: 'Doble oportunidad', draw_no_bet: 'Empate no acción',
  total: 'Total', handicap: 'Hándicap', euro_handicap: 'Hándicap europeo', team_total: 'Total por equipo', set_handicap: 'Hándicap de sets',
  btts: 'Ambos marcan', odd_even: 'Par/Impar', correct_score: 'Marcador exacto', ht_ft: 'Medio tiempo/Final',
  result_btts: '1X2 y ambos marcan', result_total: '1X2 y total', total_btts: 'Total y ambos marcan',
  clean_sheet: 'Portería a cero', win_to_nil: 'Gana a cero', corners_total: 'Total córners', cards_total: 'Total tarjetas', wins_a_set: 'Gana un set',
  shots_on_target_total: 'Remates a puerta', team_shots_on_target: 'Remates a puerta del equipo', shots_total: 'Remates totales', team_shots: 'Remates del equipo',
  team_corners: 'Córners del equipo', team_cards: 'Tarjetas del equipo',
  goalscorer: 'Goleador', player_points: 'Puntos jugador', player_rebounds: 'Rebotes jugador', player_assists: 'Asistencias jugador',
  player_threes: 'Triples jugador', player_pra: 'Pts+Reb+Ast jugador', player_pts_reb: 'Pts+Reb jugador', player_pts_ast: 'Pts+Ast jugador', player_reb_ast: 'Reb+Ast jugador',
};

const SIDE_LABEL: Partial<Record<Side, string>> = {
  home: 'Local', away: 'Visitante', draw: 'Empate', over: 'Over', under: 'Under', yes: 'Sí', no: 'No', odd: 'Impar', even: 'Par',
  home_or_draw: '1X', home_or_away: '12', draw_or_away: 'X2', first: 'Primero', last: 'Último', anytime: 'En cualquier momento',
};

/** Short human label of a selection: "Over 2.5", "Monterrey", "LeBron James Over 25.5", "2:1". */
export function selectionLabel(kind: MarketKind, sel: { side?: Side; team?: string; line?: number; player?: string; value?: string }): string {
  const parts: string[] = [];
  // tenis: el «jugador» y el «equipo» suelen ser la misma persona («Mirra Andreeva Mirra Andreeva»): no se repite
  const same = (a: string, b: string) => { const x = a.trim().toLowerCase(); const y = b.trim().toLowerCase(); return x.includes(y) || y.includes(x); };
  const dup = !!(sel.team && sel.player && same(sel.player, sel.team));
  if (sel.player) parts.push(dup && sel.team!.length > sel.player.length ? sel.team! : sel.player);
  if (sel.value) parts.push(sel.value);
  else if (sel.team && (sel.side === 'home' || sel.side === 'away' || !sel.side)) { if (!dup) parts.push(sel.team); }
  else if (sel.side) parts.push(SIDE_LABEL[sel.side] ?? sel.side);
  if (sel.line !== undefined) parts.push(LINE_KINDS.has(kind) && (kind === 'handicap' || kind === 'set_handicap' || kind === 'euro_handicap') && sel.line > 0 ? `+${sel.line}` : String(sel.line));
  return parts.join(' ');
}

export function marketLabel(kind: MarketKind, period: Period): string {
  const p = PERIOD_LABEL[period];
  return p ? `${KIND_LABEL[kind]} (${p})` : KIND_LABEL[kind];
}
