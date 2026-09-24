import { describe, expect, it } from 'vitest';
import { BetRequestSchema, MARKET_KINDS, PERIODS, SIDES, SPORTS, parseBetRequest } from '../../src/model/bet.js';
import { zodToJsonSchemaLite } from '../../src/service/json-schema.js';

const base = {
  version: 1,
  requestId: 'tg-1',
  sport: 'soccer',
  event: { home: 'Atlante', away: 'Monterrey' },
  market: { kind: 'moneyline' },
  selection: { side: 'away', team: 'Monterrey' },
};

describe('BetRequest schema', () => {
  it('accepts a minimal moneyline bet and defaults period', () => {
    const b = parseBetRequest(base);
    expect(b.market.period).toBe('full_game');
  });

  it('requires a line for totals/handicaps and over/under for totals', () => {
    expect(() => parseBetRequest({ ...base, market: { kind: 'total' }, selection: { side: 'over' } })).toThrow(/line/);
    expect(() => parseBetRequest({ ...base, market: { kind: 'total' }, selection: { side: 'home', line: 2.5 } })).toThrow(/over\/under/);
    expect(parseBetRequest({ ...base, market: { kind: 'handicap' }, selection: { side: 'home', line: -1.5 } }).selection.line).toBe(-1.5);
  });

  it('requires some way to identify the event', () => {
    expect(() => parseBetRequest({ ...base, event: {}, selection: { side: 'home' } })).toThrow(/event/);
    expect(parseBetRequest({ ...base, event: {}, selection: { side: 'home' }, hints: { oddId: 123 } }).hints?.oddId).toBe(123);
  });

  it('validates odds ranges and price policies', () => {
    expect(() => parseBetRequest({ ...base, odds: { format: 'american', value: 50 } })).toThrow();
    expect(() => parseBetRequest({ ...base, odds: { format: 'decimal', value: 0.9 } })).toThrow();
    expect(() => parseBetRequest({ ...base, pricePolicy: { mode: 'max_drop_pct' } })).toThrow();
    expect(parseBetRequest({ ...base, odds: { format: 'american', value: -110 }, pricePolicy: { mode: 'max_drop_pct', value: 3 } }).odds?.value).toBe(-110);
  });

  it('JSON Schema mirror stays in sync with zod enums', () => {
    const js = zodToJsonSchemaLite() as any;
    expect(js.properties.sport.enum).toEqual([...SPORTS]);
    expect(js.properties.market.properties.kind.enum).toEqual([...MARKET_KINDS]);
    expect(js.properties.market.properties.period.enum).toEqual([...PERIODS]);
    expect(js.properties.selection.properties.side.enum).toEqual([...SIDES]);
    expect(BetRequestSchema.safeParse(base).success).toBe(true);
  });
});
