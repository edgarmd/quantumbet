import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AEventDetails, AListResponse } from '../../src/altenar/types.js';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { OddsMemory } from '../../src/memory/odds-memory.js';
import { parseBet } from '../../src/model/bet.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';
import { BetStore } from '../../src/store/bets.js';
import { Store, localDay } from '../../src/store/db.js';
import { EventStore } from '../../src/store/events.js';
import { FakeDriver } from '../helpers/fake-driver.js';
import { FixtureClient, buildIndex, fixture, now } from '../helpers/fixtures.js';

describe('Store', () => {
  it('applies migrations once and survives reopening (WAL file)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-'));
    const file = path.join(dir, 'x.sqlite3');
    const a = new Store(file);
    expect(a.version).toBeGreaterThanOrEqual(1);
    a.run("INSERT INTO actions_log (bet_id, ts, stage) VALUES ('b', 't', 's')");
    a.close();
    const b = new Store(file);
    expect(b.all('SELECT * FROM actions_log')).toHaveLength(1);
    b.close();
  });

  it('localDay uses the operator time zone', () => {
    expect(localDay('2026-09-25T04:30:00Z', 'America/Mexico_City')).toBe('2026-09-24');
    expect(localDay('2026-09-25T07:30:00Z', 'America/Mexico_City')).toBe('2026-09-25');
  });
});

describe('EventStore', () => {
  it('stores events with home/away and teams, skipping unchanged events', () => {
    const store = Store.memory();
    const ev = new EventStore(store);
    const n = ev.ingest(fixture<AListResponse>('champ-ligamx'));
    expect(n).toBeGreaterThan(5);
    expect(ev.ingest(fixture<AListResponse>('champ-ligamx'))).toBe(0);
    const row = ev.get(17641964)!;
    expect(row).toMatchObject({ sport: 'soccer', league: 'Liga MX', home: 'Atlante FC', away: 'Monterrey' });
    const nfl = fixture<AListResponse>('champ-nfl');
    ev.ingest(nfl);
    expect(ev.get(16551680)).toMatchObject({ home: 'GB Packers', away: 'ATL Falcons', sport: 'american_football' });
    expect(ev.search('Packers')[0]?.event_id).toBe(16551680);
    ev.ingest(fixture<AListResponse>('champ-ligamx'), (id) => (id === 17641964 ? { top: true } : undefined));
    expect(JSON.parse(ev.get(17641964)!.flags_json!)).toEqual({ top: true });
  });
});

describe('OddsMemory', () => {
  it('writes only changes, keeps history for bet-related odds and the last known state', () => {
    const store = Store.memory();
    const mem = new OddsMemory(store, new EventStore(store), { historySampleMs: 3600_000 });
    const p = fixture<AListResponse>('champ-ligamx');
    mem.observeList(p, 'league');
    mem.drain();
    const first = mem.stats.latestWrites;
    expect(first).toBeGreaterThan(20);
    mem.observeList(p, 'league');
    mem.drain();
    expect(mem.stats.latestWrites).toBe(first);
    // price move on one odd
    const moved = { ...p, odds: p.odds!.map((o) => (o.id === 4531684144 ? { ...o, price: 2.2 } : o)) };
    mem.observeList(moved, 'bet');
    mem.drain();
    expect(mem.stats.latestWrites).toBe(first + 1);
    expect(mem.history(4531684144).map((h) => h.price)).toEqual([2.2, 2]);
    const lk = mem.lastKnown({ eventId: 17641964, typeIds: [1], oddTypeIds: [3] });
    expect(lk).toMatchObject({ priceDecimal: 2.2, open: true, oddId: 4531684144 });
    expect(mem.eventOdds(17641964).length).toBeGreaterThan(3);
  });

  it('the engine reports the last known price of a line that is no longer offered', async () => {
    const store = Store.memory();
    const mem = new OddsMemory(store, new EventStore(store));
    const client = new FixtureClient();
    const index = buildIndex();
    const driver = new FakeDriver();
    const engine = new PlaydoitEngine(loadConfig({}, { optimisticAdd: false, detailsTtlMs: 0 }), {
      client: client.asClient(), index, driver, logger: silentLogger, metrics: new MetricsSink(null), now,
      refresher: { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async () => 0 },
      observer: { list: (pl, s) => mem.observeList(pl, s), details: (d) => mem.observeDetails(d) },
      lastKnown: mem.lastKnown,
    });
    const orig = client.eventsByOdds.bind(client);
    client.eventsByOdds = async (ids: number[]) => { const pl = await orig(ids); for (const id of ids) { try { driver.catalog.set(id, buildSnapshot(pl, id).selection); } catch { /* */ } } return pl; };
    const leg = { sport: 'soccer', event: { home: 'Xolos', away: 'Atlas' }, market: { kind: 'total' }, selection: { side: 'under', line: 3.5 } } as const;
    const ok = await engine.prepareBet({ version: 2, requestId: 'a', type: 'single', legs: [leg] });
    expect(ok.status).toBe('READY');
    const price = ok.legs[0]!.resolved!.selection.priceDecimal;
    // the line disappears from the event details
    const d = fixture<AEventDetails>('details-soccer');
    const gone = { ...d, odds: d.odds.filter((o) => o.name.trim() !== 'Menos de 3.5') };
    client.eventDetails = async () => gone;
    const ko = await engine.prepareBet({ version: 2, requestId: 'b', type: 'single', legs: [leg] });
    expect(ko.status).toBe('UNAVAILABLE');
    const av = ko.legs[0]!.availability!;
    expect(av.reason).toBe('LINE_NOT_OFFERED');
    expect(av.lastKnown).toMatchObject({ priceDecimal: price, name: 'Menos de 3.5' });
    expect(av.available.some((o) => o.label === 'Menos de 2.5')).toBe(true);
  });
});

describe('BetStore', () => {
  it('records bets and results; the day summary counts singles/parlays/prepared/unavailable/errors', async () => {
    const store = Store.memory();
    const bets = new BetStore(store);
    const t = new Date().toISOString();
    const parlay = parseBet({ version: 2, requestId: 'p1', receivedAt: t, type: 'parlay', legs: [
      { sport: 'soccer', event: { home: 'A', away: 'B' }, market: { kind: 'moneyline' }, selection: { side: 'home' } },
      { sport: 'soccer', event: { home: 'C', away: 'D' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } },
    ] });
    const single = parseBet({ version: 2, requestId: 's1', receivedAt: t, type: 'single', legs: [{ sport: 'soccer', event: { home: 'C', away: 'D' }, market: { kind: 'total' }, selection: { side: 'over', line: 3.5 } }] });
    bets.upsert(parlay, 'RECEIVED');
    bets.recordResult(parlay, { requestId: 'p1', type: 'parlay', status: 'READY', legs: [{ index: 0, status: 'RESOLVED' }, { index: 1, status: 'RESOLVED' }], failedLegs: [], warnings: [], combined: { priceDecimal: 3.5, priceAmerican: 250 }, timings: { totalMs: 120, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: t });
    bets.upsert(single, 'RECEIVED');
    bets.recordResult(single, { requestId: 's1', type: 'single', status: 'UNAVAILABLE', legs: [{ index: 0, status: 'UNAVAILABLE', error: { code: 'LINE_NOT_FOUND', message: 'x', stage: 's', retryable: true } }], failedLegs: [0], error: { code: 'LINE_NOT_FOUND', message: 'line 3.5 not offered', stage: 'resolveMarket', retryable: true }, warnings: [], timings: { totalMs: 80, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: t });
    bets.upsertRaw('m1', { status: 'UNRECOGNIZED', summary: 'Mensaje sin apuesta reconocible', rawText: 'hola', error: { code: 'MARKET_UNRECOGNIZED', message: '?' } });
    bets.setStatus('p1', 'PLACED');
    const d = bets.day();
    expect(d).toMatchObject({ received: 3, prepared: 1, parlays: 1, singles: 1, unavailable: 1, errors: 1, placed: 1 });
    expect(d.rows.find((r) => r.id === 'p1')!.summary).toBe('Parlay 2 selecciones');
    expect(d.rows.find((r) => r.id === 's1')!.summary).toBe('Single — Over 3.5');
    expect(bets.failed().map((f) => f.bet.id)).toEqual(['s1', 'm1']);
    const g = bets.get('p1')!;
    expect(g.legs).toHaveLength(2);
    expect(g.bet.closed_at).toBeTruthy();
  });
});

describe('OddsMemory.prune (la base creció a 416 MB sin límite)', () => {
  it('borra cuotas de más de 30 días y deja las recientes', async () => {
    const { OddsMemory } = await import('../../src/memory/odds-memory.js');
    const store = Store.memory();
    const now = Date.parse('2026-11-17T12:00:00Z');
    const ins = (t: string, table: string) => store.run(`INSERT INTO ${table} (odd_id, event_id, market_type_id, odd_type_id, name, line, price, status, observed_at, source) VALUES (?, 1, 1, 1, 'x', NULL, 2, 0, ?, 't')`, Math.floor(Math.random() * 1e9), t);
    ins('2026-10-01T00:00:00Z', 'odds_history');
    ins('2026-11-16T00:00:00Z', 'odds_history');
    const r = new OddsMemory(store).prune(30, now);
    expect(r.history).toBe(1);
    expect(store.get<{ n: number }>('SELECT COUNT(*) n FROM odds_history')!.n).toBe(1);
  });
});
