import type { ErrorCode } from '../engine/errors.js';
import type { BetType, MarketKind, Period, Side } from './market.js';

export type PrepareStatus = 'READY' | 'FAILED' | 'REJECTED';
export type BetslipMethod = 'toggle' | 'set_odd_ids' | 'ui';

export interface Warning {
  code: string;
  message: string;
  /** Leg index (0-based) for parlay warnings. */
  leg?: number;
}

export interface ResolvedEvent {
  id: number;
  name: string;
  league: string;
  category: string;
  sportId: number;
  startTime: string;
  isLive: boolean;
  home: string;
  away: string;
  confidence: number;
}

export interface ResolvedMarket {
  id: number;
  typeId: number;
  name: string;
  period: Period;
  kind?: MarketKind;
  line?: number;
}

export interface ResolvedSelection {
  oddId: number;
  name: string;
  side: Side;
  priceDecimal: number;
  priceAmerican: number;
  oddStatus: number;
  player?: string;
}

export interface ResolvedBet {
  event: ResolvedEvent;
  market: ResolvedMarket;
  selection: ResolvedSelection;
  tip?: { priceDecimal: number; deltaPct: number };
  source: { event: 'hint' | 'index' | 'search'; market: 'hint' | 'index' | 'details' };
}

export interface BetslipSelectionView {
  oddId: number;
  name: string;
  market: string;
  marketTypeId: number;
  line?: string;
  event: string;
  eventId: number;
  priceDecimal: number;
  oddStatus: number;
  status: number;
}

export interface BetslipView {
  selections: BetslipSelectionView[];
  stake?: number;
  /** 0 singles ("Derecha") · 1 parlay · 2 system. */
  betType?: number;
  /** Texts of the open panel totals (parlay: combined odds, total stake, potential win). */
  totals?: { odds?: string; stake?: string; win?: string };
  expanded?: boolean;
  loggedIn?: boolean;
  messages: string[];
  method?: BetslipMethod;
}

export interface Timings {
  totalMs: number;
  receivedToReadyMs?: number;
  stages: Record<string, number>;
  breakdown: { networkMs: number; waitMs: number; interactionMs: number; computeMs: number };
}

export interface PrepareResult {
  requestId: string;
  status: PrepareStatus;
  error?: { code: ErrorCode; message: string; stage: string; retryable: boolean; details?: unknown };
  warnings: Warning[];
  resolved?: ResolvedBet;
  betslip?: BetslipView;
  timings: Timings;
  attempts: { retries: number; fallbacks: string[] };
  finishedAt: string;
}

// ── Bet v2 results ───────────────────────────────────────────────────────────

export type BetStatus = 'READY' | 'UNAVAILABLE' | 'FAILED' | 'REJECTED';
export type LegStatus = 'RESOLVED' | 'UNAVAILABLE' | 'NOT_FOUND' | 'AMBIGUOUS' | 'SUSPENDED' | 'INCOMPATIBLE' | 'REJECTED' | 'ERROR';

export interface MarketOption {
  label: string;
  oddId: number;
  side?: Side;
  line?: number;
  player?: string;
  priceDecimal: number;
  priceAmerican: number;
  open: boolean;
}

/**
 * What the bookmaker offers when the requested selection cannot be prepared exactly.
 * Only informative: the engine NEVER substitutes the requested selection with one of these.
 */
export interface AvailabilityReport {
  event: { id: number; name: string };
  marketFound: { typeId: number; name: string } | null;
  requested: { kind: MarketKind; period: Period; side?: Side; line?: number; player?: string; value?: string; label: string };
  reason: 'MARKET_NOT_OFFERED' | 'LINE_NOT_OFFERED' | 'SELECTION_NOT_OFFERED' | 'PLAYER_NOT_FOUND' | 'SUSPENDED' | 'EVENT_CLOSED';
  available: MarketOption[];
  lastKnown?: { priceDecimal: number; open: boolean; observedAt: string; oddId: number; name?: string };
}

export interface ErrorView {
  code: ErrorCode;
  message: string;
  stage: string;
  retryable: boolean;
  details?: unknown;
  leg?: number;
}

export interface LegOutcome {
  index: number;
  status: LegStatus;
  /** Event found even when the market/selection was not (partial resolution). */
  event?: ResolvedEvent;
  resolved?: ResolvedBet;
  error?: ErrorView;
  availability?: AvailabilityReport;
}

export interface BetResult {
  requestId: string;
  type: BetType;
  status: BetStatus;
  legs: LegOutcome[];
  /** Exact indexes (0-based) of the legs that prevented the bet from being prepared. */
  failedLegs: number[];
  error?: ErrorView;
  /** Combined price (product of leg prices) vs the tip's combined price. */
  combined?: { priceDecimal: number; priceAmerican: number; tipDecimal?: number; deltaPct?: number };
  stake?: number;
  betslip?: BetslipView;
  warnings: Warning[];
  timings: Timings;
  attempts: { retries: number; fallbacks: string[] };
  finishedAt: string;
}
