import { z } from 'zod';

export const SPORTS = ['soccer', 'basketball', 'american_football', 'baseball', 'ice_hockey', 'tennis'] as const;
export const MARKET_KINDS = ['moneyline', 'match_result', 'double_chance', 'draw_no_bet', 'total', 'handicap', 'btts', 'team_total'] as const;
export const PERIODS = ['full_game', 'regulation', 'first_half', 'second_half', 'q1', 'q2', 'q3', 'q4', 'first_period', 'first_set'] as const;
export const SIDES = ['home', 'away', 'draw', 'over', 'under', 'yes', 'no', 'home_or_draw', 'home_or_away', 'draw_or_away'] as const;

export type SportKey = (typeof SPORTS)[number];
export type MarketKind = (typeof MARKET_KINDS)[number];
export type Period = (typeof PERIODS)[number];
export type Side = (typeof SIDES)[number];

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO-8601 date');
const name = z.string().trim().min(1).max(120);

export const BetRequestSchema = z
  .object({
    version: z.literal(1),
    requestId: z.string().trim().min(1).max(128),
    receivedAt: isoDate.optional(),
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
      period: z.enum(PERIODS).default('full_game'),
      team: z.enum(['home', 'away']).optional(),
    }),
    selection: z.object({
      side: z.enum(SIDES),
      team: name.optional(),
      line: z.number().finite().optional(),
    }),
    odds: z
      .object({ format: z.enum(['american', 'decimal']), value: z.number().finite() })
      .refine((o) => (o.format === 'decimal' ? o.value > 1 : Math.abs(o.value) >= 100), 'odds out of range')
      .optional(),
    pricePolicy: z
      .object({ mode: z.enum(['any', 'min_decimal', 'max_drop_pct']), value: z.number().finite().nonnegative().optional() })
      .refine((p) => p.mode === 'any' || p.value !== undefined, 'value required for this mode')
      .optional(),
    stake: z.object({ amount: z.number().positive().finite(), currency: z.literal('MXN').optional() }).optional(),
    hints: z
      .object({ eventId: z.number().int().positive().optional(), oddId: z.number().int().positive().optional(), champId: z.number().int().positive().optional() })
      .optional(),
    source: z.object({ channel: z.string().optional(), messageId: z.string().optional(), rawText: z.string().max(4000).optional() }).optional(),
  })
  .superRefine((b, ctx) => {
    const hasTeams = !!(b.event.home || b.event.away || b.event.participants?.length || b.selection.team);
    if (!hasTeams && !b.hints?.eventId && !b.hints?.oddId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['event'], message: 'need event.home/away, event.participants, selection.team or hints' });
    }
    const needsLine = b.market.kind === 'total' || b.market.kind === 'handicap' || b.market.kind === 'team_total';
    if (needsLine && b.selection.line === undefined && !b.hints?.oddId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['selection', 'line'], message: `line is required for ${b.market.kind}` });
    }
    const ou = b.selection.side === 'over' || b.selection.side === 'under';
    if ((b.market.kind === 'total' || b.market.kind === 'team_total') && !ou) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['selection', 'side'], message: 'total markets need side over/under' });
    }
  });

export type BetRequest = z.infer<typeof BetRequestSchema>;
export type BetRequestInput = z.input<typeof BetRequestSchema>;

export function parseBetRequest(input: unknown): BetRequest {
  return BetRequestSchema.parse(input);
}

/** Team names mentioned in the request, most specific first, de-duplicated. */
export function mentionedTeams(bet: BetRequest): string[] {
  const out = [bet.event.home, bet.event.away, ...(bet.event.participants ?? []), bet.selection.team].filter((x): x is string => !!x);
  return [...new Set(out)];
}
