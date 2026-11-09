import { describe, expect, it } from 'vitest';
import { priceFarFromTip } from '../../src/engine/price-sanity.js';
import type { BetResult } from '../../src/model/result.js';

const res = (price: number, tip: number, status: BetResult['status'] = 'READY') => ({
  status, legs: [{ index: 0, status: 'RESOLVED', resolved: { selection: { priceDecimal: price }, tip: { priceDecimal: tip, deltaPct: +(((price - tip) / tip) * 100).toFixed(2) } } }],
}) as unknown as BetResult;

describe('priceFarFromTip (auditoría 2026-11-09)', () => {
  it('3.10 contra 1.90 de la captura → a revisión', () => {
    expect(priceFarFromTip(res(3.1, 1.9))[0]).toMatch(/muy lejos/);
    expect(priceFarFromTip(res(3.14, 1.5))).toHaveLength(1);
  });
  it('una variación normal de cuota no molesta', () => {
    expect(priceFarFromTip(res(1.8, 1.9))).toEqual([]);
    expect(priceFarFromTip(res(1.4348, 1.5))).toEqual([]);
    expect(priceFarFromTip(res(3.1, 1.9, 'FAILED'))).toEqual([]);
  });
});
