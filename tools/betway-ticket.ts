/**
 * Live DRAFT ticket search on Betway México (read-only, no login, nothing is placed or added anywhere).
 *
 *   npx tsx tools/betway-ticket.ts --home Puebla --away Leon --market total --side over --line 2.5
 *   npx tsx tools/betway-ticket.ts --sport basketball --home "Indiana Pacers" --away "Minnesota Timberwolves" --market moneyline --side home
 *   npx tsx tools/betway-ticket.ts examples/bet-soccer-total.json
 *
 * Also: --period first_half|second_half|… · --value "2-1" (correct score) | home/draw (ht_ft) | away&yes (result_btts) | over&yes (total_btts).
 * Flags: --sport soccer|basketball|tennis|baseball|american_football (default soccer) · --home/--away · --market total|moneyline|
 * match_result|double_chance|btts|handicap · --side over|under|home|away|draw|yes|no|home_or_draw|home_or_away|
 * draw_or_away · --line N · --team NAME (moneyline/handicap) · --league TEXT (index only leagues whose name contains
 * TEXT: seconds instead of minutes) · --json (raw result).
 */
import fs from 'node:fs';
import { decimalToAmericanDisplay, formatAmerican } from '../src/altenar/odds.js';
import { betwayInfoOf, BetwayEngine } from '../src/books/betway/engine.js';
import { parseAnyBet } from '../src/model/bet.js';
import { createLogger } from '../src/observability/logger.js';

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a) => a.endsWith('.json') && !a.startsWith('--'));

let bet: unknown;
if (file) bet = JSON.parse(fs.readFileSync(file, 'utf8'));
else {
  const sport = flag('sport') ?? 'soccer';
  const market = flag('market') ?? 'total';
  const side = flag('side') ?? 'over';
  const line = flag('line');
  const team = flag('team');
  const period = flag('period');
  const value = flag('value');
  if (!flag('home') || !flag('away')) { console.error('uso: --home X --away Y [--sport] [--market] [--side] [--line] (ver cabecera del archivo)'); process.exit(2); }
  bet = {
    version: 1, requestId: `betway-demo-${Date.now()}`, sport,
    event: { home: flag('home'), away: flag('away') },
    market: { kind: market, ...(period ? { period } : {}) },
    selection: { side: value ? 'yes' : side, ...(line !== undefined ? { line: Number(line) } : {}), ...(team ? { team } : {}), ...(value ? { value } : {}) },
    odds: { format: 'decimal', value: Number(flag('odds') ?? 1.85) },
    stake: { amount: 10 },
  };
}

// the simple v1 input drops selection.value: inject it into the parsed bet (value markets: score, ht_ft, result_btts…)
if (flag('value')) { const parsed = parseAnyBet(bet); parsed.legs[0]!.selection.value = flag('value'); bet = parsed; }

const sport = (bet as { sport: 'soccer' | 'basketball' | 'tennis' | 'baseball' }).sport;
const log = createLogger({ level: 'warn' });
const leagueText = flag('league')?.toLowerCase();
const engine = new BetwayEngine({ warmSports: [], refreshMs: 0, ...(leagueText ? { leagueFilter: (g) => g.GroupName.toLowerCase().includes(leagueText) || g.GroupCName.includes(leagueText) } : {}) }, log);
const t0 = Date.now();
process.stderr.write(`Indexando ${sport} en Betway México (solo lectura)… `);
await engine.ensure(sport);
process.stderr.write(`listo en ${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
const r = await engine.prepareBet(bet, { dryRun: true });
if (args.includes('--json')) console.log(JSON.stringify(r, null, 1));
else {
  console.log(`\nBORRADOR Betway · estado: ${r.status}`);
  const info = betwayInfoOf(r);
  r.legs.forEach((l, i) => {
    if (l.status !== 'RESOLVED' || !l.resolved) { console.log(`  ✗ pierna ${i + 1}: ${l.status} — ${l.error?.message ?? ''}`); return; }
    const x = l.resolved;
    console.log(`  ✓ ${x.event.name} · ${x.event.league} · ${x.event.startTime}`);
    console.log(`    mercado: ${x.market.name}${x.market.line !== undefined ? ` (línea ${x.market.line})` : ''}`);
    console.log(`    selección: ${x.selection.name} @ ${x.selection.priceDecimal} (${formatAmerican(decimalToAmericanDisplay(x.selection.priceDecimal))})`);
    const ref = info[i]?.ref;
    if (ref) console.log(`    ref Betway: evento ${ref.eventId} · mercado ${ref.marketId} · cuota (outcome) ${ref.outcomeId} · ${ref.marketCName}`);
    if (info[i]?.url) console.log(`    abrir en Betway: ${info[i]!.url}`);
  });
  if (r.combined) console.log(`  combinada: @ ${r.combined.priceDecimal ?? ''}`);
  console.log('\n(Modo borrador: nada se colocó ni se agregó a ningún cupón; la apuesta la haces tú en Betway.)');
}
await engine.stop();
process.exit(0);
