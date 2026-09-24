import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { loadConfig, type EngineConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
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
      try {
        driver.catalog.set(id, buildSnapshot(p, id).selection);
      } catch {
        /* odd missing: engine will report it */
      }
    }
    return p;
  };
  const refresher = { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async (id: number) => index.ingest(await client.eventsByChamp(id)) };
  // standard path by default in these tests; the optimistic suite opts in explicitly
  const engine = new PlaydoitEngine(loadConfig({}, { prepareTimeoutMs: 5000, optimisticAdd: false, ...cfg }), {
    client: client.asClient(),
    index,
    refresher,
    driver,
    logger: silentLogger,
    metrics: new MetricsSink(null),
    now,
  });
  return { engine, client, driver };
}

const monterreyML = {
  version: 1,
  requestId: 'tg-1',
  receivedAt: new Date().toISOString(),
  sport: 'soccer',
  league: 'Liga MX',
  event: { home: 'Atlante', away: 'Monterrey' },
  market: { kind: 'moneyline' },
  selection: { side: 'away', team: 'Monterrey' },
  odds: { format: 'american', value: 100 },
  stake: { amount: 200 },
};

describe('PlaydoitEngine — happy path', () => {
  it('resolves event, market and selection and prepares the betslip (toggle fast path)', async () => {
    const { engine, client, driver } = makeEngine();
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('READY');
    expect(r.resolved?.event.id).toBe(17641964);
    expect(r.resolved?.event.home).toBe('Atlante FC');
    expect(r.resolved?.market.typeId).toBe(1);
    expect(r.resolved?.selection).toMatchObject({ name: 'Monterrey', priceDecimal: 2, priceAmerican: 100, side: 'away' });
    expect(r.resolved?.source).toEqual({ event: 'index', market: 'index' });
    expect(r.betslip).toMatchObject({ method: 'toggle', stake: 200, expanded: true, loggedIn: false });
    expect(r.betslip?.selections[0]?.oddId).toBe(r.resolved?.selection.oddId);
    expect(driver.calls).toEqual(['toggle']);
    // exactly one network call on the hot path: the price snapshot
    expect(client.calls).toEqual({ eventsByOdds: 1 });
    expect(r.warnings.map((w) => w.code)).toContain('NOT_LOGGED_IN');
  });

  it('records per-stage timings and a network/wait/interaction/compute breakdown', async () => {
    const { engine } = makeEngine({ loggedIn: true });
    const r = await engine.prepare(monterreyML);
    expect(Object.keys(r.timings.stages)).toEqual(expect.arrayContaining(['validate', 'preflight', 'resolveEvent', 'resolveMarket', 'snapshot', 'priceCheck', 'betslip.add.toggle', 'betslip.stake', 'betslip.expand', 'betslip.validate']));
    expect(r.timings.totalMs).toBeGreaterThan(0);
    expect(r.timings.receivedToReadyMs).toBeGreaterThanOrEqual(0);
    const b = r.timings.breakdown;
    expect(b.networkMs + b.waitMs + b.interactionMs + b.computeMs).toBeGreaterThan(0);
    expect(r.warnings).toEqual([]);
  });

  it('handles a line market that needs event details (alt total)', async () => {
    const { engine, client } = makeEngine();
    const r = await engine.prepare({ ...monterreyML, requestId: 'tg-2', event: { home: 'Xolos', away: 'Atlas' }, market: { kind: 'total' }, selection: { side: 'under', line: 3.5 }, odds: undefined });
    expect(r.status).toBe('READY');
    expect(r.resolved?.source.market).toBe('details');
    expect(r.resolved?.selection.name).toBe('Menos de 3.5');
    expect(client.calls.eventDetails).toBe(1);
  });

  it('prepares straight from an oddId hint (re-preparation without resolving)', async () => {
    const { engine, client } = makeEngine();
    const r = await engine.prepare({ version: 1, requestId: 'tg-3', sport: 'soccer', event: {}, market: { kind: 'moneyline' }, selection: { side: 'home' }, hints: { oddId: 4531684142 }, stake: { amount: 50 } });
    expect(r.status).toBe('READY');
    expect(r.resolved?.source.event).toBe('hint');
    expect(r.resolved?.event.home).toBe('Atlante FC');
    expect(client.calls).toEqual({ eventsByOdds: 1 });
  });
});

describe('PlaydoitEngine — betslip fallbacks and validation', () => {
  it('falls back to set({oddIds}) when toggleSelections fails', async () => {
    const { engine, driver } = makeEngine({ toggleFails: true });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('READY');
    expect(r.betslip?.method).toBe('set_odd_ids');
    expect(driver.calls).toEqual(['toggle', 'setOddIds']);
    expect(r.attempts.fallbacks[0]).toMatch(/toggle:failed/);
  });

  it('falls back to the UI path for markets without lines', async () => {
    const { engine, driver } = makeEngine({ toggleFails: true, setOddIdsFails: true });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('READY');
    expect(r.betslip?.method).toBe('ui');
    expect(driver.calls).toEqual(['toggle', 'setOddIds', 'ui']);
  });

  it('fails with BETSLIP_ADD_FAILED when every rung fails', async () => {
    const { engine } = makeEngine({ toggleFails: true, setOddIdsFails: true, uiFails: true });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('BETSLIP_ADD_FAILED');
    expect(r.attempts.fallbacks).toHaveLength(3);
  });

  it('retries the stake once when it did not apply', async () => {
    const ok = await makeEngine({ stakeFailsTimes: 1 }).engine.prepare(monterreyML);
    expect(ok.status).toBe('READY');
    expect(ok.attempts.retries).toBe(1);
    expect(ok.betslip?.stake).toBe(200);
    const ko = await makeEngine({ stakeFails: true }).engine.prepare(monterreyML);
    expect(ko.status).toBe('FAILED');
    expect(ko.error?.code).toBe('STAKE_NOT_SET');
    expect(ko.attempts.retries).toBe(1);
  });

  it('detects a wrong selection in the slip', async () => {
    const { engine } = makeEngine({ wrongOddId: 999 });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('BETSLIP_ADD_FAILED');
  });

  it('surfaces blocking betslip messages (min stake)', async () => {
    const { engine } = makeEngine({ messages: ['Apuesta mínima total es 0.50'] });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('BETSLIP_MESSAGE');
    expect(r.error?.stage).toBe('betslip.validate');
  });
});

describe('PlaydoitEngine — odds changes and suspensions', () => {
  it('REJECTS when the fresh price is worse than the policy allows', async () => {
    const { engine, client } = makeEngine();
    const oddId = 4531684144; // Monterrey 1X2
    client.oddOverrides.set(oddId, { price: 1.8 });
    const r = await engine.prepare({ ...monterreyML, pricePolicy: { mode: 'max_drop_pct', value: 5 } });
    expect(r.status).toBe('REJECTED');
    expect(r.error?.code).toBe('ODDS_CHANGED');
    expect(r.resolved?.tip).toMatchObject({ priceDecimal: 2 });
    expect(r.resolved?.selection.priceDecimal).toBe(1.8);
  });

  it('accepts but warns when the policy is "any"', async () => {
    const { engine, client } = makeEngine();
    client.oddOverrides.set(4531684144, { price: 1.9 });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('READY');
    expect(r.warnings.map((w) => w.code)).toContain('ODDS_CHANGED');
  });

  it('detects odds moving between snapshot and betslip', async () => {
    const { engine } = makeEngine({ slipPrice: 1.7 });
    const r = await engine.prepare({ ...monterreyML, pricePolicy: { mode: 'max_drop_pct', value: 2 } });
    expect(r.status).toBe('REJECTED');
    expect(r.error?.stage).toBe('betslip.validate');
  });

  it('fails on suspended selections', async () => {
    const { engine, client } = makeEngine();
    client.oddOverrides.set(4531684144, { oddStatus: 7 });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatchObject({ code: 'SELECTION_SUSPENDED', retryable: true, stage: 'snapshot' });
  });
});

describe('PlaydoitEngine — page, session and resolution errors', () => {
  it('session expired: warning by default, error when login is required', async () => {
    const soft = makeEngine({ loggedIn: false });
    expect((await soft.engine.prepare(monterreyML)).status).toBe('READY');
    const strict = makeEngine({ loggedIn: false }, { requireLogin: true });
    const r = await strict.engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatchObject({ code: 'NOT_LOGGED_IN', stage: 'preflight' });
  });

  it('stops on Cloudflare challenge / block without retrying', async () => {
    const c = await makeEngine({ health: { challenge: true } }).engine.prepare(monterreyML);
    expect(c.error).toMatchObject({ code: 'CAPTCHA_OR_CHALLENGE', retryable: false });
    const b = await makeEngine({ health: { blocked: true } }).engine.prepare(monterreyML);
    expect(b.error).toMatchObject({ code: 'ACCESS_BLOCKED', retryable: false });
  });

  it('recovers a page whose sportsbook widget failed to load', async () => {
    const { engine, driver } = makeEngine({ health: { ready: false, widgetError: true } });
    const r = await engine.prepare(monterreyML);
    expect(driver.recovered).toBe(1);
    expect(r.status).toBe('READY');
    expect(r.warnings.map((w) => w.code)).toContain('PAGE_RECOVERED');
  });

  it('resumes an inactive SDK and reports unexpected modals', async () => {
    const { engine, driver } = makeEngine({ health: { inactive: true, modals: [{ text: 'Promoción del día' }] } });
    const r = await engine.prepare(monterreyML);
    expect(driver.resumed).toBe(1);
    expect(r.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['SDK_RESUMED', 'UNEXPECTED_MODAL']));
  });

  it('event not found', async () => {
    const r = await makeEngine().engine.prepare({ ...monterreyML, event: { home: 'Real Madrid', away: 'Barcelona' }, selection: { side: 'home' } });
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatchObject({ code: 'EVENT_NOT_FOUND', stage: 'resolveEvent' });
  });

  it('market not found / not supported', async () => {
    const nf = await makeEngine().engine.prepare({ ...monterreyML, event: { home: 'Atlante', away: 'Monterrey' }, market: { kind: 'handicap', period: 'second_half' }, selection: { side: 'home', line: -0.5 } });
    expect(nf.error).toMatchObject({ code: 'MARKET_NOT_FOUND', stage: 'resolveMarket' });
    const ns = await makeEngine().engine.prepare({ ...monterreyML, sport: 'baseball', league: 'MLB', event: { participants: ['Cubs'] }, market: { kind: 'btts' }, selection: { side: 'yes' } });
    expect(ns.error).toMatchObject({ code: 'MARKET_NOT_SUPPORTED' });
  });

  it('invalid request', async () => {
    const r = await makeEngine().engine.prepare({ version: 1, requestId: 'bad', sport: 'cricket' });
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatchObject({ code: 'INVALID_REQUEST', stage: 'validate', retryable: false });
  });

  it('serializes concurrent requests (one betslip at a time)', async () => {
    const { engine } = makeEngine();
    const [a, b] = await Promise.all([engine.prepare({ ...monterreyML, requestId: 'a' }), engine.prepare({ ...monterreyML, requestId: 'b', event: { home: 'Xolos', away: 'Atlas' }, selection: { side: 'home', team: 'Xolos' } })]);
    expect(a.status).toBe('READY');
    expect(b.status).toBe('READY');
    expect(Date.parse(a.finishedAt)).toBeLessThanOrEqual(Date.parse(b.finishedAt));
    expect(b.betslip?.selections).toHaveLength(1);
    expect(engine.metrics.summary()).toMatchObject({ count: 2, ready: 2 });
  });
});

describe('PlaydoitEngine — optimistic add and clear-on-failure', () => {
  it('optimistic mode adds from the index while the snapshot is in flight, READY after verification', async () => {
    const { engine, client, driver } = makeEngine({}, { optimisticAdd: true });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('READY');
    expect(driver.calls).toEqual(['toggle']);
    expect(client.calls).toEqual({ eventsByOdds: 1 });
    expect(r.betslip?.selections[0]?.oddId).toBe(4531684144);
  });

  it('optimistic mode clears the slip when the fresh snapshot rejects the price', async () => {
    const { engine, client, driver } = makeEngine({}, { optimisticAdd: true });
    client.oddOverrides.set(4531684144, { price: 1.5 });
    const r = await engine.prepare({ ...monterreyML, pricePolicy: { mode: 'max_drop_pct', value: 3 } });
    expect(r.status).toBe('REJECTED');
    expect(driver.state.selections).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toContain('BETSLIP_CLEARED');
  });

  it('optimistic mode clears the slip when the selection got suspended', async () => {
    const { engine, client, driver } = makeEngine({}, { optimisticAdd: true });
    client.oddOverrides.set(4531684144, { oddStatus: 7 });
    const r = await engine.prepare(monterreyML);
    expect(r.error?.code).toBe('SELECTION_SUSPENDED');
    expect(driver.state.selections).toEqual([]);
  });

  it('clears the betslip after a failed validation (never leaves an unverified selection)', async () => {
    const { engine, driver } = makeEngine({ messages: ['Apuesta mínima total es 0.50'] });
    const r = await engine.prepare(monterreyML);
    expect(r.status).toBe('FAILED');
    expect(driver.state.selections).toEqual([]);
    const keep = makeEngine({ messages: ['Apuesta mínima total es 0.50'] }, { clearOnFailure: false });
    await keep.engine.prepare(monterreyML);
    expect(keep.driver.state.selections).toHaveLength(1);
  });
});

describe('PlaydoitEngine — review regressions', () => {
  it('a timed-out run is cancelled and cleans up before the next bet runs', async () => {
    const { engine, driver } = makeEngine({ delayOnceMs: 400 }, { prepareTimeoutMs: 150 });
    const a = engine.prepare({ ...monterreyML, requestId: 'slow' });
    const b = engine.prepare({ ...monterreyML, requestId: 'next', event: { home: 'Xolos', away: 'Atlas' }, selection: { side: 'home', team: 'Xolos' } });
    const ra = await a;
    expect(ra.error?.code).toBe('TIMEOUT');
    const rb = await b;
    expect(rb.status).toBe('READY');
    await engine.clearBetslip().then(() => undefined); // goes through the queue: runs after both
    expect(driver.state.selections).toEqual([]);
    const summary = engine.metrics.summary();
    expect(summary.count).toBe(2); // the cancelled run did not record a second result
  });

  it('the slip after a timeout holds only the next bet', async () => {
    const { engine, driver } = makeEngine({ delayOnceMs: 400 }, { prepareTimeoutMs: 150 });
    const a = engine.prepare({ ...monterreyML, requestId: 'slow' });
    const rb = await engine.prepare({ ...monterreyML, requestId: 'next', event: { home: 'Xolos', away: 'Atlas' }, selection: { side: 'home', team: 'Xolos' } });
    await a;
    expect(rb.status).toBe('READY');
    expect(driver.state.selections.map((x) => x.oddId)).toEqual([rb.resolved!.selection.oddId]);
  });

  it('rejects an oddId hint that contradicts the request', async () => {
    const r = await makeEngine().engine.prepare({ version: 1, requestId: 'h', sport: 'soccer', event: {}, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 }, hints: { oddId: 4531684142 } });
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatchObject({ code: 'WRONG_SELECTION', stage: 'snapshot' });
    const sport = await makeEngine().engine.prepare({ version: 1, requestId: 'h2', sport: 'baseball', event: {}, market: { kind: 'moneyline' }, selection: { side: 'home' }, hints: { oddId: 4531684142 } });
    expect(sport.error?.code).toBe('WRONG_SELECTION');
  });

  it('optimistic mode attributes snapshot failures to the snapshot stage', async () => {
    const { engine, client } = makeEngine({ toggleFails: true, setOddIdsFails: true, uiFails: true }, { optimisticAdd: true });
    client.oddOverrides.set(4531684144, { oddStatus: 7 });
    const r = await engine.prepare(monterreyML);
    expect(r.error).toMatchObject({ code: 'SELECTION_SUSPENDED', stage: 'snapshot' });
  });

  it('requires the betslip panel to be visible (retries with a real click)', async () => {
    const retried = await makeEngine({ expandFails: true, expandFailsOnlyInPage: true }).engine.prepare(monterreyML);
    expect(retried.status).toBe('READY');
    expect(retried.warnings.map((w) => w.code)).toContain('BETSLIP_EXPAND_RETRIED');
    const hidden = await makeEngine({ expandFails: true }).engine.prepare(monterreyML);
    expect(hidden.error).toMatchObject({ code: 'BETSLIP_NOT_VISIBLE', stage: 'betslip.expand' });
  });
});
