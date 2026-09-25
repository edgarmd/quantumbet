// Parlay research: how the Altenar WSDK betslip represents multiples, stakes, combined odds and
// incompatibilities. NEVER clicks the place-bet button; placement endpoints are aborted by SafetyGuard.
// Usage: npx tsx tools/research/parlay_probe.ts [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { AltenarClient } from '../../src/altenar/client.js';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { PAGE_HELPER } from '../../src/browser/page-helper.js';
import { SafetyGuard } from '../../src/browser/safety.js';
import { createLogger } from '../../src/observability/logger.js';

const out = process.argv[2] ?? 'out/parlay';
fs.mkdirSync(out, { recursive: true });
const log = createLogger({ level: 'warn', dir: out });
const api = new AltenarClient();
const report: Record<string, unknown> = {};
const note = (k: string, v: unknown) => { report[k] = v; console.log(`\n## ${k}\n${JSON.stringify(v, null, 1).slice(0, 2500)}`); };

// ── pick data: 3 different soccer events (1X2 home) + same-event combos ─────────
const up = await api.upcoming(66, 100);
const now = Date.now();
const evs = up.events.filter((e) => Date.parse(e.startDate) > now + 2 * 3600_000 && e.marketIds.length >= 3).slice(0, 6);
const mk = new Map((up.markets ?? []).map((m) => [m.id, m]));
const od = new Map((up.odds ?? []).map((o) => [o.id, o]));
const oddOf = (evId: number, typeId: number, oddType: number, sv?: string) => {
  const e = evs.find((x) => x.id === evId)!;
  for (const mid of e.marketIds) {
    const m = mk.get(mid);
    if (!m || m.typeId !== typeId || (sv && m.sv !== sv)) continue;
    const o = m.oddIds.map((i) => od.get(i)).find((x) => x && x.typeId === oddType && x.oddStatus === 0);
    if (o) return o.id;
  }
  return undefined;
};
const legs = evs.slice(0, 3).map((e) => oddOf(e.id, 1, 1)).filter((x): x is number => !!x);
const e0 = evs[0]!;
const sameEvent = [oddOf(e0.id, 1, 1), oddOf(e0.id, 18, 12)].filter((x): x is number => !!x); // home + over (main line)
const sameMarket = [oddOf(e0.id, 1, 1), oddOf(e0.id, 1, 2)].filter((x): x is number => !!x); // home + draw
note('picked', { events: evs.slice(0, 3).map((e) => `${e.id} ${e.name}`), legs, sameEvent, sameMarket });
const payload = await api.eventsByOdds([...new Set([...legs, ...sameEvent, ...sameMarket])]);
const snap = (id: number) => buildSnapshot(payload, id).selection;

// ── browser ───────────────────────────────────────────────────────────────────
const profile = path.join(out, 'profile');
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false, executablePath: process.env.QB_BROWSER_EXECUTABLE, viewport: { width: 1440, height: 900 },
  locale: 'es-MX', timezoneId: 'America/Mexico_City', serviceWorkers: 'block',
});
await ctx.addInitScript({ content: PAGE_HELPER });
const guard = new SafetyGuard(true, log);
await guard.install(ctx);
const page = ctx.pages()[0] ?? (await ctx.newPage());
const events: unknown[] = [];
await page.exposeFunction('__probePush', (e: unknown) => events.push(e));
await page.addInitScript(() => {
  const iv = setInterval(() => {
    const w = (window as any).altenarWSDK;
    if (!w?.subscribe || (window as any).__probeHooked) return;
    (window as any).__probeHooked = true; clearInterval(iv);
    for (const ev of ['onSelectionCountChange', 'onBetTypeChange', 'onBetStakeChange', 'onOddsChangeDataReceived', 'onSelectionToggle']) {
      try { w.subscribe(ev, (d: unknown) => (window as any).__probePush({ ev, t: Date.now(), d: JSON.stringify(d ?? null).slice(0, 400) })); } catch { /* */ }
    }
  }, 5);
});
await page.goto('https://www.playdoit.mx/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => !!(window as any).altenarWSDK?.toggleSelections && !!document.querySelector('#altenar > div')?.shadowRoot, null, { timeout: 45_000 });
await page.waitForTimeout(2500);

const ls = () => page.evaluate(() => {
  const o: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    if (/betSlip$|betStakes|betSlipOptions/.test(k)) { try { o[k.replace(/^WSDK_playdoit2_/, '')] = JSON.parse(localStorage.getItem(k)!).state; } catch { /* */ } }
    if (/betSelections/.test(k)) { try { const s = JSON.parse(localStorage.getItem(k)!).state; o.selections = s.selections.map((x: any) => ({ odd: x.odd.id, name: x.odd.name?.trim(), price: x.odd.price, ev: x.event.id, mkt: x.market.typeId, status: x.status, en: x.isEnabled, banker: x.isBanker })); o.selectionView = s.selectionView; o.betBuilderExplode = s.betBuilderExplode; } catch { /* */ } }
  }
  return o;
});
const DOM_SRC = `
  const sr = document.querySelector('#altenar > div')?.shadowRoot;
  const slip = sr?.querySelector('[class*="BetSlipContainer-"]') ?? sr;
  const q = function (s) { return [...(slip?.querySelectorAll(s) ?? [])].map(function (e) { return (e.textContent ?? '').trim().replace(/\\s+/g, ' '); }).filter(Boolean); };
  return {
    header: q('[class*="BetSlipHeader"]').slice(0, 3),
    tabs: q('[role="tab"], [class*="Tab-"], [class*="BetTypeTab"]').slice(0, 8),
    totals: q('[class*="TotalOdds"], [class*="Total"], [class*="PotentialWin"], [class*="Return"]').slice(0, 10),
    alerts: q('[class*="AlertMessage-"], [class*="Warning"], [class*="Incompatible"]').slice(0, 8),
    boxes: q('[class*="BetSlipSelectionBoxContainer"]').slice(0, 6),
    inputs: [...(slip?.querySelectorAll('input') ?? [])].map(function (i) { return i.placeholder + '=' + i.value; }),
    classes: [...new Set([...(slip?.querySelectorAll('[class]') ?? [])].flatMap(function (e) { return String(e.getAttribute('class')).split(/\\s+/).map(function (k) { const m = k.match(/^([A-Za-z0-9]+)-sc-/); return m ? m[1] : null; }).filter(Boolean); }))].slice(0, 120),
  };`;
const dom = () => page.evaluate((src) => new Function(src)(), DOM_SRC) as Promise<any>;
const W = (fn: string, arg?: unknown) => page.evaluate(([f, a]) => new Function('W', 'a', f)((window as any).altenarWSDK, a), [fn, arg] as const);
const settle = (ms = 700) => page.waitForTimeout(ms);
const clear = async () => { await W('W.set({ clearBetSlip: true })'); await settle(500); };
const expand = () => page.evaluate(() => (window as any).__qb?.expand?.(3000));

// 1) three legs from different events
await clear();
await W('W.toggleSelections({ selections: a, options: {} })', legs.map(snap));
await settle(1200);
note('1_three_legs_ls', await ls());
await expand(); await settle(1500);
note('1_three_legs_dom', await dom());
await page.screenshot({ path: path.join(out, '1_three_legs.png') });

// 2) bet type switching and multiple stake
for (const bt of [1, 2, 0, 1]) {
  await W('W.set({ betSlipType: a })', bt); await settle(600);
  note(`2_betSlipType_${bt}`, { betSlip: (await ls()).betSlip, tabs: (await dom()).tabs, totals: (await dom()).totals });
}
for (const [bt, v] of [[1, 37], [2, 41]] as const) {
  await W('W.set({ betSlipStake: { value: a[1], betType: a[0], index: 0 } })', [bt, v]); await settle(600);
  const s = await ls();
  note(`2_stake_betType_${bt}`, { multiple: s['betStakes.multiple'], single: s['betStakes.single'], system: s['betStakes.system'], inputs: (await dom()).inputs, totals: (await dom()).totals });
}
await page.screenshot({ path: path.join(out, '2_parlay_stake.png') });

// 3) same event, different markets (1X2 home + over)
await clear();
await W('W.toggleSelections({ selections: a, options: {} })', sameEvent.map(snap)); await settle(1500);
note('3_same_event_ls', await ls());
note('3_same_event_dom', await dom());
await page.screenshot({ path: path.join(out, '3_same_event.png') });

// 4) same market (home + draw)
await clear();
await W('W.toggleSelections({ selections: a, options: {} })', sameMarket.map(snap)); await settle(1500);
note('4_same_market_ls', await ls());
note('4_same_market_dom', await dom());
await page.screenshot({ path: path.join(out, '4_same_market.png') });

// 5) one leg of a 3-leg parlay removed via toggle (what happens to type/stake)
await clear();
await W('W.toggleSelections({ selections: a, options: {} })', legs.map(snap)); await settle(800);
await W('W.set({ betSlipType: 1 })'); await W('W.set({ betSlipStake: { value: 25, betType: 1, index: 0 } })'); await settle(500);
await W('W.toggleSelections({ selections: a, options: {} })', snap(legs[1]!)); await settle(800);
note('5_after_removing_one_leg', { ls: await ls(), dom: (await dom()).totals });

// 6) set({oddIds}) with several ids at once
await clear();
await W('W.set({ oddIds: a, clearBetSlip: true })', legs); await settle(1500);
note('6_set_oddIds_multi', { ls: await ls(), dom: (await dom()).totals });

note('events', events.slice(-40));
note('placementBlocked', { blocked: guard.blocked, urls: guard.blockedUrls });
await clear();
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
await ctx.close();
