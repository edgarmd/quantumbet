/**
 * Engine benchmark against the real site (no login, placement blocked):
 *   qb bench [iterations=10] [--parlay 3]
 * Singles: prepares a moneyline and a main total repeatedly, alternating standard vs optimistic mode.
 * Parlays (--parlay N): N legs on N different events (moneyline / main total alternated), both modes.
 * Prints p50/p90 per mode and per stage.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config/config.js';
import { PlaydoitEngine } from '../src/engine/engine.js';
import type { LegInput } from '../src/model/bet.js';
import type { BetResult } from '../src/model/result.js';
import { createLogger } from '../src/observability/logger.js';

const args = process.argv.slice(2).filter((a) => a !== 'bench');
const pi = args.indexOf('--parlay');
const parlay = pi >= 0 ? Number(args[pi + 1] ?? 3) : 0;
const N = Number(args.find((a, i) => /^\d+$/.test(a) && args[i - 1] !== '--parlay') ?? 10);
const profileDir = process.env.QB_PROFILE_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'qb-bench-'));
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-bench-logs-'));
const cfg = loadConfig(process.env, { profileDir, logDir, index: { ...loadConfig().index, leagues: ['Liga MX', 'Premier League', 'LaLiga', 'Serie A', 'Bundesliga', 'NFL', 'MLB'] } });
const engine = new PlaydoitEngine(cfg, { logger: createLogger({ level: 'warn', dir: null }) });
await engine.start();

const events = engine.index
  .bySport(66)
  .filter((e) => !e.isLive && e.startMs > Date.now() + 2 * 3600_000 && e.markets.some((m) => m.typeId === 1) && e.markets.some((m) => m.typeId === 18 && m.sv))
  .slice(0, Math.max(5, parlay * 2));
if (events.length < Math.max(1, parlay)) throw new Error('not enough suitable events');

const legFor = (i: number, k: number): LegInput => {
  const ev = events[(i + k) % events.length]!;
  const total = ev.markets.find((m) => m.typeId === 18)!;
  return k % 2
    ? { sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'total' }, selection: { side: 'over', line: Number(total.sv) } }
    : { sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'moneyline' }, selection: { side: i % 2 ? 'away' : 'home' } };
};

const results: Record<string, BetResult[]> = { standard: [], optimistic: [] };
for (let i = 0; i < N; i++) {
  for (const mode of ['standard', 'optimistic'] as const) {
    (engine.cfg as { optimisticAdd: boolean }).optimisticAdd = mode === 'optimistic';
    const bets = parlay
      ? [{ version: 2, requestId: `p-${mode}-${i}`, type: 'parlay', legs: Array.from({ length: parlay }, (_, k) => legFor(i, k)), stake: { amount: 10 } }]
      : [
          { version: 2, requestId: `b-${mode}-${i}-ml`, type: 'single', legs: [legFor(i, 0)], stake: { amount: 10 } },
          { version: 2, requestId: `b-${mode}-${i}-tot`, type: 'single', legs: [legFor(i, 1)], stake: { amount: 20 } },
        ];
    for (const b of bets) results[mode]!.push(await engine.prepareBet(b));
  }
}

const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!) : NaN; };
console.log(`\n${parlay ? `PARLAY ${parlay} piernas` : 'SINGLES'} · ${N} iteraciones · índice ${engine.index.size} eventos`);
for (const [mode, rs] of Object.entries(results)) {
  const ok = rs.filter((r) => r.status === 'READY');
  const tot = ok.map((r) => r.timings.totalMs);
  const stageNames = [...new Set(ok.flatMap((r) => Object.keys(r.timings.stages)))];
  console.log(`\n== ${mode}: ${ok.length}/${rs.length} READY · total p50=${pct(tot, 0.5)} ms p90=${pct(tot, 0.9)} ms min=${Math.round(Math.min(...tot))} max=${Math.round(Math.max(...tot))}`);
  for (const s of stageNames) {
    const xs = ok.map((r) => r.timings.stages[s]).filter((x): x is number => typeof x === 'number');
    if (xs.length) console.log(`   ${s.padEnd(24)} p50=${String(pct(xs, 0.5)).padStart(4)} ms p90=${String(pct(xs, 0.9)).padStart(4)} ms`);
  }
  const failed = rs.filter((r) => r.status !== 'READY');
  if (failed.length) console.log('   failures:', failed.map((r) => `${r.requestId}:${r.error?.code}${r.failedLegs.length ? `@${r.failedLegs.join(',')}` : ''}`).join(', '));
}
await engine.clearBetslip().catch(() => {});
await engine.stop();
process.exit(0);
