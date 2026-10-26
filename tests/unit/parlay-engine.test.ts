import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { loadConfig, type EngineConfig } from '../../src/config/config.js';
import { PlaydoitEngine, type SlipEvent } from '../../src/engine/engine.js';
import { combinedPrice, parlayConflicts, americanTextToDecimal } from '../../src/engine/parlay.js';
import { parseBet, type BetInput, type LegInput } from '../../src/model/bet.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';
import { FakeDriver, type FakeBehavior } from '../helpers/fake-driver.js';
import { FixtureClient, buildIndex, now } from '../helpers/fixtures.js';

function makeEngine(behavior: FakeBehavior = {}, cfg: Partial<EngineConfig> = {}) {
  const client = new FixtureClient();
  const index = buildIndex();
  const driver = new FakeDriver(behavior);
  const orig = client.eventsByOdds.bind(client);
  client.eventsByOdds = async (ids: number[]) => {
    const p = await orig(ids);
    for (const id of ids) {
      try { driver.catalog.set(id, buildSnapshot(p, id).selection); } catch { /* missing odd */ }
    }
    return p;
  };
  const refresher = { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async (id: number) => index.ingest(await client.eventsByChamp(id)) };
  const engine = new PlaydoitEngine(loadConfig({}, { prepareTimeoutMs: 5000, optimisticAdd: false, slipPollMs: 10, ...cfg }), {
    client: client.asClient(), index, refresher, driver, logger: silentLogger, metrics: new MetricsSink(null), now,
  });
  return { engine, client, driver };
}

const monterrey: LegInput = { sport: 'soccer', league: 'Liga MX', event: { home: 'Atlante', away: 'Monterrey' }, market: { kind: 'moneyline' }, selection: { side: 'away', team: 'Monterrey' } };
const xolosOver: LegInput = { sport: 'soccer', event: { home: 'Xolos', away: 'Atlas' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } };
const packers: LegInput = { sport: 'american_football', league: 'NFL', event: { participants: ['Packers'] }, market: { kind: 'moneyline' }, selection: { side: 'home', team: 'Packers' } };
const parlay = (legs: LegInput[], extra: Partial<BetInput> = {}): BetInput => ({ version: 2, requestId: `p-${Math.random().toString(36).slice(2, 8)}`, type: 'parlay', legs, stake: { amount: 50 }, ...extra });

describe('Bet v2 model', () => {
  it('a bet is one OR MORE selections; type must agree with the number of legs', () => {
    expect(parseBet(parlay([monterrey, xolosOver])).legs).toHaveLength(2);
    expect(() => parseBet({ version: 2, requestId: 'x', type: 'parlay', legs: [monterrey] })).toThrow(/at least two legs/);
    expect(() => parseBet({ version: 2, requestId: 'x', type: 'single', legs: [monterrey, xolosOver] })).toThrow(/exactly one leg/);
  });

  it('validates each leg independently (line, over/under, player, value)', () => {
    const bad = parlay([monterrey, { ...xolosOver, selection: { side: 'over' } }]);
    expect(() => parseBet(bad)).toThrow(/legs.*1.*line is required/s);
    expect(() => parseBet(parlay([monterrey, { sport: 'basketball', event: { participants: ['Celtics'] }, market: { kind: 'player_points' }, selection: { side: 'over', line: 25.5 } }]))).toThrow(/needs a player/);
    expect(() => parseBet(parlay([monterrey, { sport: 'soccer', event: { participants: ['Atlas'] }, market: { kind: 'correct_score' }, selection: {} }]))).toThrow(/needs selection.value/);
  });

  it('maps v1 first_set to set_1', () => {
    const b = parseBet({ version: 2, requestId: 'x', type: 'single', legs: [{ sport: 'tennis', event: { participants: ['Selekhmeteva'] }, market: { kind: 'moneyline', period: 'first_set' }, selection: { side: 'away' } }] });
    expect(b.legs[0]!.market.period).toBe('set_1');
  });
});

describe('parlay rules (pure)', () => {
  it('flags every leg of a same-event pair and repeated selections', () => {
    const errs = parlayConflicts([{ index: 0, eventId: 1, eventName: 'A vs B', oddId: 10 }, { index: 1, eventId: 2, eventName: 'C vs D', oddId: 20 }, { index: 2, eventId: 1, eventName: 'A vs B', oddId: 11 }]);
    expect(errs.map((e) => e.leg)).toEqual([0, 2]);
    expect(errs[0]!.code).toBe('PARLAY_INCOMPATIBLE');
  });

  it('combined price is the product of decimal prices; parses the American total shown by the slip', () => {
    expect(combinedPrice([2.3637, 8, 1.0715])).toBeCloseTo(20.26, 2);
    expect(americanTextToDecimal('+1925')).toBeCloseTo(20.25, 2);
    expect(americanTextToDecimal('-150')).toBeCloseTo(1.6667, 3);
  });
});

describe('PlaydoitEngine — parlays', () => {
  it('prepares a 3-leg parlay in one step: one snapshot, one add, parlay mode, stake in the multiple store', async () => {
    const { engine, client, driver } = makeEngine();
    const r = await engine.prepareBet(parlay([monterrey, xolosOver, packers]));
    expect(r.status).toBe('READY');
    expect(r.type).toBe('parlay');
    expect(r.failedLegs).toEqual([]);
    expect(r.legs.map((l) => l.status)).toEqual(['RESOLVED', 'RESOLVED', 'RESOLVED']);
    expect(r.legs[0]!.resolved!.selection.name).toBe('Monterrey');
    expect(r.legs[1]!.resolved!.selection.name).toBe('Más de 2.5');
    expect(r.legs[2]!.resolved!.selection.name.trim()).toBe('GB Packers');
    expect(client.calls.eventsByOdds).toBe(1);
    expect(driver.calls).toEqual(['toggle']);
    expect(r.betslip).toMatchObject({ betType: 1, stake: 50, method: 'toggle' });
    expect(r.betslip!.selections).toHaveLength(3);
    const prices = r.legs.map((l) => l.resolved!.selection.priceDecimal);
    expect(r.combined!.priceDecimal).toBeCloseTo(prices.reduce((a, p) => a * p, 1), 3);
    expect(Object.keys(r.timings.stages)).toEqual(expect.arrayContaining(['resolveEvent#1', 'resolveMarket#3', 'parlay.check', 'snapshot', 'priceCheck', 'betslip.betType', 'betslip.validate']));
  });

  it('optimistic mode adds all legs from the index while the snapshot is in flight', async () => {
    const { engine, client, driver } = makeEngine({}, { optimisticAdd: true });
    const r = await engine.prepareBet(parlay([monterrey, xolosOver, packers]));
    expect(r.status).toBe('READY');
    expect(driver.calls).toEqual(['toggle']);
    expect(client.calls).toEqual({ eventsByOdds: 1 });
  });

  it('identifies exactly which leg failed (event not found) and never touches the slip', async () => {
    const { engine, driver } = makeEngine();
    const r = await engine.prepareBet(parlay([monterrey, { ...xolosOver, event: { home: 'Real Madrid', away: 'Barcelona' } }, packers]));
    expect(r.status).toBe('FAILED');
    expect(r.failedLegs).toEqual([1]);
    expect(r.legs[1]).toMatchObject({ status: 'NOT_FOUND', error: { code: 'EVENT_NOT_FOUND', stage: 'resolveEvent#2', leg: 1 } });
    expect(r.legs[0]!.status).toBe('RESOLVED'); // identified (price seen while resolving), bet stopped by leg 2
    expect(r.legs[0]!.event?.name).toBe('Atlante FC vs. Monterrey');
    expect(r.error).toMatchObject({ code: 'EVENT_NOT_FOUND', leg: 1 });
    expect(driver.calls).toEqual([]);
  });

  it('a missing line is UNAVAILABLE with the options offered — never substituted', async () => {
    const { engine, driver } = makeEngine();
    const r = await engine.prepareBet(parlay([monterrey, { ...xolosOver, selection: { side: 'over', line: 9.5 } }]));
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.failedLegs).toEqual([1]);
    const av = r.legs[1]!.availability!;
    expect(av.reason).toBe('LINE_NOT_OFFERED');
    expect(av.requested.label).toBe('Over 9.5');
    expect(av.marketFound?.typeId).toBe(18);
    expect(av.available.length).toBeGreaterThan(3);
    expect(av.available.some((o) => o.label === 'Más de 2.5' && o.priceDecimal > 1)).toBe(true);
    expect(av.available.some((o) => o.line === 9.5)).toBe(false);
    expect(driver.calls).toEqual([]);
  });

  it('two legs of the same event are INCOMPATIBLE before touching the slip', async () => {
    const { engine, driver } = makeEngine();
    const r = await engine.prepareBet(parlay([monterrey, { ...monterrey, market: { kind: 'btts' }, selection: { side: 'yes' } }, packers]));
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.failedLegs).toEqual([0, 1]);
    expect(r.legs.map((l) => l.status)).toEqual(['INCOMPATIBLE', 'INCOMPATIBLE', 'RESOLVED']);
    expect(r.error?.code).toBe('PARLAY_INCOMPATIBLE');
    expect(driver.calls).toEqual([]);
  });

  it('detects the SDK refusing to combine (slip stays in System mode) and clears the slip', async () => {
    const { engine, driver } = makeEngine({ forceBetType: 2 });
    const r = await engine.prepareBet(parlay([monterrey, xolosOver]));
    expect(r.error).toMatchObject({ code: 'PARLAY_INCOMPATIBLE', stage: 'betslip.validate' });
    expect(driver.state.selections).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toContain('BETSLIP_CLEARED');
  });

  it('a leg suspended in the fresh snapshot is reported by index, with the market options', async () => {
    const { engine, client } = makeEngine();
    client.oddOverrides.set(4531684144, { oddStatus: 7 }); // Monterrey 1X2
    const r = await engine.prepareBet(parlay([xolosOver, monterrey]));
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.failedLegs).toEqual([1]);
    expect(r.legs[1]).toMatchObject({ status: 'SUSPENDED', error: { code: 'SELECTION_SUSPENDED', leg: 1 } });
    expect(r.legs[1]!.availability?.reason).toBe('SUSPENDED');
    expect(r.legs[0]!.status).toBe('RESOLVED');
  });

  it('odds moving against the policy on one leg REJECTS the parlay and names the leg', async () => {
    const { engine, client } = makeEngine();
    client.oddOverrides.set(4531684144, { price: 1.5 });
    const r = await engine.prepareBet(parlay([{ ...monterrey, odds: { format: 'american', value: 100 } }, xolosOver], { pricePolicy: { mode: 'max_drop_pct', value: 3 } }));
    expect(r.status).toBe('REJECTED');
    expect(r.failedLegs).toEqual([0]);
    expect(r.legs[0]!.status).toBe('REJECTED');
    expect(r.legs[0]!.resolved?.tip?.priceDecimal).toBe(2);
  });

  it('applies the price policy to the combined odds given by the tipster', async () => {
    const { engine } = makeEngine();
    const r = await engine.prepareBet(parlay([monterrey, xolosOver], { odds: { format: 'decimal', value: 9.9 }, pricePolicy: { mode: 'max_drop_pct', value: 5 } }));
    expect(r.status).toBe('REJECTED');
    expect(r.error?.message).toMatch(/combined odds/);
    expect(r.combined?.tipDecimal).toBe(9.9);
  });

  it('a leg problem found only in the betslip is attributed to that leg and the slip is cleared', async () => {
    const { engine, driver, client } = makeEngine();
    // resolve once to learn the oddId of the NFL leg
    const probe = await engine.prepareBet(parlay([monterrey, packers]));
    const packersOdd = probe.legs[1]!.resolved!.selection.oddId;
    driver.behavior.perOdd = { [packersOdd]: { status: 1 } };
    void client;
    const r = await engine.prepareBet(parlay([monterrey, packers]));
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.error).toMatchObject({ code: 'SELECTION_SUSPENDED', stage: 'betslip.validate', leg: 1 });
    expect(r.failedLegs).toEqual([1]);
    expect(driver.state.selections).toEqual([]);
  });

  it('parlays can mix oddId hints and resolved legs', async () => {
    const { engine } = makeEngine();
    const r = await engine.prepareBet(parlay([{ sport: 'soccer', event: {}, market: { kind: 'moneyline' }, selection: { side: 'home' }, hints: { oddId: 4531684142 } }, xolosOver]));
    expect(r.status).toBe('READY');
    expect(r.legs[0]!.resolved!.source.event).toBe('hint');
    expect(r.legs[0]!.resolved!.event.home).toBe('Atlante FC');
  });

  it('v2 singles go through the same path (betType 0, stake in the singles store)', async () => {
    const { engine } = makeEngine();
    const r = await engine.prepareBet({ version: 2, requestId: 's1', type: 'single', legs: [monterrey], stake: { amount: 30 } });
    expect(r.status).toBe('READY');
    expect(r.betslip).toMatchObject({ betType: 0, stake: 30 });
    expect(r.combined).toBeUndefined();
  });
});

describe('PlaydoitEngine — slip hold (human confirmation)', () => {
  it('a READY bet keeps the slip until the human places it; the next bet waits, then runs', async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 5000 });
    const events: SlipEvent[] = [];
    engine.events.on('slip', (e: SlipEvent) => events.push(e));
    const a = await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    expect(a.status).toBe('READY');
    let bDone = false;
    const b = engine.prepareBet({ version: 2, requestId: 'next', type: 'single', legs: [packers] }, { hold: true }).then((r) => { bDone = true; return r; });
    await new Promise((r) => setTimeout(r, 60));
    expect(bDone).toBe(false);
    expect(engine.heldBet?.requestId).toBe(a.requestId);
    expect(driver.state.selections).toHaveLength(2);
    driver.userPlaces();
    const rb = await b;
    expect(rb.status).toBe('READY');
    expect(events.find((e) => e.type === 'released')).toMatchObject({ requestId: a.requestId, reason: 'PLACED' });
    engine.releaseSlip();
  });

  it('reports odds changes on held selections and expires after slipHoldMs', async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 120 });
    const events: SlipEvent[] = [];
    engine.events.on('slip', (e: SlipEvent) => events.push(e));
    const a = await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    const id = a.legs[0]!.resolved!.selection.oddId;
    driver.state.selections = driver.state.selections.map((s) => (s.oddId === id ? { ...s, price: 1.8 } : s));
    await new Promise((r) => setTimeout(r, 250));
    expect(events.find((e) => e.type === 'odds_changed')).toMatchObject({ changes: [{ oddId: id, from: 2, to: 1.8, leg: 0 }] });
    expect(events.find((e) => e.type === 'released')).toMatchObject({ reason: 'EXPIRED' });
    expect(engine.heldBet).toBeUndefined();
  });

  it('releaseSlip() lets the queue move on; emptying the slip counts as dismissed', async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 5000 });
    const events: SlipEvent[] = [];
    engine.events.on('slip', (e: SlipEvent) => events.push(e));
    await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    await new Promise((r) => setTimeout(r, 20));
    driver.state.selections = [];
    await new Promise((r) => setTimeout(r, 40));
    expect(events.find((e) => e.type === 'released')).toMatchObject({ reason: 'DISMISSED' });
    await engine.prepareBet({ version: 2, requestId: 'h2', type: 'single', legs: [packers] }, { hold: true });
    expect(engine.releaseSlip()).toBe(true);
  });
});

describe('PlaydoitEngine — real placement (placeHeld)', () => {
  it('places the held bet with its exact oddIds/stake; the slip-hold poll then sees it as PLACED', async () => {
    const { engine, driver } = makeEngine({ loggedIn: true }, { slipHoldMs: 5000 });
    const events: SlipEvent[] = [];
    engine.events.on('slip', (e: SlipEvent) => events.push(e));
    const a = await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    const out = await engine.placeHeld(a.requestId);
    expect(out).toMatchObject({ outcome: 'accepted' });
    expect(driver.calls).toContain('place');
    await new Promise((r) => setTimeout(r, 30));
    expect(events.find((e) => e.type === 'released')).toMatchObject({ requestId: a.requestId, reason: 'PLACED' });
  });

  it("not_held when the requestId isn't the slip's current held bet (never clicks)", async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 5000 });
    await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    const out = await engine.placeHeld('otro-id');
    expect(out).toMatchObject({ outcome: 'not_held' });
    expect(driver.calls).not.toContain('place');
    engine.releaseSlip();
  });

  it('a mismatched/suspended cupón never clicks and the slip stays held for another try', async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 5000 });
    const a = await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    driver.behavior.placeOutcome = { outcome: 'mismatch', detail: 'cupón no coincide' };
    const out = await engine.placeHeld(a.requestId);
    expect(out.outcome).toBe('mismatch');
    expect(engine.heldBet?.requestId).toBe(a.requestId);
    engine.releaseSlip();
  });
});

describe('PlaydoitEngine — review regressions', () => {
  it('a named team that is neither side is an error, never the default side', async () => {
    const { engine } = makeEngine();
    const r = await engine.prepareBet({ version: 2, requestId: 'x1', type: 'single', legs: [{ ...monterrey, selection: { side: 'home', team: 'Diablos Azules' } }] });
    expect(r.status).toBe('FAILED');
    expect(r.error?.message).toMatch(/matches neither/);
  });

  it('optimistic mode falls back to the standard path when the odd left the index', async () => {
    const { engine, driver } = makeEngine({}, { optimisticAdd: true });
    const index = engine.index;
    const ev = index.get(17641964)!;
    const orig = index.get.bind(index);
    // the index refreshed and the Monterrey odd is gone from it (still valid in the fresh snapshot)
    index.get = (id: number) => (id === ev.id ? { ...ev, odds: new Map([...ev.odds].filter(([k]) => k !== 4531684144)) } : orig(id));
    const r = await engine.prepareBet(parlay([monterrey, xolosOver]));
    expect(r.status).toBe('READY');
    expect(driver.calls).toEqual(['toggle']);
  });

  it('bet-level betslip errors are FAILED even when a leg also failed', async () => {
    const { engine, driver } = makeEngine({ stakeFails: true });
    const probe = await makeEngine().engine.prepareBet(parlay([monterrey, xolosOver]));
    driver.behavior.perOdd = { [probe.legs[1]!.resolved!.selection.oddId]: { status: 1 } };
    const r = await engine.prepareBet(parlay([monterrey, xolosOver]));
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('STAKE_NOT_SET');
  });

  it('oddId-hint legs on the same event are caught by the parlay rules; hints on other teams are refused', async () => {
    const { engine, driver } = makeEngine();
    const r = await engine.prepareBet(parlay([
      { sport: 'soccer', event: {}, market: { kind: 'match_result' }, selection: { side: 'home' }, hints: { oddId: 4531684142 } },
      { sport: 'soccer', event: {}, market: { kind: 'match_result' }, selection: { side: 'draw' }, hints: { oddId: 4531684143 } },
    ]));
    expect(r.error).toMatchObject({ code: 'PARLAY_INCOMPATIBLE', stage: 'parlay.check' });
    expect(r.failedLegs).toEqual([0, 1]);
    expect(driver.calls).toEqual([]);
    const wrong = await engine.prepareBet({ version: 2, requestId: 'h', type: 'single', legs: [{ sport: 'soccer', event: { home: 'Xolos', away: 'Atlas' }, market: { kind: 'match_result' }, selection: { side: 'home' }, hints: { oddId: 4531684142 } }] });
    expect(wrong.error?.code).toBe('WRONG_SELECTION');
  });

  it('clearSlipFor empties the slip of that bet even without a hold, and never another bet\'s', async () => {
    const { engine, driver } = makeEngine();
    const a = await engine.prepareBet(parlay([monterrey, xolosOver]));
    expect(driver.state.selections).toHaveLength(2);
    expect(await engine.clearSlipFor('someone-else')).toBe(false);
    expect(await engine.clearSlipFor(a.requestId)).toBe(true);
    expect(driver.state.selections).toEqual([]);
  });

  it('a placement right after READY (before the hold polls) is still PLACED', async () => {
    const { engine, driver } = makeEngine({}, { slipHoldMs: 5000 });
    const events: SlipEvent[] = [];
    engine.events.on('slip', (e: SlipEvent) => events.push(e));
    await engine.prepareBet(parlay([monterrey, xolosOver]), { hold: true });
    driver.userPlaces();
    await new Promise((r) => setTimeout(r, 60));
    expect(events.find((e) => e.type === 'released')).toMatchObject({ reason: 'PLACED' });
  });
});
