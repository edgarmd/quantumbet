/**
 * Cross-book validation of the Ivibet mapping (dryRun only — no cupón anywhere).
 *   npx tsx tools/debug/ivibet-validate.ts [eventsPerSport=6]
 *
 * For upcoming events listed by Playdoit, resolves the same picks (many markets × sides × lines) in
 * Playdoit and Ivibet and compares prices. Two books price the same selection within a few percent;
 * a swapped side, a sign error on a handicap or a wrong team in a team total shows up as a large gap.
 */
import { SPORT_IDS } from '../../src/altenar/enums.js';
import { IvibetEngine } from '../../src/books/ivibet/engine.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { parseAnyBet } from '../../src/model/bet.js';
import type { SportKey } from '../../src/model/market.js';
import { createLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';

try { process.loadEnvFile(); } catch { /* env only */ }
const perSport = Number(process.argv[2] ?? 6);
/** Optional event-name filter (e.g. VAL_EVENT=Dinamarca) for a focused run on one match. */
const only = process.env.VAL_EVENT ? new RegExp(process.env.VAL_EVENT, 'i') : undefined;
type Pick = { kind: string; period?: string; side: string; line?: number; team?: 'home' | 'away' };
const PICKS: Partial<Record<SportKey, Pick[]>> = {
  soccer: [
    { kind: 'match_result', side: 'home' }, { kind: 'match_result', side: 'draw' }, { kind: 'match_result', side: 'away' },
    { kind: 'double_chance', side: 'home_or_draw' }, { kind: 'double_chance', side: 'draw_or_away' }, { kind: 'double_chance', side: 'home_or_away' },
    { kind: 'draw_no_bet', side: 'home' }, { kind: 'draw_no_bet', side: 'away' },
    { kind: 'total', side: 'over', line: 2.5 }, { kind: 'total', side: 'under', line: 2.5 }, { kind: 'total', side: 'over', line: 1.5 },
    { kind: 'btts', side: 'yes' }, { kind: 'btts', side: 'no' },
    { kind: 'handicap', side: 'home', line: -0.5 }, { kind: 'handicap', side: 'away', line: 0.5 }, { kind: 'handicap', side: 'home', line: 1 }, { kind: 'handicap', side: 'away', line: -1 },
    { kind: 'team_total', team: 'home', side: 'over', line: 0.5 }, { kind: 'team_total', team: 'away', side: 'over', line: 0.5 }, { kind: 'team_total', team: 'home', side: 'over', line: 1.5 },
    { kind: 'match_result', period: 'first_half', side: 'home' }, { kind: 'total', period: 'first_half', side: 'over', line: 0.5 }, { kind: 'total', period: 'first_half', side: 'under', line: 1.5 },
    { kind: 'team_total', team: 'away', side: 'over', line: 1.5 }, { kind: 'team_total', team: 'home', side: 'under', line: 1.5 },
    { kind: 'corners_total', side: 'over', line: 9.5 }, { kind: 'cards_total', side: 'over', line: 4.5 },
    { kind: 'odd_even', side: 'odd' }, { kind: 'btts', period: 'first_half', side: 'no' }, { kind: 'double_chance', period: 'first_half', side: 'home_or_draw' },
  ],
  basketball: [{ kind: 'moneyline', side: 'home' }, { kind: 'moneyline', side: 'away' }],
  tennis: [{ kind: 'moneyline', side: 'home' }, { kind: 'moneyline', side: 'away' }],
  baseball: [{ kind: 'moneyline', side: 'home' }, { kind: 'moneyline', side: 'away' }],
};

const log = createLogger({ level: 'error', dir: null });
const playdoit = new PlaydoitEngine(loadConfig(), { logger: log, metrics: new MetricsSink(null) });
await playdoit.start({ browser: false, index: true });
const ivibet = new IvibetEngine({ refreshMs: 0, detailsTtlMs: 120_000 }, createLogger({ level: 'info', dir: null }));

const rows: Array<{ sport: string; event: string; pick: string; pd?: number; iv?: number; ratio?: number; flag: string }> = [];
for (const [sport, basePicks] of Object.entries(PICKS) as Array<[SportKey, Pick[]]>) {
  let picks = basePicks;
  const now = Date.now();
  const evs = playdoit.index.bySport(SPORT_IDS[sport]).filter((e) => !e.isLive && !e.isEsport && e.startMs > now + 10 * 60_000 && e.startMs < now + 30 * 3600_000).sort((a, b) => a.startMs - b.startMs);
  let used = 0;
  for (const ev of evs) {
    if (used >= perSport) break;
    if (only && !only.test(ev.name)) continue;
    // only events Ivibet also lists: probe with the first pick
    const mk = (p: Pick, i: number) => parseAnyBet({ version: 2, requestId: `val-${ev.id}-${i}`, type: 'single', legs: [{ sport, event: { home: ev.home.name, away: ev.away.name }, market: { kind: p.kind, period: p.period ?? 'full_game', ...(p.team ? { team: p.team } : {}) }, selection: { side: p.side, ...(p.line !== undefined ? { line: p.line } : {}) } }] });
    // line markets: use Playdoit's main line of this event (list payload), so both books are asked the same line
    const mainLine = (typeId: number) => {
      const m = ev.markets.find((x) => x.typeId === typeId && x.sv !== undefined);
      const v = m ? Number(String(m.sv).split('|')[0]) : NaN;
      return Number.isFinite(v) ? v : undefined;
    };
    const LINE_TYPES: Partial<Record<SportKey, { total: number; hcp: number }>> = { basketball: { total: 225, hcp: 223 }, tennis: { total: 189, hcp: 187 }, baseball: { total: 258, hcp: 256 } };
    const lt = LINE_TYPES[sport];
    if (lt) {
      const t = mainLine(lt.total);
      const h = mainLine(lt.hcp);
      picks = [...PICKS[sport]!, ...(t !== undefined ? [{ kind: 'total', side: 'over', line: t }, { kind: 'total', side: 'under', line: t }] : []), ...(h !== undefined ? [{ kind: 'handicap', side: 'home', line: h }, { kind: 'handicap', side: 'away', line: -h }] : [])];
    }
    const probe = await ivibet.prepareBet(mk(picks[0]!, 0), { dryRun: true });
    if (!probe.legs[0]?.event) continue;
    used++;
    for (const [i, p] of picks.entries()) {
      const bet = mk(p, i);
      const [a, b] = await Promise.all([playdoit.prepareBet(bet, { dryRun: true }), ivibet.prepareBet(bet, { dryRun: true })]);
      const pd = a.legs[0]?.resolved?.selection.priceDecimal;
      const iv = b.status === 'READY' ? b.legs[0]?.resolved?.selection.priceDecimal : undefined;
      const ratio = pd && iv ? iv / pd : undefined;
      // implied-probability gap: robust for long prices too
      const gap = pd && iv ? Math.abs(1 / pd - 1 / iv) : undefined;
      const flag = gap === undefined ? (pd ? (iv ? '' : `solo Playdoit (${b.legs[0]?.status} ${b.legs[0]?.error?.message?.slice(0, 60) ?? ''})`) : iv ? 'solo Ivibet' : 'ninguna') : gap > 0.08 ? '⚠ REVISAR' : '';
      rows.push({ sport, event: ev.name, pick: `${p.period && p.period !== 'full_game' ? `${p.period} ` : ''}${p.kind}${p.team ? `(${p.team})` : ''} ${p.side}${p.line !== undefined ? ` ${p.line}` : ''}`, pd, iv, ratio, flag });
    }
  }
}
for (const r of rows) console.log(`${r.flag.startsWith('⚠') ? '⚠' : ' '} ${r.sport.padEnd(10)} ${r.event.slice(0, 34).padEnd(34)} ${r.pick.padEnd(34)} pd ${r.pd?.toFixed(2) ?? '  — '}  iv ${r.iv?.toFixed(2) ?? '  — '}  ${r.ratio ? `${((r.ratio - 1) * 100).toFixed(1)}%` : ''}  ${r.flag}`);
const both = rows.filter((r) => r.ratio !== undefined);
const bad = rows.filter((r) => r.flag.startsWith('⚠'));
console.log(`\n${rows.length} comparaciones · en ambas ${both.length} · solo Playdoit ${rows.filter((r) => r.flag.startsWith('solo Playdoit')).length} · solo Ivibet ${rows.filter((r) => r.flag === 'solo Ivibet').length} · ⚠ ${bad.length}`);
if (both.length) {
  const d = both.map((r) => Math.abs(r.ratio! - 1) * 100).sort((x, y) => x - y);
  console.log(`diferencia |iv/pd − 1|: mediana ${d[Math.floor(d.length / 2)]!.toFixed(1)}% · p90 ${d[Math.floor(d.length * 0.9)]!.toFixed(1)}% · máx ${d[d.length - 1]!.toFixed(1)}%`);
}
await playdoit.stop();
await ivibet.stop();
