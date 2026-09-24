/**
 * Prepare one bet from the command line (manual testing).
 *   npm run prepare-bet -- examples/bet-ligamx.json [--keep-open]
 *   npm run prepare-bet -- --print-schema
 * The bet is left in the betslip, never confirmed.
 */
import fs from 'node:fs';
import { loadConfig } from '../config/config.js';
import { PlaydoitEngine } from '../engine/engine.js';
import { zodToJsonSchemaLite } from '../service/json-schema.js';

const args = process.argv.slice(2);
if (args.includes('--print-schema')) {
  console.log(JSON.stringify(zodToJsonSchemaLite(), null, 2));
  process.exit(0);
}
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: npm run prepare-bet -- <bet.json> [--keep-open]');
  process.exit(2);
}
const bet = JSON.parse(fs.readFileSync(file, 'utf8'));
const engine = new PlaydoitEngine(loadConfig());
await engine.start();
const result = await engine.prepare(bet);
console.log(JSON.stringify(result, null, 2));
if (args.includes('--keep-open')) {
  engine.log.info('Betslip left prepared. Review it in the browser window. Ctrl+C to exit.');
  process.on('SIGINT', async () => { await engine.stop(); process.exit(0); });
} else {
  await engine.stop();
  process.exit(result.status === 'READY' ? 0 : 1);
}
