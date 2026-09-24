import type { ErrorCode } from '../engine/errors.js';
import type { Period, Side } from './bet.js';

export type PrepareStatus = 'READY' | 'FAILED' | 'REJECTED';
export type BetslipMethod = 'toggle' | 'set_odd_ids' | 'ui';

export interface Warning {
  code: string;
  message: string;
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
  line?: number;
}

export interface ResolvedSelection {
  oddId: number;
  name: string;
  side: Side;
  priceDecimal: number;
  priceAmerican: number;
  oddStatus: number;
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
  betType?: number;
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
