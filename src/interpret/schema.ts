/**
 * What the interpreter asks the model to return. Kept close to the raw tip: the model transcribes and
 * structures; the deterministic normalizer (src/markets) decides the canonical market. Every field is
 * required (nullable, or "" for optional free text) so the JSON schema works with strict structured
 * outputs, which also caps union-typed parameters at 16 per schema (tests/unit/interpreter.test.ts).
 */
import { z } from 'zod';
import { MARKET_KINDS, PERIODS, SIDES, SPORTS } from '../model/market.js';

const n = <T extends z.ZodTypeAny>(t: T) => t.nullable();
/** Optional free text sent as a plain string ("" when absent) to stay under the API's limit of 16
 *  union-typed parameters per schema; "" is read back as null, so callers see the same type. */
const blank = () => z.preprocess((v) => (v === '' ? null : v), z.string().nullable());

export const ExtractedLegSchema = z.object({
  sport: n(z.enum(SPORTS)),
  league: blank(),
  home: n(z.string()),
  away: n(z.string()),
  participants: z.array(z.string()),
  event_text: blank(),
  event_time_raw: blank(),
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
  /** Which bet of the message this leg belongs to when ONE message carries several different bets (a single + a «Crear
   *  apuesta», two separate slips): legs of the same slip share the number. 0 = the message is one bet (the usual). */
  bet_group: z.number().int().optional(),
});

export const ExtractionSchema = z.object({
  is_bet: z.boolean(),
  bet_type: z.enum(['single', 'parlay', 'unknown']),
  legs: z.array(ExtractedLegSchema),
  combined_odds_raw: blank(),
  stake_raw: blank(),
  units: n(z.number()),
  separate_singles: z.boolean().default(false),
  /** Gancho de un pick de PAGO: lo anuncia o lo vende pero no lo revela (grupo VIP, plazas, trato, amaño, enlace de cobro). */
  is_paid_teaser: z.boolean().optional(),
  /** «Modo trato»: el pick se da GRATIS a la vista y, si gana, el tipster pide pagar el siguiente. Es apostable (no es teaser). */
  is_trato: z.boolean().optional(),
  /** Lo que el pick NO dice ni se deduce del mensaje/imagen. Sin event o selection no se puede apostar. */
  missing: z.array(z.enum(['event', 'market', 'selection', 'odds'])).optional(),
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
// nullable enum as anyOf: the API rejects `type: ['string','null']` together with `enum` (400 "Enum value … does not match declared type")
/** Plain string, "" when absent (see `blank`). */
const ostr = (description?: string) => ({ type: 'string', description: `${description ? `${description}; ` : ''}"" if absent` });
const nenum = (values: readonly string[]) => ({ anyOf: [{ type: 'string', enum: [...values] }, { type: 'null' }] });

/** JSON Schema for output_config.format (structured outputs). */
export const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_bet', 'bet_type', 'legs', 'combined_odds_raw', 'stake_raw', 'units', 'separate_singles', 'is_paid_teaser', 'is_trato', 'missing', 'overall_confidence', 'ambiguity_reasons'],
  properties: {
    is_bet: { type: 'boolean', description: 'false when the message is not a bet (greeting, result, promo)' },
    bet_type: { type: 'string', enum: ['single', 'parlay', 'unknown'] },
    legs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sport', 'league', 'home', 'away', 'participants', 'event_text', 'event_time_raw', 'market_text', 'selection_text', 'line', 'odds_raw', 'team', 'player', 'suggested_kind', 'suggested_period', 'suggested_side', 'suggested_value', 'confidence', 'ambiguity_reasons', 'bet_group'],
        properties: {
          sport: nenum(SPORTS),
          league: ostr(),
          home: { ...nstr, description: 'home team/player exactly as written (first in "A vs B")' },
          away: nstr,
          participants: { type: 'array', items: str, description: 'teams/players named when home/away order is unknown' },
          event_text: ostr('event as written'),
          event_time_raw: ostr(),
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
          bet_group: { type: 'integer', description: '0 when the message is ONE bet. When it carries several DIFFERENT bets (e.g. a single and a separate «Crear apuesta», each with its own odds), 1, 2, … — legs of the same slip share the number' },
        },
      },
    },
    combined_odds_raw: ostr('total parlay odds exactly as written, if shown'),
    stake_raw: ostr('stake/units exactly as written ("2u", "$200", "stake 3")'),
    units: nnum,
    separate_singles: { type: 'boolean', description: 'true when the message lists several INDEPENDENT singles (not a parlay)' },
    is_paid_teaser: { type: 'boolean', description: 'true when the message announces/sells a pick WITHOUT revealing it (pay, VIP/premium group, plazas, trato, amaño, payment link)' },
    is_trato: { type: 'boolean', description: 'true for a «modo trato» pick shown FREE in the message (pay only the next one if it wins)' },
    missing: { type: 'array', items: { type: 'string', enum: ['event', 'market', 'selection', 'odds'] }, description: 'what the pick does NOT say and cannot be inferred from message or image' },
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
