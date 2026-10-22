/** Contract between the engine and whatever controls the Playdoit page (Playwright or a test fake). */

export interface SlipSelection {
  oddId: number;
  name: string;
  price: number;
  oddStatus: number;
  status: number;
  isEnabled: boolean;
  marketId: number;
  marketTypeId: number;
  market: string;
  sv: string | null;
  eventId: number;
  event: string;
}

export interface SlipState {
  selections: SlipSelection[];
  /** Singles stakes (betStakes.single), one per selection. */
  stakes: Array<number | null>;
  /** Parlay stake (betStakes.multiple). */
  multipleStake?: number | null;
  /** 0 singles · 1 parlay · 2 system (WSDK betSlip.betType). */
  betType: number | null;
  /** A «Crear apuesta» (Bet Builder) ticket: its price and how many legs it holds (its legs are listed in `selections`). */
  betBuilder?: { price: number; eventId: number; legs: number; isVoid: boolean } | null;
  /** Totals of the open panel: combined odds (American text), total stake, potential win. */
  totals?: { odds?: string; stake?: string; win?: string };
  /** Placement events observed from the SDK (the human placed a bet in this window). */
  placed?: number;
  expanded: boolean;
  headerText: string | null;
  messages: string[];
  placeButtonText: string | null;
  inputValue: string | null;
  count: number | null;
  shown: Array<{ name?: string; value?: string; market?: string }>;
}

export interface InPageStep {
  name: string;
  ms: number;
}

export interface InPagePrepareOptions {
  /** Full WSDK selection objects → toggleSelections (no network). */
  selections?: unknown[];
  /** Odd ids → set({ oddIds }) (one network call in page). */
  oddIds?: number[];
  stake?: number;
  /** 0 singles (default) · 1 parlay: switches the slip tab and writes the stake in the right store. */
  betType?: 0 | 1;
  expand: boolean;
  clear: boolean;
  timeoutMs: number;
  /** Skip the add step (selection added by UI click); only stake/expand/read. */
  skipAdd?: boolean;
  /** Same-event legs as ONE «Crear apuesta» ticket (toggleSelections with the SDK's `isBB` option; recon 2026-10-22). */
  betBuilder?: boolean;
}

export interface InPagePrepareResult {
  ok: boolean;
  error?: string;
  steps: InPageStep[];
  state: SlipState;
}

export interface UiAddTarget {
  eventId: number;
  sportId: number;
  isLive: boolean;
  marketName: string;
  selectionName: string;
  stake?: number;
}

export interface PageHealth {
  ready: boolean;
  wsdk: boolean;
  shadow: boolean;
  blocked: boolean;
  challenge: boolean;
  widgetError: boolean;
  inactive: boolean;
  modals: Array<{ text: string }>;
  loggedIn?: boolean;
  connectionErrors: number;
  placementBlocked: number;
  checkedAt: number;
}

export interface BetslipDriver {
  prepare(opts: InPagePrepareOptions): Promise<InPagePrepareResult>;
  read(): Promise<SlipState>;
  clear(): Promise<SlipState>;
  addViaUi(target: UiAddTarget): Promise<InPagePrepareResult>;
  health(opts?: { force?: boolean; maxAgeMs?: number }): Promise<PageHealth>;
  recover(): Promise<void>;
  /** Open the betslip panel through a real click (fallback when the in-page expand did not work). */
  expand?(): Promise<SlipState>;
  /** Resume the SDK after its inactivity timer paused polling. */
  resume?(): Promise<void>;
  screenshot?(name: string): Promise<string | undefined>;
}
