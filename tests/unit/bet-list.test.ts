import { describe, expect, it } from 'vitest';
import { canStillBet, dayListCard, menuCard, rangeListCard } from '../../src/present/bet-list.js';
import type { BetListRow } from '../../src/store/bets.js';

const row = (o: Partial<BetListRow>): BetListRow => ({ id: 'x', channel: 'Canal A', title: 'Equipo A vs Equipo B — Gana A', price: 2.05, startsAt: null, status: 'READY', placedBook: null, result: null, ...o });
const NOW = Date.parse('2026-10-02T18:00:00Z');
const future = '2026-10-02T20:00:00Z';
const past = '2026-10-02T16:00:00Z';

describe('apuestas menu + listados', () => {
  it('the menu offers día / mes / historial', () => {
    expect(menuCard().buttons.flat().map((b) => b.data)).toEqual(['ab:day', 'ab:month', 'ab:all']);
  });

  it('día splits only into bettable vs not, by kickoff', () => {
    const rows = [row({ id: '1', startsAt: future }), row({ id: '2', startsAt: past }), row({ id: '3', startsAt: future, status: 'NEEDS_REVIEW' }), row({ id: '4', startsAt: null })];
    const card = dayListCard(rows, NOW);
    expect(card).toMatch(/Se pueden realizar \(2\)/);
    expect(card).toMatch(/Ya no se pueden \(2\)/);
    expect(canStillBet(row({ startsAt: future }), NOW)).toBe(true);
    expect(canStillBet(row({ startsAt: past }), NOW)).toBe(false);
    expect(canStillBet(row({ startsAt: future, status: 'PLACED' }), NOW)).toBe(false); // already placed → not "pendiente de apostar"
    expect(canStillBet(row({ startsAt: null }), NOW)).toBe(false);
  });

  it('a row shows título, cuota, resultado (only when settled) and estado; grouped by channel', () => {
    const rows = [
      row({ id: '1', channel: '🏆 MK BETS', title: 'Bélgica vs Turquía — Gana Bélgica', price: 1.54, placedBook: 'playdoit', result: 'won' }),
      row({ id: '2', channel: '🏆 MK BETS', title: 'Grecia vs P. Bajos — Gana P. Bajos', price: 2.14, result: 'lost' }),
      row({ id: '3', channel: 'SM Apuestas', title: 'Gana Madrid', price: 1.8 }),
    ];
    const card = rangeListCard('Listado del mes', rows);
    // grouped: the channel header appears once, both MK BETS lines under it
    expect(card.indexOf('🏆 MK BETS')).toBeGreaterThan(-1);
    expect(card.match(/🏆 MK BETS/g)!.length).toBe(1);
    expect(card).toMatch(/Bélgica vs Turquía — Gana Bélgica · cuota 1\.54 · ✅ · apostada por el bot \(Playdoit\)/);
    expect(card).toMatch(/Gana P\. Bajos · cuota 2\.14 · ❌ · no apostada por el bot/);
    expect(card).toMatch(/Gana Madrid · cuota 1\.80 · no apostada por el bot/); // no result mark, not settled
    expect(card).toMatch(/3 apuestas · 1 apostadas por el bot · ✅ 1 · ❌ 1/);
  });

  it('empty lists read cleanly', () => {
    expect(dayListCard([], NOW)).toMatch(/Sin apuestas hoy/);
    expect(rangeListCard('Historial completo', [])).toMatch(/Sin apuestas en este periodo/);
  });
});
