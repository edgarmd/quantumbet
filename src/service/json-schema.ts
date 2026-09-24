import { MARKET_KINDS, PERIODS, SIDES, SPORTS } from '../model/bet.js';

/**
 * Hand-written JSON Schema mirror of BetRequestSchema (zod) for non-TypeScript clients.
 * tests/unit/bet-schema.test.ts checks both stay in sync on the enum values.
 */
export function zodToJsonSchemaLite() {
  const str = { type: 'string', minLength: 1, maxLength: 120 };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'quantumbet/playdoit/BetRequest.v1',
    title: 'BetRequest v1',
    type: 'object',
    required: ['version', 'requestId', 'sport', 'event', 'market', 'selection'],
    properties: {
      version: { const: 1 },
      requestId: { type: 'string', minLength: 1, maxLength: 128 },
      receivedAt: { type: 'string', format: 'date-time' },
      sport: { enum: [...SPORTS] },
      league: str,
      event: {
        type: 'object',
        properties: {
          home: str,
          away: str,
          participants: { type: 'array', items: str, minItems: 1, maxItems: 2 },
          startTime: { type: 'string', format: 'date-time' },
          live: { type: 'boolean' },
        },
      },
      market: {
        type: 'object',
        required: ['kind'],
        properties: { kind: { enum: [...MARKET_KINDS] }, period: { enum: [...PERIODS], default: 'full_game' }, team: { enum: ['home', 'away'] } },
      },
      selection: {
        type: 'object',
        required: ['side'],
        properties: { side: { enum: [...SIDES] }, team: str, line: { type: 'number' } },
      },
      odds: { type: 'object', required: ['format', 'value'], properties: { format: { enum: ['american', 'decimal'] }, value: { type: 'number' } } },
      pricePolicy: { type: 'object', required: ['mode'], properties: { mode: { enum: ['any', 'min_decimal', 'max_drop_pct'] }, value: { type: 'number', minimum: 0 } } },
      stake: { type: 'object', required: ['amount'], properties: { amount: { type: 'number', exclusiveMinimum: 0 }, currency: { const: 'MXN' } } },
      hints: { type: 'object', properties: { eventId: { type: 'integer' }, oddId: { type: 'integer' }, champId: { type: 'integer' } } },
      source: { type: 'object', properties: { channel: { type: 'string' }, messageId: { type: 'string' }, rawText: { type: 'string', maxLength: 4000 } } },
    },
  };
}
