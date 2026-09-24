/**
 * Engine benchmark against the real site (no login, placement blocked):
 *   npm run bench -- [iterations=10]
 * Picks real upcoming events from the index and prepares a moneyline and a main total repeatedly,
 * alternating standard vs optimistic mode. Prints p50/p90 per mode and per stage.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config/config.js';
import { PlaydoitEngine } from '../src/engine/engine.js';
import { createLogger } from '../src/observability/logger.js';
import type { PrepareResult } from '../src/model/result.js';

const N = Number(process.argv[2] ?? 10);
const profileDir = process.env.QB_PROFILE_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'qb-bench-'));
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-bench-logs-'));
const cfg = loadConfig(process.env, { profileDir, logDir, index: { ...loadConfig().index, leagues: ['Liga MX', 'Premier League', 'LaLiga', 'Serie A', 'Bundesliga', 'NFL', 'MLB'] } });
const engine = new PlaydoitEngine(cfg, { logger: createLogger({ level: 'warn', dir: null }) });
await engine.start();

const events = engine.index
  .bySport(66)
  .filter((e) => !e.isLive && e.startMs > Date.now() + 2 * 3600_000 && e.markets.some((m) => m.typeId === 1) && e.markets.some((m) => m.typeId === 18 && m.sv))
  .slice(0, 5);
if (!events.length) throw new Error('no suitable events');

const results: Record<string, PrepareResult[]> = { standard: [], optimistic: [] };
for (let i = 0; i < N; i++) {
  for (const mode of ['standard', 'optimistic'] as const) {
    (engine.cfg as { optimisticAdd: boolean }).optimisticAdd = mode === 'optimistic';
    const ev = events[i % events.length]!;
    const total = ev.markets.find((m) => m.typeId === 18)!;
    const bets = [
      { version: 1, requestId: `b-${mode}-${i}-ml`, sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'moneyline' }, selection: { side: i % 2 ? 'away' : 'home' }, stake: { amount: 10 } },
      { version: 1, requestId: `b-${mode}-${i}-tot`, sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'total' }, selection: { side: 'over', line: Number(total.sv) }, stake: { amount: 20 } },
    ];
    for (const b of bets) results[mode]!.push(await engine.prepare(b));
  }
}

const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!) : NaN; };
for (const [mode, rs] of Object.entries(results)) {
  const ok = rs.filter((r) => r.status === 'READY');
  const tot = ok.map((r) => r.timings.totalMs);
  const stages = ['resolveEvent', 'resolveMarket', 'snapshot', 'betslip.add.toggle', 'betslip.stake', 'betslip.read', 'betslip.roundtrip', 'betslip.validate'];
  console.log(`\n== ${mode}: ${ok.length}/${rs.length} READY · total p50=${pct(tot, 0.5)} ms p90=${pct(tot, 0.9)} ms min=${Math.round(Math.min(...tot))} max=${Math.round(Math.max(...tot))}`);
  for (const s of stages) {
    const xs = ok.map((r) => r.timings.stages[s]).filter((x): x is number => typeof x === 'number');
    if (xs.length) console.log(`   ${s.padEnd(22)} p50=${pct(xs, 0.5)} ms p90=${pct(xs, 0.9)} ms`);
  }
  const failed = rs.filter((r) => r.status !== 'READY');
  if (failed.length) console.log('   failures:', failed.map((r) => `${r.requestId}:${r.error?.code}`).join(', '));
}
await engine.clearBetslip().catch(() => {});
await engine.stop();
process.exit(0);
