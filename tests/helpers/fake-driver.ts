import type { BetslipDriver, InPagePrepareOptions, InPagePrepareResult, PageHealth, PlaceOutcome, SlipSelection, SlipState, UiAddTarget } from '../../src/betslip/driver.js';
import type { WsdkSelection } from '../../src/betslip/selection-builder.js';

export interface FakeBehavior {
  /** Skip the usual mismatch/suspended/login validation and return this verdict straight from `place`. */
  placeOutcome?: PlaceOutcome;
  toggleFails?: boolean;
  setOddIdsFails?: boolean;
  uiFails?: boolean;
  stakeFails?: boolean;
  /** Fail the stake step only the first N times. */
  stakeFailsTimes?: number;
  /** Price the "real" betslip shows after adding (odds moved between snapshot and slip). */
  slipPrice?: number;
  slipStatus?: number;
  messages?: string[];
  loggedIn?: boolean;
  health?: Partial<PageHealth>;
  /** Make the next prepare() slow (ms), to exercise timeouts. */
  delayOnceMs?: number;
  /** In-page expand does not open the panel. */
  expandFails?: boolean;
  /** ...but the real-click fallback does. */
  expandFailsOnlyInPage?: boolean;
  /** Put a different odd in the slip than requested. */
  wrongOddId?: number;
  /** Per-odd overrides of the slip (price / oddStatus / status) — parlay leg problems. */
  perOdd?: Record<number, { price?: number; oddStatus?: number; status?: number }>;
  /** Force the betType the SDK settles on (e.g. 2 = cannot combine). */
  forceBetType?: number;
  /** Combined odds text shown by the panel (default: computed). */
  totalsOdds?: string;
}

const emptyState = (): SlipState => ({ selections: [], stakes: [], multipleStake: null, placed: 0, betType: null, expanded: false, headerText: null, messages: [], placeButtonText: null, inputValue: null, count: 0, shown: [] });

/** Simulates the Playdoit betslip (WSDK + localStorage) without a browser. */
export class FakeDriver implements BetslipDriver {
  state: SlipState = emptyState();
  calls: string[] = [];
  recovered = 0;
  resumed = 0;
  /** oddId → selection built from fixtures, used when adding by oddIds. */
  catalog = new Map<number, WsdkSelection>();

  constructor(public behavior: FakeBehavior = {}) {}

  private toSlip(sel: WsdkSelection): SlipSelection {
    const id = this.behavior.wrongOddId ?? sel.odd.id;
    const po = this.behavior.perOdd?.[sel.odd.id] ?? {};
    return {
      oddId: id,
      name: sel.odd.name,
      price: po.price ?? this.behavior.slipPrice ?? sel.odd.price,
      oddStatus: po.oddStatus ?? sel.odd.oddStatus,
      status: po.status ?? this.behavior.slipStatus ?? 0,
      isEnabled: true,
      marketId: sel.market.id,
      marketTypeId: sel.market.typeId,
      market: sel.market.name,
      sv: sel.market.sv ?? null,
      eventId: sel.event.id,
      event: sel.event.name,
    };
  }

  private finish(o: InPagePrepareOptions, steps: InPagePrepareResult['steps']): InPagePrepareResult {
    // SDK: 1 selection → singles; several → Parlay, unless two share an event (→ System, 0 bets)
    const n = this.state.selections.length;
    const events = new Set(this.state.selections.map((x) => x.eventId));
    const auto = n <= 1 ? 0 : events.size < n ? 2 : 1;
    this.state.betType = this.behavior.forceBetType ?? (o.betType === 1 && auto === 1 ? 1 : n > 1 ? auto : 0);
    if (o.betType === 1) steps.push({ name: 'betType', ms: 0.5 });
    let stakeFailed = false;
    if (typeof o.stake === 'number') {
      steps.push({ name: 'stake', ms: 1 });
      if (this.behavior.stakeFails) stakeFailed = true;
      else if (this.behavior.stakeFailsTimes && this.behavior.stakeFailsTimes > 0) {
        this.behavior.stakeFailsTimes--;
        stakeFailed = true;
      } else if (o.betType === 1) this.state.multipleStake = o.stake;
      else this.state.stakes = [o.stake];
    }
    if (this.state.betType === 1) {
      const prod = this.state.selections.reduce((a, x) => a * x.price, 1);
      const am = prod >= 2 ? Math.trunc((prod - 1) * 100) : Math.trunc(-100 / (prod - 1));
      this.state.totals = { odds: this.behavior.totalsOdds ?? (am > 0 ? `+${am}` : String(am)), stake: String(this.state.multipleStake ?? '') };
    }
    if (o.expand && !this.behavior.expandFails) {
      this.state.expanded = true;
      steps.push({ name: 'expand', ms: 2 });
    }
    this.state.messages = this.behavior.messages ?? [];
    this.state.placeButtonText = this.behavior.loggedIn ? 'Realizar apuesta' : 'Inicia sesión para realizar apuestas';
    const shownStake = this.state.betType === 1 ? this.state.multipleStake : this.state.stakes[0];
    this.state.inputValue = shownStake != null ? String(shownStake) : null;
    steps.push({ name: 'read', ms: 0.5 });
    return stakeFailed ? { ok: false, error: 'STAKE_TIMEOUT', steps, state: this.read_() } : { ok: true, steps, state: this.read_() };
  }

  /** Real-click fallback for opening the panel. */
  async expand(): Promise<SlipState> {
    this.calls.push('expand');
    if (!this.behavior.expandFails || this.behavior.expandFailsOnlyInPage) this.state.expanded = this.state.selections.length > 0;
    return this.read_();
  }

  private read_(): SlipState {
    return JSON.parse(JSON.stringify(this.state));
  }

  async prepare(o: InPagePrepareOptions): Promise<InPagePrepareResult> {
    const steps: InPagePrepareResult['steps'] = [];
    if (this.behavior.delayOnceMs) {
      const ms = this.behavior.delayOnceMs;
      this.behavior.delayOnceMs = undefined;
      await new Promise((r) => setTimeout(r, ms));
    }
    if (o.clear && this.state.selections.length) {
      this.state = emptyState();
      steps.push({ name: 'clear', ms: 1 });
    }
    if (o.skipAdd) return this.finish(o, steps);
    if (o.selections) {
      this.calls.push('toggle');
      steps.push({ name: 'add.toggle', ms: 5 });
      if (this.behavior.toggleFails) return { ok: false, error: 'ADD_TIMEOUT', steps, state: this.read_() };
      this.state.selections = (o.selections as WsdkSelection[]).map((s) => this.toSlip(s));
    } else {
      this.calls.push('setOddIds');
      steps.push({ name: 'add.setOddIds', ms: 40 });
      if (this.behavior.setOddIdsFails) return { ok: false, error: 'ADD_TIMEOUT', steps, state: this.read_() };
      this.state.selections = (o.oddIds ?? []).map((id) => {
        const sel = this.catalog.get(id);
        if (!sel) throw new Error(`fake: odd ${id} not in catalog`);
        return this.toSlip(sel);
      });
    }
    this.state.count = this.state.selections.length;
    return this.finish(o, steps);
  }

  async read(): Promise<SlipState> {
    return this.read_();
  }

  /** Simulate the human placing the bet in the browser window. */
  userPlaces(): void {
    this.state = { ...emptyState(), placed: (this.state.placed ?? 0) + 1 };
  }

  async clear(): Promise<SlipState> {
    this.state = { ...emptyState(), placed: this.state.placed ?? 0 };
    return this.read_();
  }

  async addViaUi(t: UiAddTarget): Promise<InPagePrepareResult> {
    this.calls.push('ui');
    if (this.behavior.uiFails) return { ok: false, error: 'UI_FAILED', steps: [{ name: 'ui.navigate', ms: 800 }], state: this.read_() };
    const sel = [...this.catalog.values()].find((s) => s.event.id === t.eventId && s.odd.name === t.selectionName);
    if (!sel) return { ok: false, error: 'UI_NOT_FOUND', steps: [], state: this.read_() };
    this.state.selections = [this.toSlip(sel)];
    return this.finish({ stake: t.stake, expand: true, clear: false, timeoutMs: 1000 }, [{ name: 'ui.navigate', ms: 800 }, { name: 'ui.click', ms: 120 }]);
  }

  async health(): Promise<PageHealth> {
    return { ready: true, wsdk: true, shadow: true, blocked: false, challenge: false, widgetError: false, inactive: false, modals: [], loggedIn: this.behavior.loggedIn ?? false, connectionErrors: 0, placementBlocked: 0, checkedAt: Date.now(), ...this.behavior.health };
  }

  async recover(): Promise<void> {
    this.recovered++;
    if (this.behavior.health) this.behavior.health = { ...this.behavior.health, ready: true, widgetError: false };
  }

  async resume(): Promise<void> {
    this.resumed++;
  }

  /** Mirrors the real validation in page-helper's `qb.place`: checks before the (simulated) click, never after. */
  async place(o: { oddIds: number[]; stake: number; parlay: boolean }): Promise<PlaceOutcome> {
    this.calls.push('place');
    if (this.behavior.placeOutcome) return this.behavior.placeOutcome;
    const have = this.state.selections.map((s) => s.oddId).slice().sort().join(',');
    const want = [...o.oddIds].sort().join(',');
    if (have !== want) return { outcome: 'mismatch', detail: 'cupón no coincide' };
    const stake = o.parlay ? this.state.multipleStake : this.state.stakes[0];
    if (typeof stake !== 'number' || Math.abs(stake - o.stake) > 0.001) return { outcome: 'mismatch', detail: 'monto distinto' };
    if (this.state.selections.some((x) => x.oddStatus !== 0 || x.isEnabled === false)) return { outcome: 'suspended' };
    if (!this.behavior.loggedIn) return { outcome: 'not_logged_in' };
    this.state = { ...emptyState(), placed: (this.state.placed ?? 0) + 1 };
    return { outcome: 'accepted' };
  }
}
