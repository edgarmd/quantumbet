/**
 * End-to-end against the real www.playdoit.mx in a headed browser. NEVER places a bet:
 *  - uses a throw-away profile (no session), so the final button reads "Inicia sesión…"
 *  - placement endpoints are aborted by SafetyGuard and we assert none was requested
 * Run with: npm run test:e2e   (QB_E2E=1; set CHROME_PATH / QB_BROWSER_EXECUTABLE if needed)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FORBIDDEN_ENDPOINT_PATTERNS } from '../../src/altenar/enums.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import type { IndexedEvent } from '../../src/catalog/event-index.js';

const enabled = process.env.QB_E2E === '1';
const d = enabled ? describe : describe.skip;

d('Playdoit e2e (real site, no login, no placement)', () => {
  let engine: PlaydoitEngine;
  const forbiddenRequests: string[] = [];
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-e2e-profile-'));
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-e2e-logs-'));

  beforeAll(async () => {
    engine = new PlaydoitEngine(loadConfig(process.env, { profileDir, logDir, index: { ...loadConfig().index, leagues: ['Liga MX', 'Premier League', 'LaLiga', 'NFL', 'MLB', 'NBA', 'NHL'] } }));
    await engine.start();
    engine.session!.page!.on('request', (r) => {
      const u = new URL(r.url());
      if (FORBIDDEN_ENDPOINT_PATTERNS.some((p) => p.test(u.pathname))) forbiddenRequests.push(r.url());
    });
  }, 120_000);

  afterAll(async () => {
    await engine?.clearBetslip().catch(() => {});
    await engine?.stop();
  });

  const pick = (sportId: number, needTypeId: number): IndexedEvent | undefined =>
    engine.index
      .bySport(sportId)
      .filter((e) => !e.isLive && e.startMs > Date.now() + 2 * 3600_000 && e.markets.some((m) => m.typeId === needTypeId))
      .sort((a, b) => a.startMs - b.startMs)[0];

  it('prepares a soccer moneyline and a main total (replacing the previous one)', async () => {
    const ev = pick(66, 1);
    expect(ev, 'no upcoming soccer event with 1X2 in the index').toBeTruthy();
    const ml = await engine.prepare({ version: 1, requestId: 'e2e-ml', receivedAt: new Date().toISOString(), sport: 'soccer', league: ev!.champName, event: { home: ev!.home.name, away: ev!.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' }, stake: { amount: 10 } });
    expect(ml.status, JSON.stringify(ml.error)).toBe('READY');
    expect(ml.resolved?.event.id).toBe(ev!.id);
    expect(ml.betslip?.selections).toHaveLength(1);
    expect(ml.betslip?.stake).toBe(10);
    expect(ml.betslip?.expanded).toBe(true);
    expect(ml.betslip?.loggedIn).toBe(false);

    const tm = ev!.markets.find((m) => m.typeId === 18);
    if (tm?.sv) {
      const tot = await engine.prepare({ version: 1, requestId: 'e2e-total', sport: 'soccer', event: { home: ev!.home.name, away: ev!.away.name }, market: { kind: 'total' }, selection: { side: 'over', line: Number(tm.sv) }, stake: { amount: 25 } });
      expect(tot.status, JSON.stringify(tot.error)).toBe('READY');
      expect(tot.betslip?.selections).toHaveLength(1);
      expect(tot.betslip?.selections[0]?.line).toBe(tm.sv);
      expect(tot.betslip?.stake).toBe(25);
    }
  }, 60_000);

  it('prepares a US-sport spread with the set({oddIds}) path', async () => {
    const ev = pick(75, 223) ?? pick(76, 256) ?? pick(67, 223);
    if (!ev) return;
    const sport = ev.sportId === 75 ? 'american_football' : ev.sportId === 76 ? 'baseball' : 'basketball';
    const hcp = ev.markets.find((m) => [223, 256].includes(m.typeId) && m.sv !== undefined)!;
    const prev = engine.cfg.useToggle;
    (engine.cfg as { useToggle: boolean }).useToggle = false;
    try {
      const r = await engine.prepare({ version: 1, requestId: 'e2e-spread', sport, event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'handicap' }, selection: { side: 'home', line: Number(hcp.sv) }, stake: { amount: 15 } });
      expect(r.status, JSON.stringify(r.error)).toBe('READY');
      expect(r.betslip?.method).toBe('set_odd_ids');
      expect(r.resolved?.selection.name).toContain(ev.home.name.trim());
    } finally {
      (engine.cfg as { useToggle: boolean }).useToggle = prev;
    }
  }, 60_000);

  it('reports EVENT_NOT_FOUND quickly for a non-existent fixture', async () => {
    const r = await engine.prepare({ version: 1, requestId: 'e2e-nf', sport: 'soccer', event: { home: 'Equipo Inexistente FC', away: 'Otro Club Ficticio' }, market: { kind: 'moneyline' }, selection: { side: 'home' } });
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('EVENT_NOT_FOUND');
  }, 30_000);

  const soccerWith = (n: number) =>
    engine.index
      .bySport(66)
      .filter((e) => !e.isLive && !e.partial && e.startMs > Date.now() + 2 * 3600_000 && e.markets.some((m) => m.typeId === 1) && e.markets.some((m) => m.typeId === 18 && m.sv))
      .sort((a, b) => a.startMs - b.startMs)
      .slice(0, n);

  it('prepares a 3-leg parlay: Parlay mode, combined odds, stake in the multiple store', async () => {
    const evs = soccerWith(3);
    expect(evs.length, 'need 3 upcoming soccer events').toBe(3);
    const tot = evs[1]!.markets.find((m) => m.typeId === 18)!;
    const r = await engine.prepareBet({
      version: 2, requestId: 'e2e-parlay', receivedAt: new Date().toISOString(), type: 'parlay', stake: { amount: 30 },
      legs: [
        { sport: 'soccer', event: { home: evs[0]!.home.name, away: evs[0]!.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' } },
        { sport: 'soccer', event: { home: evs[1]!.home.name, away: evs[1]!.away.name }, market: { kind: 'total' }, selection: { side: 'over', line: Number(tot.sv) } },
        { sport: 'soccer', event: { home: evs[2]!.home.name, away: evs[2]!.away.name }, market: { kind: 'match_result' }, selection: { side: 'draw' } },
      ],
    });
    expect(r.status, JSON.stringify(r.error)).toBe('READY');
    expect(r.failedLegs).toEqual([]);
    expect(r.betslip?.betType).toBe(1);
    expect(r.betslip?.selections).toHaveLength(3);
    expect(r.betslip?.stake).toBe(30);
    expect(r.betslip?.totals?.odds).toMatch(/^[+-]\d+/);
    const product = r.legs.reduce((a, l) => a * l.resolved!.selection.priceDecimal, 1);
    expect(r.combined!.priceDecimal).toBeCloseTo(product, 3);
    console.log(`parlay READY in ${r.timings.totalMs} ms · slip shows ${r.betslip?.totals?.odds} · product ${product.toFixed(3)}`);
  }, 60_000);

  it('a same-event parlay is refused before touching the slip (PARLAY_INCOMPATIBLE)', async () => {
    const [ev] = soccerWith(1);
    const r = await engine.prepareBet({
      version: 2, requestId: 'e2e-parlay-same', type: 'parlay',
      legs: [
        { sport: 'soccer', event: { home: ev!.home.name, away: ev!.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' } },
        { sport: 'soccer', event: { home: ev!.home.name, away: ev!.away.name }, market: { kind: 'total' }, selection: { side: 'over', line: Number(ev!.markets.find((m) => m.typeId === 18)!.sv) } },
      ],
    });
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.error?.code).toBe('PARLAY_INCOMPATIBLE');
    expect(r.failedLegs).toEqual([0, 1]);
  }, 30_000);

  it('same-event legs given as oddId hints are refused after the snapshot, before touching the slip', async () => {
    const [ev] = soccerWith(1);
    const ml = ev!.markets.find((m) => m.typeId === 1)!;
    const [a, b] = ml.oddIds;
    const r = await engine.prepareBet({
      version: 2, requestId: 'e2e-parlay-hints', type: 'parlay',
      legs: [
        { sport: 'soccer', event: {}, market: { kind: 'match_result' }, selection: { side: 'home' }, hints: { oddId: a! } },
        { sport: 'soccer', event: {}, market: { kind: 'match_result' }, selection: { side: 'draw' }, hints: { oddId: b! } },
      ],
    });
    // hint legs learn their event from the snapshot; the parlay rules run again at that point
    // (the SDK's own refusal — it stays in "System" — was verified in docs/investigacion/08 and is
    // covered by the validator; this path never reaches it)
    expect(r.error).toMatchObject({ code: 'PARLAY_INCOMPATIBLE', stage: 'parlay.check' });
  }, 30_000);

  it('never requested a placement endpoint', () => {
    expect(forbiddenRequests).toEqual([]);
    expect(engine.session!.safety.blocked).toBe(0);
  });
});
