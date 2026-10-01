/** Live check of the odds comparison (dryRun in every book — no cupón is touched). `npx tsx tools/debug/compare-live.ts` */
import { comparisonLines, priceOf } from '../../src/app/compare.js';
import { IvibetEngine } from '../../src/books/ivibet/engine.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { parseAnyBet } from '../../src/model/bet.js';
import { createLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';

try { process.loadEnvFile(); } catch { /* env only */ }
const bets = [
  { version: 1, requestId: 'live-total', sport: 'soccer', event: { home: 'Dinamarca', away: 'Portugal' }, market: { kind: 'total' }, selection: { side: 'over', line: 2.5 }, stake: { amount: 100 } },
  { version: 1, requestId: 'live-ml', sport: 'soccer', event: { home: 'Grecia', away: 'Países Bajos' }, market: { kind: 'moneyline' }, selection: { side: 'away', team: 'Países Bajos' }, stake: { amount: 100 } },
  { version: 1, requestId: 'live-btts', sport: 'soccer', event: { home: 'Alemania', away: 'Serbia' }, market: { kind: 'btts' }, selection: { side: 'yes' }, stake: { amount: 100 } },
  { version: 1, requestId: 'live-nba', sport: 'basketball', event: { home: 'Crvena Zvezda', away: 'Anadolu Efes' }, market: { kind: 'moneyline' }, selection: { side: 'home' }, stake: { amount: 100 } },
].map((b) => parseAnyBet(b));

const log = createLogger({ level: 'warn', dir: null });
const playdoit = new PlaydoitEngine(loadConfig(), { logger: log, metrics: new MetricsSink(null) });
await playdoit.start({ browser: false, index: true });
const ivibet = new IvibetEngine({ refreshMs: 0 }, createLogger({ level: 'info', dir: null }));
for (const bet of bets) {
  const t0 = Date.now();
  const [pd, iv] = await Promise.all([playdoit.prepareBet(bet, { dryRun: true }), ivibet.prepareBet(bet, { dryRun: true })]);
  const rest = [priceOf('ivibet', iv)];
  const pdLeg = pd.legs[0]?.resolved;
  console.log(`\n${bet.requestId} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (pdLeg) console.log(`  Playdoit: ${pdLeg.event.name} — ${pdLeg.market.name.replace(/\s+/g, ' ')}: ${pdLeg.selection.name}`);
  console.log(comparisonLines(bet, [priceOf('playdoit', pd), ...rest]).map((l) => `  ${l}`).join('\n'));
}
await playdoit.stop();
await ivibet.stop();
