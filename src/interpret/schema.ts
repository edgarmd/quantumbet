/**
 * What the interpreter asks the model to return. Kept close to the raw tip: the model transcribes and
 * structures; the deterministic normalizer (src/markets) decides the canonical market. Every field is
 * required-but-nullable so the JSON schema works with strict structured outputs.
 */
import { z } from 'zod';
import { MARKET_KINDS, PERIODS, SIDES, SPORTS } from '../model/market.js';

const n = <T extends z.ZodTypeAny>(t: T) => t.nullable();

export const ExtractedLegSchema = z.object({
  sport: n(z.enum(SPORTS)),
  league: n(z.string()),
  home: n(z.string()),
  away: n(z.string()),
  participants: z.array(z.string()),
  event_text: n(z.string()),
  event_time_raw: n(z.string()),
  market_text: n(z.string()),
  selection_text: n(z.string()),
  line: n(z.number()),
  odds_raw: n(z.string()),
  team: n(z.string()),
  player: n(z.string()),
  suggested_kind: n(z.enum(MARKET_KINDS)),
  suggested_period: n(z.enum(PERIODS)),
  suggested_side: n(z.enum(SIDES)),
  suggested_value: n(z.string()),
  confidence: z.number(),
  ambiguity_reasons: z.array(z.string()),
});

export const ExtractionSchema = z.object({
  is_bet: z.boolean(),
  bet_type: z.enum(['single', 'parlay', 'unknown']),
  legs: z.array(ExtractedLegSchema),
  combined_odds_raw: n(z.string()),
  stake_raw: n(z.string()),
  units: n(z.number()),
  separate_singles: z.boolean().default(false),
  overall_confidence: z.number(),
  ambiguity_reasons: z.array(z.string()),
});

export const VerificationSchema = z.object({
  matches: z.boolean(),
  confidence: z.number(),
  discrepancies: z.array(z.string()),
});

export type ExtractedLeg = z.infer<typeof ExtractedLegSchema>;
export type Extraction = z.infer<typeof ExtractionSchema>;
export type Verification = z.infer<typeof VerificationSchema>;

const str = { type: 'string' } as const;
const nstr = { type: ['string', 'null'] } as const;
const nnum = { type: ['number', 'null'] } as const;
const nenum = (values: readonly string[]) => ({ type: ['string', 'null'], enum: [...values, null] });

/** JSON Schema for output_config.format (structured outputs). */
export const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_bet', 'bet_type', 'legs', 'combined_odds_raw', 'stake_raw', 'units', 'separate_singles', 'overall_confidence', 'ambiguity_reasons'],
  properties: {
    is_bet: { type: 'boolean', description: 'false when the message is not a bet (greeting, result, promo)' },
    bet_type: { type: 'string', enum: ['single', 'parlay', 'unknown'] },
    legs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sport', 'league', 'home', 'away', 'participants', 'event_text', 'event_time_raw', 'market_text', 'selection_text', 'line', 'odds_raw', 'team', 'player', 'suggested_kind', 'suggested_period', 'suggested_side', 'suggested_value', 'confidence', 'ambiguity_reasons'],
        properties: {
          sport: nenum(SPORTS),
          league: nstr,
          home: { ...nstr, description: 'home team/player exactly as written (first in "A vs B")' },
          away: nstr,
          participants: { type: 'array', items: str, description: 'teams/players named when home/away order is unknown' },
          event_text: { ...nstr, description: 'event as written' },
          event_time_raw: nstr,
          market_text: { ...nstr, description: 'market wording EXACTLY as written ("Total de goles", "ML", "Hándicap asiático")' },
          selection_text: { ...nstr, description: 'selection wording EXACTLY as written ("Más de 2.5", "Monterrey", "Sí")' },
          line: { ...nnum, description: 'line/handicap as a signed number from the selection point of view' },
          odds_raw: { ...nstr, description: 'odds EXACTLY as written ("-120", "1.83", "5/6")' },
          team: { ...nstr, description: 'team the selection is on, when a team is named' },
          player: { ...nstr, description: 'player for player markets' },
          suggested_kind: nenum(MARKET_KINDS),
          suggested_period: nenum(PERIODS),
          suggested_side: nenum(SIDES),
          suggested_value: { ...nstr, description: 'for value markets: "2:1", "home/draw", "home&yes", "over&yes", "20+"' },
          confidence: { type: 'number' },
          ambiguity_reasons: { type: 'array', items: str },
        },
      },
    },
    combined_odds_raw: { ...nstr, description: 'total parlay odds exactly as written, if shown' },
    stake_raw: { ...nstr, description: 'stake/units exactly as written ("2u", "$200", "stake 3")' },
    units: nnum,
    separate_singles: { type: 'boolean', description: 'true when the message lists several INDEPENDENT singles (not a parlay)' },
    overall_confidence: { type: 'number' },
    ambiguity_reasons: { type: 'array', items: str },
  },
} as const;

export const VERIFICATION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['matches', 'confidence', 'discrepancies'],
  properties: {
    matches: { type: 'boolean', description: 'true only if the JSON faithfully represents EVERYTHING in the original' },
    confidence: { type: 'number' },
    discrepancies: { type: 'array', items: str },
  },
} as const;
