import { builder, DC, EHCP, OE, SCORER, WIN2, WIN3, YN, type MarketSpec } from './spec.js';

function period(p: 'full_game' | 'regulation' | 'first_half' | 'second_half'): MarketSpec[] {
  const { m, total, hcp, pair } = builder({ sport: 'soccer', period: p });
  const t = (ft: number, h1: number, h2: number) => (p === 'first_half' ? h1 : p === 'second_half' ? h2 : ft);
  const full = p === 'full_game' || p === 'regulation';
  const out: MarketSpec[] = [
    m('match_result', [t(1, 60, 83)], WIN3, { inIndex: full, labels: ['Resultado Final (Tiempo Regular)', '1x2', 'Match Result', 'Full Time Result'] }),
    m('moneyline', [t(1, 60, 83)], WIN2, { inIndex: full, labels: ['Ganador', 'Moneyline', 'Match Winner'] }),
    m('double_chance', [t(10, 63, 85)], DC, { inIndex: full, labels: ['Doble oportunidad', 'Double Chance'] }),
    m('draw_no_bet', [t(11, 64, 86)], WIN2, { inIndex: full, labels: ['Empate No Accion', 'Apuesta sin empate', 'Draw No Bet'] }),
    total('total', [t(18, 68, 90)], { inIndex: full, labels: ['Total', 'Total de goles', 'Total Goals', 'Over/Under'] }),
    hcp('handicap', [t(16, 66, 88)], { labels: ['Hándicap Asiatico', 'Asian Handicap'] }),
    m('btts', [t(29, 75, 95)], YN, { inIndex: full, labels: ['Ambos equipos marcan', 'Both Teams To Score'] }),
    ...pair('team_total', [t(19, 69, 91)], [t(20, 70, 92)], { over: [12], under: [13] }, { line: 'total', labels: ['total de goles', 'Team Total'] }),
    m('euro_handicap', [t(14, 65, 87)], EHCP, { line: 'euro_handicap', priority: 'P1', labels: ['Hándicap 1x2', 'European Handicap', '3-Way Handicap'] }),
    m('correct_score', [t(45, 81, 98)], {}, { value: 'score', priority: 'P1', labels: ['Marcador exacto', 'Correct Score'] }),
    m('odd_even', [t(26, 74, 94)], OE, { priority: 'P1', labels: ['Par/Impar', 'Odd/Even'] }),
    ...pair('clean_sheet', [t(31, 76, 96)], [t(32, 77, 97)], YN, { priority: 'P1', labels: ['Portería a cero', 'Clean Sheet'] }),
  ];
  if (p !== 'second_half') {
    out.push(total('corners_total', [t(166, 177, 0)], { labels: ['Total Tiros De Esquina', 'Total Corners'] }));
    out.push(total('cards_total', [t(139, 152, 0)], { labels: ['Total de tarjetas', 'Total Cards'] }));
    // de un equipo (vistos en vivo 2026-10-22: «Flamengo - Total Tiros De Esquina» 167/168, 1ª mitad 178/179)
    out.push(...pair('team_corners', [t(167, 178, 0)], [t(168, 179, 0)], { over: [12], under: [13] }, { line: 'total', priority: 'P1', labels: ['Total Tiros De Esquina', 'Team Corners'] }));
  }
  if (full) out.push(...pair('team_cards', [140], [141], { over: [12], under: [13] }, { line: 'total', priority: 'P1', labels: ['Total de tarjetas', 'Team Cards'] }));
  if (full) {
    // remates (live Playdoit 2026-10-22, Flamengo vs Estudiantes): «X Remates a Puerta totales» 15726/15727, del partido 15737;
    // «Remates Totales» 15738 y por equipo 15728/15729. Varias líneas por mercado, como los córners (la línea va en el nombre).
    out.push(
      total('shots_on_target_total', [15737], { priority: 'P1', labels: ['Remates a Puerta totales', 'Total Shots On Target'] }),
      ...pair('team_shots_on_target', [15726], [15727], { over: [12], under: [13] }, { line: 'total', priority: 'P1', labels: ['Remates a Puerta totales', 'Team Shots On Target'] }),
      total('shots_total', [15738], { priority: 'P1', labels: ['Remates Totales', 'Total Shots'] }),
      ...pair('team_shots', [15728], [15729], { over: [12], under: [13] }, { line: 'total', priority: 'P1', labels: ['Remates Totales', 'Team Shots'] }),
    );
  }
  if (full) {
    out.push(
      m('ht_ft', [47], {}, { value: 'ht_ft', priority: 'P1', labels: ['Primera mitad/final del partido', 'Half Time/Full Time'] }),
      m('result_btts', [35], {}, { value: 'result_btts', priority: 'P1', labels: ['1x2 y ambos equipos marcan', 'Result & BTTS'] }),
      m('total_btts', [36], {}, { value: 'total_btts', priority: 'P1', labels: ['Total y ambos equipos marcan', 'Total & BTTS'] }),
      m('result_total', [37], {}, { value: 'result_total', priority: 'P1', labels: ['1x2 y total', 'Result & Total'] }),
      ...pair('win_to_nil', [33], [34], YN, { priority: 'P1', labels: ['gana a cero', 'Win To Nil'] }),
      m('goalscorer', [21001], SCORER, { player: 'market', priority: 'P1', labels: ['Goleador', 'Anytime Goalscorer'] }),
    );
  }
  return out;
}

export const SOCCER: MarketSpec[] = [...period('full_game'), ...period('regulation'), ...period('first_half'), ...period('second_half')];
