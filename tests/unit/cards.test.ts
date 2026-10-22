import { describe, expect, it } from 'vitest';
import { parseAnyBet } from '../../src/model/bet.js';
import { cleanReasons, legParts, reviewCard } from '../../src/present/cards.js';

const bet = parseAnyBet({ version: 2, requestId: 'tg1-1', type: 'single', legs: [{ sport: 'basketball', league: 'EUROLIGA', event: { home: 'Bayern de Múnich', away: 'BC Dubai' }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'Bayern de Múnich' }, odds: { format: 'decimal', value: 2 } }] });

describe('reviewCard (2026-10-22)', () => {
  it('channel on top, the pick, what does not match, and the legend last', () => {
    const lines = reviewCard({ icon: '🟠', title: 'Revísala antes de apostar', subtitle: 'La segunda lectura no coincide en todo', bet, reasons: ['La captura indica 18 puntos de ventaja'], channel: 'OLIMPIA BASKET 🏀' }).split('\n');
    expect(lines[0]).toBe('📢 <b>OLIMPIA BASKET 🏀</b>');
    expect(lines.findIndex((l) => l.includes('Bayern de Múnich'))).toBeLessThan(lines.findIndex((l) => l.includes('Lo que no cuadra')));
    expect(lines.at(-2)).toBe('🟠 <b>Revísala antes de apostar</b>');
    expect(lines.at(-1)).toBe('<i>La segunda lectura no coincide en todo</i>');
  });
});

describe('cleanReasons', () => {
  it('says the normalizer notes in Spanish and drops the technical ones', () => {
    expect(cleanReasons(['pierna 2: LLM line 0.5 ≠ 0', 'legs.0.event: need home', 'pierna 1: LLM read total, rules read team_total', 'pierna 2: total read as team total of "Real Sociedad"'])).toEqual([
      'pierna 2: la IA leyó la línea 0.5 y el texto dice 0',
      'pierna 1: la IA lo leyó como total y el texto como total por equipo',
      'pierna 2: el total parece ser solo de Real Sociedad',
    ]);
  });
});

describe('legParts — team markets name the team (2026-10-22)', () => {
  it('«Estudiantes de La Plata más de 1.5 · Remates a puerta del equipo», also for goals of one team', () => {
    const p = parseAnyBet({ version: 2, requestId: 'x', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' }, market: { kind: 'team_shots_on_target', team: 'away' }, selection: { side: 'over', line: 1.5 } }] });
    expect(legParts(p.legs[0]!)).toEqual({ pick: 'Estudiantes de La Plata más de 1.5 remates a puerta', market: 'Remates a puerta del equipo' });
    const g = parseAnyBet({ version: 2, requestId: 'y', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Flamengo RJ', away: 'Estudiantes de La Plata' }, market: { kind: 'team_total', team: 'home' }, selection: { side: 'over', line: 1.5 } }] });
    expect(legParts(g.legs[0]!).pick).toBe('Flamengo RJ más de 1.5 goles');
    // the match total says goals too, even with the book's generic «Total» market name
    const t = parseAnyBet({ version: 2, requestId: 'z', type: 'single', legs: [{ sport: 'soccer', event: { home: 'A', away: 'B' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } }] });
    expect(legParts(t.legs[0]!, { selection: { name: 'Más de 2.5' }, market: { name: 'Total' } } as never)).toEqual({ pick: 'Más de 2.5 goles', market: 'Total' });
    // a match-wide market stays as it was
    expect(legParts(bet.legs[0]!).pick).toBe('Bayern de Múnich');
  });
});
