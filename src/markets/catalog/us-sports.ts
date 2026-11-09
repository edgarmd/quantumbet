import { DC, OE, PERIOD_NAME, PLAYER_OU, WIN2, WIN3, YN, builder, type MarketSpec } from './spec.js';
import type { SportKey } from '../../model/market.js';

/** NFL / NBA share market typeIds (Altenar "US" template). */
function usTemplate(sport: 'basketball' | 'american_football'): MarketSpec[] {
  const f = builder({ sport, period: 'full_game' });
  const h1 = builder({ sport, period: 'first_half' });
  const h2 = builder({ sport, period: 'second_half' });
  const out: MarketSpec[] = [
    f.m('moneyline', [219], WIN2, { inIndex: true, labels: ['Ganador (incl. prórroga)', 'Moneyline'] }),
    f.hcp('handicap', [223], { inIndex: true, labels: ['Hándicap (incl. prórroga)', 'Spread', 'Point Spread'] }),
    f.total('total', [225], { inIndex: true, labels: ['Totales (incl. prórroga)', 'Total Points', 'Over/Under'] }),
    ...f.pair('team_total', [227], [228], { over: [12], under: [13] }, { line: 'total', labels: ['Totales (incl. prórroga)', 'Team Total'] }),
    f.m('odd_even', [229], OE, { priority: 'P2', labels: ['Par/impar (incl. prórroga)', 'Odd/Even'] }),
    h1.m('moneyline', [64], WIN2, { labels: ['1ª Mitad - Apuesta sin empate', '1st Half Moneyline'] }),
    h1.m('draw_no_bet', [64], WIN2, { labels: ['1ª Mitad - Apuesta sin empate'] }),
    h1.m('match_result', [60], WIN3, { labels: ['1ª Mitad - 1x2'] }),
    h1.hcp('handicap', [66], { labels: ['1ª Mitad - Hándicap', '1st Half Spread'] }),
    h1.total('total', [68], { labels: ['1ª Mitad - total', '1st Half Total'] }),
    ...h1.pair('team_total', [69], [70], { over: [12], under: [13] }, { line: 'total', labels: ['1ª Mitad - total'] }),
    h1.m('odd_even', [74], OE, { priority: 'P2', labels: ['1ª Mitad - Par/Impar'] }),
    h2.m('moneyline', [86], WIN2, { labels: ['2ª Mitad - Apuesta sin empate', '2nd Half Moneyline'] }),
    h2.m('draw_no_bet', [86], WIN2, { labels: ['2ª Mitad - Apuesta sin empate'] }),
    h2.m('match_result', [83], WIN3, { priority: 'P1', labels: ['2ª Mitad - 1x2'] }),
    h2.hcp('handicap', [88], { labels: ['2ª Mitad - hándicap', '2nd Half Spread'] }),
    h2.total('total', [90], { labels: ['2ª Mitad - total', '2nd Half Total'] }),
    h2.m('odd_even', [94], OE, { priority: 'P2', labels: ['2ª Mitad - par/impar'] }),
  ];
  for (const q of ['q1', 'q2', 'q3'] as const) {
    const b = builder({ sport, period: q });
    const namePattern = PERIOD_NAME[q]!;
    out.push(
      b.m('moneyline', [302], WIN2, { namePattern, labels: ['cuarto - apuesta sin empate', 'Quarter Moneyline'] }),
      b.m('draw_no_bet', [302], WIN2, { namePattern, labels: ['cuarto - apuesta sin empate'] }),
      b.m('match_result', [235], WIN3, { namePattern, labels: ['cuarto - 1x2'] }),
      b.hcp('handicap', [303], { namePattern, labels: ['cuarto - hándicap', 'Quarter Spread'] }),
      b.total('total', [236], { namePattern, labels: ['Cuarto - Totales', 'Quarter Total'] }),
      ...b.pair('team_total', [756], [757], { over: [12], under: [13] }, { namePattern, line: 'total', priority: 'P1', labels: ['cuarto - total'] }),
      b.m('odd_even', [304], OE, { namePattern, priority: 'P2', labels: ['cuarto - par/impar'] }),
    );
  }
  const q4 = builder({ sport, period: 'q4' });
  out.push(
    q4.m('moneyline', [613], WIN2, { labels: ['Cuarto cuarto - apuesta sin empate'] }),
    q4.m('draw_no_bet', [613], WIN2, { labels: ['Cuarto cuarto - apuesta sin empate'] }),
    q4.hcp('handicap', [614], { labels: ['Cuarto cuarto - hándicap'] }),
    q4.total('total', [615], { labels: ['Cuarto cuarto - totales'] }),
  );
  if (sport === 'basketball') {
    out.push(
      f.m('player_points', [768, 18625], PLAYER_OU, { player: 'odd', milestoneTypeIds: [2105], labels: ['Puntos de Jugador Más de/Menos de (incl. prórroga)', 'Player Points'] }),
      f.m('player_rebounds', [772, 18628], PLAYER_OU, { player: 'odd', milestoneTypeIds: [2107], labels: ['Rebotes de jugador Más de/Menos de (incl. prórroga)', 'Player Rebounds'] }),
      f.m('player_assists', [770, 18626], PLAYER_OU, { player: 'odd', milestoneTypeIds: [31042], labels: ['Asistencias de jugador Más de/Menos de (incl. prórroga)', 'Player Assists'] }),
      f.m('player_threes', [774, 18630], PLAYER_OU, { player: 'odd', milestoneTypeIds: [2111], labels: ['Triples anotados de jugador Mas de / Menos de (incl. prorroga)', 'Player Threes'] }),
      f.m('player_pra', [18644, 30072], PLAYER_OU, { player: 'odd', milestoneTypeIds: [2110], priority: 'P1', labels: ['Pts-reb-ast totales del jugador (incl. prórroga)', 'Player PRA'] }),
      // combinados de dos estadísticas (ids de las escaleras de la NBA en Playdoit, vistos el 2026-11-09)
      f.m('player_pts_reb', [18642, 30070], PLAYER_OU, { player: 'odd', labels: ['Puntos y rebotes (incl. prórroga)', 'Player Points + Rebounds'] }),
      f.m('player_pts_ast', [18643, 30071], PLAYER_OU, { player: 'odd', labels: ['Puntos y asistencias (incl. prórroga)', 'Player Points + Assists'] }),
      f.m('player_reb_ast', [18645, 30073], PLAYER_OU, { player: 'odd', labels: ['Rebotes y asistencias (incl. prórroga)', 'Player Rebounds + Assists'] }),
    );
  }
  return out;
}

function baseball(): MarketSpec[] {
  const f = builder({ sport: 'baseball', period: 'full_game' });
  return [
    f.m('moneyline', [251], WIN2, { inIndex: true, labels: ['Ganador (incl. extra innings)', 'Moneyline'] }),
    f.hcp('handicap', [256], { inIndex: true, labels: ['Run line', 'Hándicap'] }),
    f.total('total', [258], { inIndex: true, labels: ['Total de carreras', 'Total Runs'] }),
    ...f.pair('team_total', [260], [261], { over: [12], under: [13] }, { line: 'total', labels: ['Team Total'] }),
  ];
}

function hockey(): MarketSpec[] {
  const f = builder({ sport: 'ice_hockey', period: 'full_game' });
  const r = builder({ sport: 'ice_hockey', period: 'regulation' });
  const p1 = builder({ sport: 'ice_hockey', period: 'first_period' });
  return [
    f.m('moneyline', [406], WIN2, { inIndex: true, labels: ['Ganador (incl. prórroga y penaltis)', 'Moneyline'] }),
    f.hcp('handicap', [410], { labels: ['Puck line', 'Hándicap'] }),
    f.total('total', [412], { labels: ['Total (incl. prórroga y penaltis)', 'Total Goals'] }),
    ...f.pair('team_total', [414], [415], { over: [12], under: [13] }, { line: 'total', labels: ['Team Total'] }),
    f.m('match_result', [1], WIN3, { labels: ['Resultado Final (Tiempo Regular)', '1x2'] }),
    f.m('draw_no_bet', [11], WIN2, { labels: ['Empate No Accion'] }),
    f.m('double_chance', [10], DC, { labels: ['Doble oportunidad'] }),
    f.m('btts', [29], YN, { labels: ['Ambos equipos marcan'] }),
    r.m('match_result', [1], WIN3, { labels: ['Resultado Final (Tiempo Regular)'] }),
    r.m('moneyline', [1], WIN2, { labels: ['Resultado Final (Tiempo Regular)'] }),
    r.m('draw_no_bet', [11], WIN2, { labels: ['Empate No Accion'] }),
    r.total('total', [18], { labels: ['Total'] }),
    r.m('double_chance', [10], DC, { labels: ['Doble oportunidad'] }),
    r.m('btts', [29], YN, { labels: ['Ambos equipos marcan'] }),
    p1.m('match_result', [443], WIN3, { labels: ['1er periodo - 1x2'] }),
    p1.hcp('handicap', [460], { labels: ['1er periodo - hándicap'] }),
    p1.total('total', [446], { labels: ['1er periodo - total'] }),
    p1.m('btts', [452], YN, { labels: ['1er periodo - ambos marcan'] }),
    p1.m('double_chance', [529], DC, { labels: ['1er periodo - doble oportunidad'] }),
  ];
}

export const US_SPORTS: Record<Exclude<SportKey, 'soccer' | 'tennis'>, MarketSpec[]> = {
  basketball: usTemplate('basketball'),
  american_football: usTemplate('american_football'),
  baseball: baseball(),
  ice_hockey: hockey(),
};
