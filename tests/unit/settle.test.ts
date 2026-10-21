import { describe, expect, it } from 'vitest';
import type { Leg } from '../../src/model/bet.js';
import { combine, settleLeg, type MatchScore } from '../../src/verify/settle.js';

const leg = (market: Partial<Leg['market']>, selection: Partial<Leg['selection']>, raw?: Leg['raw']): Leg => ({ sport: 'soccer', event: { home: 'Real Madrid', away: 'Sevilla' }, market: { kind: 'total', period: 'full_game', ...market }, selection, ...(raw ? { raw } : {}) }) as Leg;
const M: MatchScore = { home: 4, away: 1, firstHalf: { home: 2, away: 0 }, corners: { home: 6, away: 2 }, homeName: 'Real Madrid', awayName: 'Sevilla' };
const v = (l: Leg, m = M, swapped = false) => settleLeg(l, m, { swapped, nameIs: (w, side) => (side === 'home' ? /madrid/i : /sevilla/i).test(w) }).verdict;

describe('calificar con el marcador real (Real Madrid 4-1 Sevilla, 1T 2-0, córners 8)', () => {
  it('totales: más/menos, línea exacta = nulo, 1.er tiempo, córners', () => {
    expect(v(leg({}, { side: 'under', line: 4.5 }))).toBe('lost');
    expect(v(leg({}, { side: 'over', line: 2.5 }))).toBe('won');
    expect(v(leg({}, { side: 'over', line: 5 }))).toBe('void');
    expect(v(leg({ period: 'first_half' }, { side: 'over', line: 1.5 }))).toBe('won');
    expect(v(leg({ kind: 'corners_total' }, { side: 'under', line: 12 }))).toBe('won');
    expect(v(leg({}, { side: 'over', line: 2.25 }))).toBe('unknown'); // asiático de cuarto
  });
  it('ganador, doble oportunidad, empate no acción, ambos anotan, hándicap, total por equipo', () => {
    expect(v(leg({ kind: 'moneyline' }, { side: 'home', team: 'Real Madrid' }))).toBe('won');
    expect(v(leg({ kind: 'double_chance' }, { side: 'draw_or_away' }))).toBe('lost');
    expect(v(leg({ kind: 'draw_no_bet' }, { team: 'Sevilla' }), { ...M, home: 1, away: 1 })).toBe('void');
    expect(v(leg({ kind: 'btts' }, { side: 'yes' }))).toBe('won');
    expect(v(leg({ kind: 'handicap' }, { team: 'Sevilla', line: 2.5 }))).toBe('lost');
    expect(v(leg({ kind: 'team_total' }, { team: 'Sevilla', side: 'over', line: 0.5 }))).toBe('won');
  });
  it('«Visita vs Local» escrito al revés: se voltea el marcador', () => {
    expect(v(leg({ kind: 'moneyline' }, { side: 'home' }), M, true)).toBe('lost'); // nuestro «local» es su visitante
  });
  it('nunca inventa: remates, faltas o jugadores normalizados como total de goles → sin calificar', () => {
    expect(v(leg({}, { side: 'over', line: 5.5 }, { selection: 'Más de 5.5 remates a puerta' }))).toBe('unknown');
    expect(v(leg({}, { side: 'over', line: 1.5, player: 'Lamine Yamal' }))).toBe('unknown');
  });
  it('combinadas: una perdida tumba todo; una sin calificar deja pendiente; nulas no cuentan', () => {
    expect(combine(['won', 'lost'])).toBe('lost');
    expect(combine(['won', 'unknown'])).toBe('unknown');
    expect(combine(['won', 'void'])).toBe('won');
  });
});
