import { describe, expect, it } from 'vitest';
import { MarketNormalizer, type RawLeg } from '../../src/markets/normalizer.js';
import { marketSeed } from '../../src/markets/dictionary.js';
import { AliasStore } from '../../src/store/aliases.js';
import { Store } from '../../src/store/db.js';

const norm = new MarketNormalizer();
const MTY = { home: 'Atlante', away: 'Monterrey' };
const XOL = { home: 'Xolos', away: 'Atlas' };
const BOS = { home: 'Celtics', away: 'Knicks' };
const TEN = { home: 'Carlos Alcaraz', away: 'Jannik Sinner' };

type Exp = Partial<{ kind: string; period: string; side: string; line: number; team: string; player: string; value: string; marketTeam: string }>;
type Row = [sport: RawLeg['sport'], event: RawLeg['event'], market: string | undefined, selection: string | undefined, exp: Exp];

const OK_ROWS: Row[] = [
  // ── fútbol: totales ─────────────────────────────────────────────────────
  ['soccer', XOL, 'Total de goles', 'Más de 2.5', { kind: 'total', side: 'over', line: 2.5, period: 'full_game' }],
  ['soccer', XOL, undefined, 'Over 2.5', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'Más de 2.5 goles', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'O2.5', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'o 2,5', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'Total Over 2.5', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'Over 2.5 Goals', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, 'Goles', 'Altas 2.5', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'Bajas 3.5', { kind: 'total', side: 'under', line: 3.5 }],
  ['soccer', XOL, undefined, 'Under 3.5', { kind: 'total', side: 'under', line: 3.5 }],
  ['soccer', XOL, undefined, 'U3.5', { kind: 'total', side: 'under', line: 3.5 }],
  ['soccer', XOL, undefined, 'Menos de 1.5 goles', { kind: 'total', side: 'under', line: 1.5 }],
  ['soccer', XOL, 'O/U', 'Over 2.25', { kind: 'total', side: 'over', line: 2.25 }],
  ['soccer', XOL, undefined, '1T Over 0.5', { kind: 'total', side: 'over', line: 0.5, period: 'first_half' }],
  ['soccer', XOL, undefined, 'Más de 0.5 goles primer tiempo', { kind: 'total', side: 'over', line: 0.5, period: 'first_half' }],
  ['soccer', XOL, undefined, 'HT Under 1.5', { kind: 'total', side: 'under', line: 1.5, period: 'first_half' }],
  ['soccer', XOL, undefined, '2H Over 1.5', { kind: 'total', side: 'over', line: 1.5, period: 'second_half' }],
  ['soccer', XOL, 'Segunda mitad - total', 'Menos de 1.5', { kind: 'total', side: 'under', line: 1.5, period: 'second_half' }],
  ['soccer', XOL, '1ª Mitad - total', 'Más de 1.5', { kind: 'total', side: 'over', line: 1.5, period: 'first_half' }],
  // ── fútbol: resultado ───────────────────────────────────────────────────
  ['soccer', MTY, 'ML', 'Monterrey', { kind: 'moneyline', side: 'away', team: 'Monterrey' }],
  ['soccer', MTY, undefined, 'Gana Monterrey', { kind: 'moneyline', side: 'away', team: 'Monterrey' }],
  ['soccer', MTY, 'Ganador del partido', 'Atlante', { kind: 'moneyline', side: 'home', team: 'Atlante' }],
  ['soccer', MTY, 'Moneyline', 'Rayados', { kind: 'moneyline', side: 'away', team: 'Monterrey' }],
  ['soccer', MTY, '1X2', 'Empate', { kind: 'match_result', side: 'draw' }],
  ['soccer', MTY, undefined, 'Empate', { kind: 'match_result', side: 'draw' }],
  ['soccer', MTY, 'Resultado Final (Tiempo Regular)', 'Monterrey', { kind: 'match_result', side: 'away' }],
  ['soccer', MTY, '1X2', 'Draw', { kind: 'match_result', side: 'draw' }],
  ['soccer', MTY, 'Doble oportunidad', '1X', { kind: 'double_chance', side: 'home_or_draw' }],
  ['soccer', MTY, undefined, 'X2', { kind: 'double_chance', side: 'draw_or_away' }],
  ['soccer', MTY, 'Double chance', '12', { kind: 'double_chance', side: 'home_or_away' }],
  ['soccer', MTY, undefined, 'Monterrey o empate', { kind: 'double_chance', side: 'draw_or_away', team: 'Monterrey' }],
  ['soccer', MTY, undefined, 'Empate o Atlante', { kind: 'double_chance', side: 'home_or_draw', team: 'Atlante' }],
  ['soccer', MTY, 'DNB', 'Monterrey', { kind: 'draw_no_bet', side: 'away', team: 'Monterrey' }],
  ['soccer', MTY, 'Empate no acción', 'Atlante', { kind: 'draw_no_bet', side: 'home' }],
  ['soccer', MTY, 'Apuesta sin empate', 'Monterrey', { kind: 'draw_no_bet', side: 'away' }],
  ['soccer', MTY, undefined, '1T Monterrey gana', { kind: 'moneyline', side: 'away', period: 'first_half' }],
  // ── fútbol: hándicaps ───────────────────────────────────────────────────
  ['soccer', XOL, 'Hándicap asiático', 'Atlas +0.5', { kind: 'handicap', side: 'away', line: 0.5, team: 'Atlas' }],
  ['soccer', XOL, 'AH', 'Xolos -0.25', { kind: 'handicap', side: 'home', line: -0.25 }],
  ['soccer', XOL, undefined, 'Xolos -1', { kind: 'handicap', side: 'home', line: -1 }],
  ['soccer', XOL, undefined, 'Handicap Atlas (+1.5)', { kind: 'handicap', side: 'away', line: 1.5 }],
  ['soccer', XOL, 'Hándicap asiático', 'Xolos 0', { kind: 'handicap', side: 'home', line: 0 }],
  ['soccer', XOL, 'Hándicap europeo', 'Xolos -1', { kind: 'euro_handicap', side: 'home', line: -1 }],
  ['soccer', XOL, 'Hándicap 1x2', 'Atlas (0:1)', { kind: 'euro_handicap', side: 'away', value: '0:1' }],
  ['soccer', XOL, undefined, '1T Hándicap Xolos -0.5', { kind: 'handicap', side: 'home', line: -0.5, period: 'first_half' }],
  // ── fútbol: especiales ──────────────────────────────────────────────────
  ['soccer', XOL, 'Ambos equipos marcan', 'Sí', { kind: 'btts', side: 'yes' }],
  ['soccer', XOL, undefined, 'Ambos anotan: Sí', { kind: 'btts', side: 'yes' }],
  ['soccer', XOL, undefined, 'Ambos anotan NO', { kind: 'btts', side: 'no' }],
  ['soccer', XOL, undefined, 'BTTS Yes', { kind: 'btts', side: 'yes' }],
  ['soccer', XOL, undefined, 'GG', { kind: 'btts', side: 'yes' }],
  ['soccer', XOL, undefined, 'NG', { kind: 'btts', side: 'no' }],
  ['soccer', XOL, undefined, 'Both teams to score - No', { kind: 'btts', side: 'no' }],
  ['soccer', XOL, undefined, '1T Ambos marcan sí', { kind: 'btts', side: 'yes', period: 'first_half' }],
  ['soccer', XOL, undefined, 'Más de 8.5 córners', { kind: 'corners_total', side: 'over', line: 8.5 }],
  ['soccer', XOL, 'Corners', 'Over 9.5', { kind: 'corners_total', side: 'over', line: 9.5 }],
  ['soccer', XOL, 'Total Tiros De Esquina', 'Menos de 10.5', { kind: 'corners_total', side: 'under', line: 10.5 }],
  ['soccer', XOL, undefined, '1T Más de 4.5 corners', { kind: 'corners_total', side: 'over', line: 4.5, period: 'first_half' }],
  ['soccer', XOL, undefined, 'Over 4.5 tarjetas', { kind: 'cards_total', side: 'over', line: 4.5 }],
  ['soccer', XOL, 'Total de tarjetas', 'Menos de 3.5', { kind: 'cards_total', side: 'under', line: 3.5 }],
  ['soccer', XOL, 'Cards', 'Under 5.5', { kind: 'cards_total', side: 'under', line: 5.5 }],
  ['soccer', XOL, 'Marcador exacto', '2-1', { kind: 'correct_score', value: '2:1' }],
  ['soccer', XOL, 'Correct score', '1:1', { kind: 'correct_score', value: '1:1' }],
  ['soccer', XOL, undefined, 'Resultado exacto 0-0', { kind: 'correct_score', value: '0:0' }],
  ['soccer', XOL, 'HT/FT', 'Xolos/Xolos', { kind: 'ht_ft', value: 'home/home' }],
  ['soccer', XOL, 'Medio tiempo/final', 'Empate/Atlas', { kind: 'ht_ft', value: 'draw/away' }],
  ['soccer', XOL, undefined, 'Xolos y ambos marcan', { kind: 'result_btts', value: 'home&yes' }],
  ['soccer', XOL, undefined, 'Más de 2.5 y ambos marcan', { kind: 'total_btts', value: 'over&yes', line: 2.5 }],
  ['soccer', XOL, undefined, 'Gana Atlas y más de 2.5', { kind: 'result_total', value: 'away&over', line: 2.5 }],
  ['soccer', XOL, 'Portería a cero', 'Xolos Sí', { kind: 'clean_sheet', side: 'yes', team: 'Xolos', marketTeam: 'home' }],
  ['soccer', XOL, undefined, 'Atlas gana a cero', { kind: 'win_to_nil', side: 'yes', marketTeam: 'away' }],
  ['soccer', XOL, 'Par/Impar', 'Impar', { kind: 'odd_even', side: 'odd' }],
  ['soccer', XOL, 'Goleador', 'Julián Quiñones', { kind: 'goalscorer', side: 'anytime', player: 'Julián Quiñones' }],
  ['soccer', XOL, undefined, 'Anota en cualquier momento: Henry Martín', { kind: 'goalscorer', side: 'anytime', player: 'Henry Martín' }],
  ['soccer', XOL, undefined, 'Primer goleador Raúl Jiménez', { kind: 'goalscorer', side: 'first', player: 'Raúl Jiménez' }],
  ['soccer', XOL, 'Total de goles', 'Xolos más de 1.5', { kind: 'team_total', side: 'over', line: 1.5, team: 'Xolos', marketTeam: 'home' }],
  ['soccer', XOL, 'Team total', 'Atlas Under 0.5', { kind: 'team_total', side: 'under', line: 0.5, marketTeam: 'away' }],
  ['soccer', XOL, undefined, '+2.5 goles', { kind: 'total', side: 'over', line: 2.5 }],
  ['soccer', XOL, undefined, 'Tiempo regular Empate', { kind: 'match_result', side: 'draw' }],
  ['ice_hockey', { home: 'Panthers', away: 'Rangers' }, 'Tiempo regular', 'Empate', { kind: 'match_result', side: 'draw', period: 'regulation' }],
  ['ice_hockey', { home: 'Panthers', away: 'Rangers' }, 'Puck line', 'Rangers +1.5', { kind: 'handicap', side: 'away', line: 1.5 }],
  ['ice_hockey', { home: 'Panthers', away: 'Rangers' }, undefined, 'Over 5.5 goles', { kind: 'total', side: 'over', line: 5.5 }],
  ['baseball', { home: 'Yankees', away: 'Red Sox' }, 'Run line', 'Yankees -1.5', { kind: 'handicap', side: 'home', line: -1.5 }],
  ['baseball', { home: 'Yankees', away: 'Red Sox' }, undefined, 'Más de 8.5 carreras', { kind: 'total', side: 'over', line: 8.5 }],
  ['american_football', { home: 'Packers', away: 'Falcons' }, undefined, 'Falcons +4.5', { kind: 'handicap', side: 'away', line: 4.5 }],
  ['soccer', MTY, undefined, 'Monterrey +1.5 goles', { kind: 'handicap', side: 'away', line: 1.5 }],
  // ── básquet ─────────────────────────────────────────────────────────────
  ['basketball', BOS, 'Moneyline', 'Celtics', { kind: 'moneyline', side: 'home' }],
  ['basketball', BOS, undefined, 'Knicks ML', { kind: 'moneyline', side: 'away' }],
  ['basketball', BOS, 'Spread', 'Celtics -5.5', { kind: 'handicap', side: 'home', line: -5.5 }],
  ['basketball', BOS, undefined, 'Knicks +5.5', { kind: 'handicap', side: 'away', line: 5.5 }],
  ['basketball', BOS, 'Total de puntos', 'Over 221.5', { kind: 'total', side: 'over', line: 221.5 }],
  ['basketball', BOS, undefined, 'Under 219.5 puntos', { kind: 'total', side: 'under', line: 219.5 }],
  ['basketball', BOS, undefined, 'Más de 221.5', { kind: 'total', side: 'over', line: 221.5 }],
  ['basketball', BOS, undefined, '1Q Over 55.5', { kind: 'total', side: 'over', line: 55.5, period: 'q1' }],
  ['basketball', BOS, undefined, 'Primer cuarto Celtics -1.5', { kind: 'handicap', side: 'home', line: -1.5, period: 'q1' }],
  ['basketball', BOS, undefined, '1H Knicks +3', { kind: 'handicap', side: 'away', line: 3, period: 'first_half' }],
  ['basketball', BOS, undefined, 'Primera mitad Over 110.5', { kind: 'total', side: 'over', line: 110.5, period: 'first_half' }],
  ['basketball', BOS, undefined, 'Celtics más de 112.5 puntos', { kind: 'team_total', side: 'over', line: 112.5, marketTeam: 'home' }],
  ['basketball', BOS, undefined, 'Jayson Tatum más de 26.5 puntos', { kind: 'player_points', side: 'over', line: 26.5, player: 'Jayson Tatum' }],
  ['basketball', BOS, undefined, 'Jalen Brunson Over 27.5 pts', { kind: 'player_points', side: 'over', line: 27.5, player: 'Jalen Brunson' }],
  ['basketball', BOS, undefined, 'Tatum Under 8.5 rebotes', { kind: 'player_rebounds', side: 'under', line: 8.5, player: 'Tatum' }],
  ['basketball', BOS, 'Asistencias jugador', 'Brunson más de 6.5 asistencias', { kind: 'player_assists', side: 'over', line: 6.5, player: 'Brunson' }],
  ['basketball', BOS, undefined, 'Derrick White Over 2.5 triples', { kind: 'player_threes', side: 'over', line: 2.5, player: 'Derrick White' }],
  ['basketball', BOS, undefined, 'Tatum 30+ puntos', { kind: 'player_points', value: '30+', player: 'Tatum' }],
  ['basketball', BOS, undefined, 'Tatum PRA Over 40.5', { kind: 'player_pra', side: 'over', line: 40.5, player: 'Tatum' }],
  ['basketball', BOS, 'Q2', 'Knicks ML', { kind: 'moneyline', side: 'away', period: 'q2' }],
  ['basketball', BOS, undefined, '2H Over 108.5', { kind: 'total', side: 'over', line: 108.5, period: 'second_half' }],
  // ── tenis ───────────────────────────────────────────────────────────────
  ['tennis', TEN, 'Ganador', 'Alcaraz', { kind: 'moneyline', side: 'home' }],
  ['tennis', TEN, undefined, 'Sinner ML', { kind: 'moneyline', side: 'away' }],
  ['tennis', TEN, undefined, 'Gana Sinner', { kind: 'moneyline', side: 'away' }],
  ['tennis', TEN, undefined, 'Alcaraz gana el primer set', { kind: 'moneyline', side: 'home', period: 'set_1' }],
  ['tennis', TEN, undefined, 'Set 2 Sinner', { kind: 'moneyline', side: 'away', period: 'set_2' }],
  ['tennis', TEN, 'Total de juegos', 'Más de 22.5', { kind: 'total', side: 'over', line: 22.5 }],
  ['tennis', TEN, undefined, 'Over 22.5 games', { kind: 'total', side: 'over', line: 22.5 }],
  ['tennis', TEN, undefined, 'Under 9.5 juegos primer set', { kind: 'total', side: 'under', line: 9.5, period: 'set_1' }],
  ['tennis', TEN, 'Hándicap de juegos', 'Alcaraz -3.5', { kind: 'handicap', side: 'home', line: -3.5 }],
  ['tennis', TEN, undefined, 'Sinner +4.5 juegos', { kind: 'handicap', side: 'away', line: 4.5 }],
  ['tennis', TEN, 'Hándicap de sets', 'Alcaraz -1.5', { kind: 'set_handicap', side: 'home', line: -1.5 }],
  ['tennis', TEN, undefined, 'Sinner +1.5 sets', { kind: 'set_handicap', side: 'away', line: 1.5 }],
  ['tennis', TEN, undefined, 'Sinner gana un set: Sí', { kind: 'wins_a_set', side: 'yes', marketTeam: 'away' }],
  ['tennis', TEN, 'Marcador exacto', '2-0', { kind: 'correct_score', value: '2:0' }],
  ['tennis', TEN, undefined, 'Alcaraz más de 12.5 juegos', { kind: 'team_total', side: 'over', line: 12.5, marketTeam: 'home' }],
  ['tennis', TEN, undefined, '1er set Alcaraz -1.5', { kind: 'handicap', side: 'home', line: -1.5, period: 'set_1' }],
  // ── sin nombres de evento (tip de un solo equipo) ───────────────────────
  ['baseball', { participants: ['Yankees'] }, undefined, 'Yankees -1.5', { kind: 'handicap', line: -1.5, team: 'Yankees' }],
  ['american_football', { participants: ['Packers'] }, 'Spread', 'Packers -4.5', { kind: 'handicap', line: -4.5, team: 'Packers' }],
  ['ice_hockey', { participants: ['Panthers'] }, 'Moneyline', 'Panthers', { kind: 'moneyline', team: 'Panthers' }],
];

describe('MarketNormalizer — tipster phrases → canonical markets', () => {
  it.each(OK_ROWS)('%s · %s / %s → %j', (sport, event, market, selection, exp) => {
    const r = norm.normalize({ sport, event, marketText: market, selectionText: selection, suggested: { kind: exp.kind as never } });
    expect(r.status, r.notes.join(' | ')).toBe('OK');
    const l = r.leg!;
    expect(l.market.kind).toBe(exp.kind);
    expect(l.market.period).toBe(exp.period ?? 'full_game');
    if (exp.side) expect(l.selection.side).toBe(exp.side);
    if (exp.line !== undefined) expect(l.selection.line).toBe(exp.line);
    if (exp.team) expect(l.selection.team).toBe(exp.team === 'Monterrey' && selection === 'Rayados' ? 'Monterrey' : exp.team);
    if (exp.player) expect(l.selection.player).toBe(exp.player);
    if (exp.value) expect(l.selection.value).toBe(exp.value);
    if (exp.marketTeam) expect(l.market.team).toBe(exp.marketTeam);
    expect(r.source).toMatch(/rule|alias/);
  });

  it('has at least 120 phrases in the reference table', () => {
    expect(OK_ROWS.length).toBeGreaterThanOrEqual(120);
  });
});

describe('MarketNormalizer — review regressions (no false positives)', () => {
  const HOCKEY = { home: 'Panthers', away: 'Rangers' };
  const BB = { home: 'Yankees', away: 'Red Sox' };
  it('unsupported periods never become the full game', () => {
    expect(norm.normalize({ sport: 'ice_hockey', event: HOCKEY, selectionText: 'Over 1.5 2do periodo', suggested: { kind: 'total' } }).status).toBe('REVIEW');
    expect(norm.normalize({ sport: 'baseball', event: BB, marketText: 'F5 ML', selectionText: 'Yankees', suggested: { kind: 'moneyline' } }).status).toBe('REVIEW');
    expect(norm.normalize({ sport: 'baseball', event: BB, selectionText: 'Yankees primeras 5 entradas', suggested: { kind: 'moneyline' } }).status).toBe('REVIEW');
    const s4 = norm.normalize({ sport: 'tennis', event: TEN, marketText: 'Ganador 4to set', selectionText: 'Sinner', suggested: { kind: 'moneyline' } });
    expect(s4.leg?.market.period).toBe('set_4');
    const s2 = norm.normalize({ sport: 'tennis', event: TEN, selectionText: 'Ganador 2 set Sinner', suggested: { kind: 'moneyline' } });
    expect(s2.leg?.market.period).toBe('set_2');
  });

  it('"o empata" / "no pierde" are double chance; a score in the text is not a moneyline', () => {
    expect(norm.normalize({ sport: 'soccer', event: MTY, selectionText: 'Gana Monterrey o empata', suggested: { kind: 'double_chance' } }).leg).toMatchObject({ market: { kind: 'double_chance' }, selection: { side: 'draw_or_away' } });
    expect(norm.normalize({ sport: 'soccer', event: MTY, selectionText: 'Atlante no pierde', suggested: { kind: 'double_chance' } }).leg?.selection.side).toBe('home_or_draw');
    const cs = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Atlas gana 2-0' });
    expect(cs.status).toBe('REVIEW');
    expect(cs.leg?.market.kind ?? cs.rules?.kind).toBe('correct_score');
    expect(cs.rules?.value).toBe('0:2');
  });

  it('American odds next to a team are odds, never a handicap line', () => {
    const r = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Atlas ML +150', suggested: { kind: 'moneyline' } });
    expect(r.leg).toMatchObject({ market: { kind: 'moneyline' }, selection: { side: 'away' } });
    expect(r.leg?.selection.line).toBeUndefined();
    const h = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Atlas +150' });
    expect(h.leg?.market.kind).not.toBe('handicap');
  });

  it('a validated alias that contradicts the selection wording goes to review; team does not leak into non-team markets', () => {
    const r = norm.normalize({ sport: 'soccer', event: { home: 'Chivas', away: 'Queretaro' }, marketText: 'Total', selectionText: 'Chivas más de 1.5', suggested: { kind: 'total' } });
    expect(r.status).toBe('REVIEW');
    expect(r.leg?.market.team).toBeUndefined();
  });

  it('two player stats in one selection are not collapsed into one prop', () => {
    expect(norm.normalize({ sport: 'basketball', event: BOS, selectionText: 'Tatum 25+ pts y 10+ reb', suggested: { kind: 'player_points' } }).status).not.toBe('OK');
  });

  it('bet365 «Crear apuesta» 3-way integer lines: «Más de 0 goles» = over 0.5 when the AI says so (no review)', () => {
    const r = norm.normalize({ sport: 'soccer', event: { home: 'Kairat Almaty', away: 'Panathinaikos' }, marketText: '1ª mitad - Goles', selectionText: 'Más de 0 goles en la 1ª mitad', suggested: { kind: 'total', line: 0.5 } });
    expect(r.status).toBe('OK');
    expect(r.leg).toMatchObject({ market: { kind: 'total', period: 'first_half' }, selection: { side: 'over', line: 0.5 } });
    // a real disagreement still goes to review
    expect(norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Más de 2.5 goles', suggested: { kind: 'total', line: 3.5 } }).status).toBe('REVIEW');
  });

  it('«tiros al arco» / «remates a puerta» are shots on target; of a team when it names one (user correction 2026-10-22)', () => {
    const FLA = { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' };
    expect(norm.normalize({ sport: 'soccer', event: FLA, selectionText: 'Más de 2.5 Flamengo RJ Tiros al Arco' }).leg).toMatchObject({ market: { kind: 'team_shots_on_target', team: 'home' }, selection: { side: 'over', line: 2.5 } });
    expect(norm.normalize({ sport: 'soccer', event: FLA, selectionText: 'Estudiantes +1.5 remates a puerta' }).leg).toMatchObject({ market: { kind: 'team_shots_on_target', team: 'away' }, selection: { side: 'over', line: 1.5 } });
    expect(norm.normalize({ sport: 'soccer', event: FLA, selectionText: 'Más de 8.5 remates a puerta' }).leg).toMatchObject({ market: { kind: 'shots_on_target_total' }, selection: { side: 'over', line: 8.5 } });
    expect(norm.normalize({ sport: 'soccer', event: FLA, selectionText: 'Over 23.5 remates' }).leg).toMatchObject({ market: { kind: 'shots_total' }, selection: { side: 'over', line: 23.5 } });
    expect(norm.normalize({ sport: 'soccer', event: FLA, selectionText: 'Pedro más de 1.5 tiros a puerta' }).status).not.toBe('OK');
    // «Tiros al Arco» sin el equipo en el texto, pero la IA dice de quién es → del equipo
    expect(norm.normalize({ sport: 'soccer', event: FLA, marketText: 'Tiros al Arco', selectionText: 'Más de 1.5', suggested: { kind: 'team_shots_on_target', side: 'over', line: 1.5, team: 'Estudiantes de La Plata' } })).toMatchObject({ status: 'OK', leg: { market: { kind: 'team_shots_on_target', team: 'away' } } });
  });

  it('bet365 «Más de +1.5: Equipo Mercado» of ONE team: goals, cards, corners (user correction 2026-10-22)', () => {
    const OFI = { home: 'OFI Crete', away: 'Bayer Leverkusen' };
    expect(norm.normalize({ sport: 'soccer', event: OFI, marketText: 'Goles en total', selectionText: 'Más de +1.5', suggested: { kind: 'team_total', side: 'over', line: 1.5, team: 'Bayer Leverkusen' } })).toMatchObject({ status: 'OK', leg: { market: { kind: 'team_total', team: 'away' }, selection: { side: 'over', line: 1.5 } } });
    expect(norm.normalize({ sport: 'soccer', event: OFI, marketText: 'Total de Tarjetas', selectionText: 'Más de +1.5', suggested: { kind: 'cards_total', side: 'over', line: 1.5, team: 'OFI Crete' } })).toMatchObject({ status: 'OK', leg: { market: { kind: 'team_cards', team: 'home' } } });
    expect(norm.normalize({ sport: 'soccer', event: OFI, selectionText: 'Bayer Leverkusen más de 4.5 córners' }).leg).toMatchObject({ market: { kind: 'team_corners', team: 'away' } });
    // a goals total stays a match total unless the AI says team_total
    expect(norm.normalize({ sport: 'soccer', event: OFI, selectionText: 'Más de 2.5', suggested: { kind: 'total', side: 'over', line: 2.5, team: 'OFI Crete' } }).leg?.market.kind).toBe('total');
  });

  it('audit 2026-10-22: «Rennes 4+ tiros a puerta» = more than 3.5; «Hándicap 3 Formas: Estudiantes +2» is a 3-way handicap', () => {
    const a = new AliasStore(Store.memory());
    a.seed(marketSeed());
    const n = new MarketNormalizer(a);
    expect(n.normalize({ sport: 'soccer', event: { home: 'Juventus', away: 'Rennes' }, selectionText: 'Rennes 4+ tiros a puerta' }).leg).toMatchObject({ market: { kind: 'team_shots_on_target', team: 'away' }, selection: { side: 'over', line: 3.5 } });
    expect(n.normalize({ sport: 'soccer', event: { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' }, marketText: 'Hándicap 3 Formas', selectionText: 'Estudiantes de La Plata +2' })).toMatchObject({ status: 'OK', leg: { market: { kind: 'euro_handicap' }, selection: { side: 'away', line: 2 } } });
  });

  it('"Altas 2.5" is a total, not the team Atlas', () => {
    expect(norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Altas 2.5' }).leg).toMatchObject({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } });
  });
});

describe('MarketNormalizer — precision rules', () => {
  it('without confirmation, inferred readings go to review (team name only, bare team total)', () => {
    expect(norm.normalize({ sport: 'soccer', event: MTY, selectionText: 'Monterrey' }).status).toBe('REVIEW');
    expect(norm.normalize({ sport: 'soccer', event: XOL, marketText: 'Total de goles', selectionText: 'Xolos más de 1.5' }).status).toBe('REVIEW');
    // explicit keywords do not need confirmation
    expect(norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Over 2.5' }).status).toBe('OK');
  });

  it('LLM and rules disagreeing → REVIEW with the reason', () => {
    const r = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Over 2.5', suggested: { kind: 'corners_total' } });
    expect(r.status).toBe('REVIEW');
    expect(r.notes.join(' ')).toMatch(/LLM read corners_total, rules read total/);
    const line = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Over 2.5', suggested: { kind: 'total', line: 3.5 } });
    expect(line.status).toBe('REVIEW');
    const period = norm.normalize({ sport: 'soccer', event: XOL, selectionText: 'Over 0.5', suggested: { kind: 'total', period: 'first_half' } });
    expect(period.status).toBe('REVIEW');
  });

  it('a market only the LLM understood is prepared WITH a warning and recorded as a suggested alias (D6)', () => {
    const store = Store.memory();
    const aliases = new AliasStore(store);
    aliases.seed(marketSeed());
    const n = new MarketNormalizer(aliases);
    const r = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Línea de gol asiática', selectionText: 'Arriba', suggested: { kind: 'total', side: 'over', line: 2.5 } }, { betId: 'b1' });
    expect(r.status).toBe('OK');
    expect(r.source).toBe('llm');
    expect(r.warnings[0]).toMatch(/understood only by the AI/);
    const pending = aliases.list({ status: 'suggested' });
    expect(pending[0]).toMatchObject({ phrase: 'Línea de gol asiática', status: 'suggested', source: 'llm', target: { kind: 'total' } });
    // a suggested alias is never used automatically
    const again = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Línea de gol asiática', selectionText: 'Arriba 2.5' });
    expect(again.source).not.toBe('alias');
    // once validated it is
    aliases.setStatus(pending[0]!.id, 'validated');
    const validated = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Línea de gol asiática', selectionText: 'Arriba 2.5' });
    expect(validated.source).toBe('alias');
    expect(validated.leg?.market.kind).toBe('total');
    expect(validated.leg?.selection).toMatchObject({ side: 'over', line: 2.5 });
  });

  it('fuzzy look-alikes only suggest; unknown phrases are reported and recorded', () => {
    const store = Store.memory();
    const aliases = new AliasStore(store);
    aliases.seed(marketSeed());
    const n = new MarketNormalizer(aliases);
    const f = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Doble oportunidadd', selectionText: 'Xolos' });
    expect(f.status).toBe('REVIEW');
    const u = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Zzz raro', selectionText: 'qwerty' });
    expect(u.status).toBe('UNRECOGNIZED');
    const rows = aliases.list({ status: ['suggested', 'unknown'] });
    expect(rows.map((r) => r.status).sort()).toEqual(['suggested', 'unknown']);
  });

  it('rejected aliases are not suggested again; validated ones keep priority over the grammar', () => {
    const store = Store.memory();
    const aliases = new AliasStore(store);
    aliases.record({ scope: 'market', sport: 'soccer', phrase: 'Goles asiáticos', target: { kind: 'total' }, status: 'suggested', source: 'llm' });
    store.flush();
    const id = aliases.list({ status: 'suggested' })[0]!.id;
    aliases.setStatus(id, 'rejected');
    aliases.record({ scope: 'market', sport: 'soccer', phrase: 'Goles asiáticos', target: { kind: 'total' }, status: 'suggested', source: 'llm' });
    store.flush();
    expect(aliases.list({ status: 'suggested' })).toHaveLength(0);
    aliases.add('market', 'soccer', 'Especial goles', { kind: 'team_total', team: 'home' });
    const n = new MarketNormalizer(aliases);
    const r = n.normalize({ sport: 'soccer', event: XOL, marketText: 'Especial goles', selectionText: 'Over 1.5' });
    expect(r.leg?.market).toMatchObject({ kind: 'team_total', team: 'home' });
  });

  it('seed dictionary skips labels that would map one phrase to two markets', () => {
    const seed = marketSeed();
    const keys = seed.map((s) => `${s.sport}|${s.phrase.toLowerCase()}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(seed.find((s) => s.phrase === 'Total juegos' && s.sport === 'tennis')).toBeUndefined();
    expect(seed.find((s) => s.phrase === 'ml')?.target.kind).toBe('moneyline');
  });
});
