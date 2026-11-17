import { describe, expect, it } from 'vitest';
import { comparisonLines, priceOf, quoteOtherBooks } from '../../src/app/compare.js';
import type { BookEngine } from '../../src/books/types.js';
import type { Bet } from '../../src/model/bet.js';
import type { BetResult } from '../../src/model/result.js';

const bet = { requestId: 'tg1-5', type: 'single', legs: [{}], stake: { amount: 100 } } as unknown as Bet;
const ready = (price: number): BetResult => ({ requestId: 'x', type: 'single', status: 'READY', legs: [{ index: 0, status: 'RESOLVED', resolved: { selection: { priceDecimal: price } } }], failedLegs: [] } as unknown as BetResult);
const notFound: BetResult = { requestId: 'x', type: 'single', status: 'UNAVAILABLE', legs: [{ index: 0, status: 'NOT_FOUND', error: { message: 'evento no encontrado' } }], failedLegs: [0] } as unknown as BetResult;

describe('odds comparison across books', () => {
  it('reads the selection price, or the combined price of a parlay', () => {
    expect(priceOf('playdoit', ready(1.83)).price).toBe(1.83);
    expect(priceOf('ivibet', { ...ready(1.5), type: 'parlay', combined: { priceDecimal: 3.2, priceAmerican: 220 } } as BetResult).price).toBe(3.2);
    expect(priceOf('ivibet', notFound)).toEqual({ book: 'ivibet', reason: 'evento no encontrado' });
  });

  it('recommends the book that pays more, with the extra payout for the stake', () => {
    const lines = comparisonLines(bet, [{ book: 'playdoit', price: 1.83 }, { book: 'ivibet', price: 1.9 }]);
    expect(lines[1]).toMatch(/^✅ Ivibet/);
    expect(lines.join('\n')).toContain('Conviene Ivibet: +3.8% sobre Playdoit · con $100.00 pagaría $7.00 más');
    expect(lines.join('\n')).not.toMatch(/tg\d|\(\w+-\d+\)/); // no request ids
  });

  it('shows what each book matched, so a wrong match is visible', () => {
    const r = { ...ready(1.66), legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { name: 'Dinamarca vs. Portugal' }, market: { name: 'Total' }, selection: { name: 'Más de 2.5', priceDecimal: 1.66 } } }] } as unknown as BetResult;
    expect(priceOf('ivibet', r)).toEqual({ book: 'ivibet', price: 1.66, label: 'Dinamarca vs. Portugal · Más de 2.5' });
    expect(comparisonLines(bet, [priceOf('ivibet', r), { book: 'playdoit', price: 1.67 }])[2]).toBe('• Ivibet: 1.66 — Dinamarca vs. Portugal · Más de 2.5');
  });

  it('says when a book does not have it, and never invents a price', () => {
    const lines = comparisonLines(bet, [{ book: 'playdoit', price: 1.83 }, { book: 'ivibet', reason: 'Brave está abierto' }]).join('\n');
    expect(lines).toContain('✗ Ivibet: Brave está abierto');
    expect(lines).toContain('Solo disponible en Playdoit.');
    expect(lines).not.toContain('Conviene');
  });

  it('explains a missing line in Spanish with the lines the book does have (2026-10-22)', () => {
    const r = { requestId: 'x', type: 'parlay', status: 'UNAVAILABLE', failedLegs: [0], warnings: [], legs: [{ index: 0, status: 'UNAVAILABLE', error: { code: 'LINE_NOT_FOUND', message: 'line 2.5 not offered for team_shots_on_target (over)' }, availability: { event: { id: 1, name: 'x' }, marketFound: null, requested: { kind: 'team_shots_on_target', period: 'full_game', side: 'over', line: 2.5, label: '' }, reason: 'LINE_NOT_OFFERED', available: [{ label: 'Más de 4.5', oddId: 2, side: 'over', line: 4.5, priceDecimal: 1.4, priceAmerican: -250, open: true }, { label: 'Más de 3.5', oddId: 1, side: 'over', line: 3.5, priceDecimal: 1.2, priceAmerican: -500, open: true }, { label: 'Menos de 5.5', oddId: 3, side: 'under', line: 5.5, priceDecimal: 1.8, priceAmerican: -125, open: true }] } }, { index: 1, status: 'RESOLVED' }] } as unknown as BetResult;
    const p = priceOf('novibet', r);
    expect(p).toMatchObject({ reason: 'leg 1: line 2.5 not offered for team_shots_on_target (over)', alts: '3.5, 4.5' });
    expect(comparisonLines(bet, [{ book: 'playdoit', price: 1.83 }, p]).join('\n')).toContain('✗ Novibet: pierna 1: no tiene la línea 2.5 en remates a puerta del equipo (sí tiene 3.5, 4.5)');
  });

  it('quotes other books in dryRun only and turns errors into reasons', async () => {
    const seen: unknown[] = [];
    const engine = { prepareBet: async (_b: unknown, o: unknown) => { seen.push(o); throw new Error('timeout'); } } as unknown as BookEngine;
    expect(await quoteOtherBooks(bet, new Map([['ivibet', engine]]))).toEqual([{ book: 'ivibet', reason: 'timeout' }]);
    expect(seen).toEqual([{ dryRun: true }]);
  });
});

describe('formato de las cuotas en los mensajes', () => {
  it('es DECIMAL por omisión (decisión del usuario: «siempre en decimal») y no confunde 1.001 con 1.00', async () => {
    const { formatOdds, formatDecimal } = await import('../../src/altenar/odds.js');
    expect(formatOdds(1.77)).toBe('1.77');
    expect(formatOdds(13.25)).toBe('13.25');
    expect(formatOdds(1.001)).toBe('1.001');
    expect(formatDecimal(501)).toBe('501.00');
    expect(formatOdds(1)).toBe('—');
    expect(formatOdds(1.77, 'american')).toBe('-129'); // Playdoit trunca hacia cero
    expect(formatOdds(2.5, 'both')).toBe('+150 (2.50)');
  });
  it('QB_ODDS_FORMAT cambia el formato (american | both | decimal)', async () => {
    const { oddsFormat } = await import('../../src/altenar/odds.js');
    expect(oddsFormat({})).toBe('decimal');
    expect(oddsFormat({ QB_ODDS_FORMAT: 'AMERICAN' })).toBe('american');
    expect(oddsFormat({ QB_ODDS_FORMAT: 'both' })).toBe('both');
    expect(oddsFormat({ QB_ODDS_FORMAT: 'raro' })).toBe('decimal');
  });
});

import { ComparisonMemo } from '../../src/app/compare.js';

describe('⚖️ sin repetir y compacto (49967/49968, auditoría 2026-11-17)', () => {
  it('ninguna casa lo tiene → dos renglones, con el porqué de cada una', () => {
    const lines = comparisonLines(bet, [{ book: 'playdoit', reason: 'no event matches A / B (soccer)' }, { book: 'novibet', reason: 'Novibet 403: /spt/feed' }]);
    expect(lines).toEqual(['⚖️ Ninguna casa lo tiene', '✗ Playdoit: no encontré el partido · ✗ Novibet: bloqueó la lectura (Cloudflare): reintenta en un rato']);
  });
  it('el mismo ⚖️ para el mismo pick no sale dos veces; si cambia, sí', () => {
    const memo = new ComparisonMemo();
    const a = comparisonLines(bet, [{ book: 'playdoit', price: 1.83 }, { book: 'novibet', price: 1.9 }]);
    expect(memo.fresh('tg1-5', a)).toBe(true);
    expect(memo.fresh('tg1-5', a)).toBe(false);
    expect(memo.fresh('tg1-6', a)).toBe(true);
    expect(memo.fresh('tg1-5', comparisonLines(bet, [{ book: 'playdoit', price: 1.8 }, { book: 'novibet', price: 1.9 }]))).toBe(true);
  });
});
