import { builder, OE, PERIOD_NAME, WIN2, YN, type MarketSpec } from './spec.js';

const full = (() => {
  const { m, total, hcp, pair } = builder({ sport: 'tennis', period: 'full_game' });
  return [
    m('moneyline', [186], WIN2, { inIndex: true, labels: ['Ganador', 'Match Winner', 'Moneyline'] }),
    hcp('handicap', [187], { labels: ['Hándicap de juego', 'Games Handicap'] }),
    hcp('set_handicap', [188], { labels: ['Hándicap de Set', 'Set Handicap'] }),
    total('total', [189], { labels: ['Total juegos', 'Total Games'] }),
    ...pair('team_total', [190], [191], { over: [12], under: [13] }, { line: 'total', priority: 'P1', labels: ['Total juegos', 'Player Total Games'] }),
    ...pair('wins_a_set', [192], [193], YN, { priority: 'P1', labels: ['Gana un set', 'To Win A Set'] }),
    m('correct_score', [199], {}, { value: 'score', priority: 'P1', labels: ['Marcador exacto', 'Correct Score (sets)'] }),
    m('result_total', [1055], {}, { value: 'result_total', priority: 'P1', labels: ['Ganador y total', 'Winner & Total'] }),
    m('odd_even', [198], OE, { priority: 'P2', labels: ['Juegos par/impar', 'Odd/Even Games'] }),
  ];
})();

function set(p: 'set_1' | 'set_2' | 'set_3' | 'set_4' | 'set_5'): MarketSpec[] {
  const { m, total, hcp } = builder({ sport: 'tennis', period: p });
  const namePattern = PERIOD_NAME[p]!;
  const out = [
    m('moneyline', [202], WIN2, { namePattern, labels: ['set - ganador', 'Set Winner'] }),
    total('total', [204], { namePattern, labels: ['set - total juegos', 'Set Total Games'] }),
    m('correct_score', [207], {}, { namePattern, value: 'score', priority: 'P1', labels: ['set - marcador exacto', 'Set Correct Score'] }),
  ];
  if (p === 'set_1') out.push(hcp('handicap', [203], { labels: ['Primer set - hándicap de juego', '1st Set Games Handicap'] }));
  return out;
}

export const TENNIS: MarketSpec[] = [...full, ...set('set_1'), ...set('set_2'), ...set('set_3'), ...set('set_4'), ...set('set_5')];
