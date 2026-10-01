import { describe, expect, it } from 'vitest';
import { pickSaferLine } from '../../src/markets/safer-line.js';
import type { AvailabilityReport, MarketOption } from '../../src/model/result.js';

function opt(line: number, priceDecimal: number, side: AvailabilityReport['requested']['side'], open = true): MarketOption {
  return { label: `${side} ${line}`, oddId: Math.round(line * 10), side, line, priceDecimal, priceAmerican: 0, open };
}

function report(partial: Partial<AvailabilityReport> & { requested: AvailabilityReport['requested']; available: MarketOption[] }): AvailabilityReport {
  return {
    event: { id: 1, name: 'Test Event' },
    marketFound: { typeId: 1, name: 'test market' },
    reason: 'LINE_NOT_OFFERED',
    ...partial,
  };
}

describe('pickSaferLine', () => {
  it('handicap: favourite side picks the smaller magnitude (more margin), never the bigger one', () => {
    const av = report({
      requested: { kind: 'handicap', period: 'full_game', side: 'away', line: -5.5, label: '' },
      available: [opt(-4.5, 1.6, 'away'), opt(-6.5, 1.2, 'away')],
    });
    const r = pickSaferLine(av);
    expect(r?.option.line).toBe(-4.5);
  });

  it('handicap: underdog side picks the bigger cushion, never the smaller one', () => {
    const av = report({
      requested: { kind: 'handicap', period: 'full_game', side: 'home', line: 5.5, label: '' },
      available: [opt(4.5, 1.9, 'home'), opt(6.5, 1.45, 'home'), opt(7.5, 1.3, 'home')],
    });
    const r = pickSaferLine(av);
    expect(r?.option.line).toBe(6.5); // nearest that still gives MORE margin than 5.5, not 4.5
  });

  it('total over: prefers a lower line (easier to clear)', () => {
    const av = report({
      requested: { kind: 'total', period: 'full_game', side: 'over', line: 2.5, label: '' },
      available: [opt(2.0, 1.8, 'over'), opt(3.0, 1.3, 'over')],
    });
    expect(pickSaferLine(av)?.option.line).toBe(2.0);
  });

  it('total under: prefers a higher line (easier to stay under)', () => {
    const av = report({
      requested: { kind: 'total', period: 'full_game', side: 'under', line: 2.5, label: '' },
      available: [opt(2.0, 1.8, 'under'), opt(3.0, 1.3, 'under')],
    });
    expect(pickSaferLine(av)?.option.line).toBe(3.0);
  });

  it('returns undefined when every alternative would give LESS margin than requested', () => {
    const av = report({
      requested: { kind: 'handicap', period: 'full_game', side: 'home', line: 5.5, label: '' },
      available: [opt(4.5, 1.9, 'home'), opt(3.5, 2.1, 'home')],
    });
    expect(pickSaferLine(av)).toBeUndefined();
  });

  it('never applies when the reason is not LINE_NOT_OFFERED', () => {
    const av = report({
      reason: 'SELECTION_NOT_OFFERED',
      requested: { kind: 'total', period: 'full_game', side: 'over', line: 2.5, label: '' },
      available: [opt(2.0, 1.8, 'over')],
    });
    expect(pickSaferLine(av)).toBeUndefined();
  });

  it('ignores closed (suspended) options even if their line would be safer', () => {
    const av = report({
      requested: { kind: 'total', period: 'full_game', side: 'over', line: 2.5, label: '' },
      available: [opt(2.0, 1.8, 'over', false), opt(3.0, 1.3, 'over', true)],
    });
    expect(pickSaferLine(av)).toBeUndefined(); // only alternative in the safe direction is closed
  });

  it('undefined when requested.line is missing', () => {
    const av = report({
      requested: { kind: 'total', period: 'full_game', side: 'over', label: '' },
      available: [opt(2.0, 1.8, 'over')],
    });
    expect(pickSaferLine(av)).toBeUndefined();
  });
});
