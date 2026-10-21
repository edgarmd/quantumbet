/**
 * Bet v2 — the normalized bet: ONE OR MORE selections ("legs").
 *
 *   Bet { type: 'single', legs: [leg] }        Bet { type: 'parlay', legs: [leg, leg, …] }
 *
 * A single is resolved exactly like a one-leg parlay; what differs is how the betslip is built
 * (betType 0 vs 1) and where the stake lives. New bet types (system, bet builder) only add a
 * value to BET_TYPES and a betslip strategy — resolution does not change. See docs/parlays.md.
 */
import { z } from 'zod';
import { BetRequestSchema, type BetRequest } from './bet-v1.js';
import {
  BET_TYPES, LINE_KINDS, MARKET_KINDS, OU_KINDS, PERIODS, PLAYER_KINDS, SIDES, SPORTS, VALUE_KINDS,
  normalizePeriod, type BetType, type MarketKind, type Period, type Side, type SportKey,
} from './market.js';

export * from './bet-v1.js';
export { BET_TYPES, type BetType } from './market.js';

export const MAX_PARLAY_LEGS = 30;

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO-8601 date');
const name = z.string().trim().min(1).max(120);
const oddsSchema = z
  .object({ format: z.enum(['american', 'decimal']), value: z.number().finite() })
  .refine((o) => (o.format === 'decimal' ? o.value > 1 : Math.abs(o.value) >= 100), 'odds out of range');

/** How a leg's market was understood: oddId hint · structured input · deterministic rules · validated alias · LLM only · fuzzy. */
export const NORMALIZATION_SOURCES = ['hint', 'structured', 'rule', 'alias', 'llm', 'fuzzy'] as const;
export type NormalizationSource = (typeof NORMALIZATION_SOURCES)[number];

export const LegSchema = z.object({
  sport: z.enum(SPORTS),
  league: name.optional(),
  event: z.object({
    home: name.optional(),
    away: name.optional(),
    participants: z.array(name).min(1).max(2).optional(),
    startTime: isoDate.optional(),
    live: z.boolean().optional(),
  }),
  market: z.object({
    kind: z.enum(MARKET_KINDS),
    period: z.enum(PERIODS).default('full_game').transform(normalizePeriod),
    team: z.enum(['home', 'away']).optional(),
    player: name.optional(),
  }),
  selection: z.object({
    side: z.enum(SIDES).optional(),
    team: name.optional(),
    line: z.number().finite().optional(),
    player: name.optional(),
    value: z.string().trim().min(1).max(60).optional(),
  }),
  odds: oddsSchema.optional(),
  raw: z.object({ event: z.string().max(300).optional(), market: z.string().max(300).optional(), selection: z.string().max(300).optional(), odds: z.string().max(40).optional() }).optional(),
  hints: z.object({ eventId: z.number().int().positive().optional(), oddId: z.number().int().positive().optional(), champId: z.number().int().positive().optional() }).optional(),
  normalization: z
    .object({ source: z.enum(NORMALIZATION_SOURCES), confidence: z.number().min(0).max(1), aliasIds: z.array(z.number().int()).optional(), notes: z.array(z.string()).optional() })
    .optional(),
});

export type Leg = z.infer<typeof LegSchema>;
export type LegInput = z.input<typeof LegSchema>;

/** Per-leg rules (shared by v1 and v2). Returns issues as [path, message]. */
export function legIssues(l: Leg): Array<[Array<string | number>, string]> {
  const out: Array<[Array<string | number>, string]> = [];
  const hasTeams = !!(l.event.home || l.event.away || l.event.participants?.length || l.selection.team);
  if (!hasTeams && !l.hints?.eventId && !l.hints?.oddId) out.push([['event'], 'need event.home/away, event.participants, selection.team or hints']);
  const k = l.market.kind;
  const pair = k === 'euro_handicap' && !!l.selection.value && /^\d+:\d+$/.test(l.selection.value);
  if (LINE_KINDS.has(k) && l.selection.line === undefined && !pair && !l.hints?.oddId) out.push([['selection', 'line'], `line is required for ${k}`]);
  if (PLAYER_KINDS.has(k) && k !== 'goalscorer' && l.selection.line === undefined && !l.selection.value && !l.hints?.oddId) out.push([['selection', 'line'], `${k} needs a line (or a "N+" value)`]);
  if (OU_KINDS.has(k) && !l.selection.value && l.selection.side !== 'over' && l.selection.side !== 'under') out.push([['selection', 'side'], `${k} needs side over/under`]);
  if (PLAYER_KINDS.has(k) && !(l.selection.player || l.market.player) && !l.hints?.oddId) out.push([['selection', 'player'], `${k} needs a player`]);
  if (VALUE_KINDS.has(k) && !l.selection.value && !l.hints?.oddId) out.push([['selection', 'value'], `${k} needs selection.value`]);
  if (!VALUE_KINDS.has(k) && !l.selection.side && !(k.startsWith('player_') && l.selection.value) && !l.hints?.oddId) out.push([['selection', 'side'], `${k} needs selection.side`]);
  return out;
}

export const BetSchema = z
  .object({
    version: z.literal(2),
    requestId: z.string().trim().min(1).max(128),
    receivedAt: isoDate.optional(),
    type: z.enum(BET_TYPES),
    legs: z.array(LegSchema).min(1).max(MAX_PARLAY_LEGS),
    odds: oddsSchema.optional(),
    stake: z.object({ amount: z.number().positive().finite(), currency: z.literal('MXN').optional() }).optional(),
    pricePolicy: z
      .object({ mode: z.enum(['any', 'min_decimal', 'max_drop_pct']), value: z.number().finite().nonnegative().optional() })
      .refine((p) => p.mode === 'any' || p.value !== undefined, 'value required for this mode')
      .optional(),
    source: z.object({ channel: z.string().optional(), messageIds: z.array(z.string()).optional(), rawText: z.string().max(8000).optional(), imagePaths: z.array(z.string()).optional() }).optional(),
    meta: z.object({ confidence: z.number().min(0).max(1).optional(), ambiguities: z.array(z.string()).optional(), /** «trato»: gratis; si gana, el tipster pide pagar el siguiente */ deal: z.enum(['trato']).optional(), /** por qué ese monto: «stakazo · mala racha ↓» */ stakeWhy: z.string().optional() }).optional(),
  })
  .superRefine((b, ctx) => {
    if (b.type === 'single' && b.legs.length !== 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['legs'], message: 'a single has exactly one leg' });
    if (b.type === 'parlay' && b.legs.length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['legs'], message: 'a parlay needs at least two legs' });
    b.legs.forEach((l, i) => {
      for (const [p, message] of legIssues(l)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['legs', i, ...p], message });
    });
    const oddIds = b.legs.map((l) => l.hints?.oddId).filter((x): x is number => !!x);
    if (new Set(oddIds).size !== oddIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['legs'], message: 'the same oddId appears twice' });
  });

export type Bet = z.infer<typeof BetSchema>;
export type BetInput = z.input<typeof BetSchema>;

export function parseBet(input: unknown): Bet {
  return BetSchema.parse(input);
}

/** BetRequest v1 → Bet v2 (single). */
export function fromV1(req: BetRequest): Bet {
  const leg: Leg = {
    sport: req.sport,
    league: req.league,
    event: req.event,
    market: { kind: req.market.kind, period: normalizePeriod(req.market.period), team: req.market.team },
    selection: { side: req.selection.side, team: req.selection.team, line: req.selection.line },
    odds: req.odds,
    hints: req.hints,
  };
  return {
    version: 2,
    requestId: req.requestId,
    receivedAt: req.receivedAt,
    type: 'single',
    legs: [leg],
    odds: req.odds,
    stake: req.stake,
    pricePolicy: req.pricePolicy,
    source: req.source ? { channel: req.source.channel, messageIds: req.source.messageId ? [req.source.messageId] : undefined, rawText: req.source.rawText } : undefined,
  };
}

/** Accepts v1 or v2 input and returns a validated Bet v2. */
export function parseAnyBet(input: unknown): Bet {
  const v = (input as { version?: unknown } | null)?.version;
  if (v === 1) return fromV1(BetRequestSchema.parse(input));
  return parseBet(input);
}

/** Team names mentioned in a leg, most specific first, de-duplicated. */
export function legTeams(l: Pick<Leg, 'event' | 'selection'>): string[] {
  const out = [l.event.home, l.event.away, ...(l.event.participants ?? []), l.selection.team].filter((x): x is string => !!x);
  return [...new Set(out)];
}

/** Human one-liner of an event as the tip gave it. */
export function legEventText(l: Pick<Leg, 'event' | 'selection' | 'raw'>): string {
  if (l.event.home && l.event.away) return `${l.event.home} vs ${l.event.away}`;
  const ps = l.event.participants ?? [];
  if (ps.length === 2) return `${ps[0]} vs ${ps[1]}`;
  return l.raw?.event ?? ps[0] ?? l.event.home ?? l.event.away ?? l.selection.team ?? '?';
}

export type { MarketKind, Period, Side, SportKey };
