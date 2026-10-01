import { describe, expect, it } from 'vitest';
import { findMapping, IVIBET_TENNIS_MARKETS, mappingByIvibetName } from '../../src/books/ivibet/catalog.js';

describe('ivibet catalog', () => {
  it('maps the P0 tennis markets confirmed live 2026-10-01', () => {
    expect(findMapping('tennis', 'moneyline')).toMatchObject({ ivibetName: 'Ganador', marketId: 910, vendorMarketId: '186', confirmed: true });
    expect(findMapping('tennis', 'total')).toMatchObject({ ivibetName: 'Partidos totales', marketId: 711, vendorMarketId: '189', confirmed: true });
  });

  it('flags the handicap mapping as unconfirmed', () => {
    const h = findMapping('tennis', 'handicap');
    expect(h?.confirmed).toBe(false);
  });

  it('has no duplicate marketId', () => {
    const ids = IVIBET_TENNIS_MARKETS.map((m) => m.marketId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('returns undefined for an unsupported sport', () => {
    expect(findMapping('tennis' as never, 'moneyline')).toBeDefined();
    expect(mappingByIvibetName('tennis', 'Ganador')).toBeDefined();
    expect(mappingByIvibetName('tennis', 'nope not a market')).toBeUndefined();
  });

  it('mappingByIvibetName is case-insensitive', () => {
    expect(mappingByIvibetName('tennis', 'ganador')?.marketId).toBe(910);
  });
});
