// Prepare a real 3-leg parlay (no login, placement blocked) and dump where the totals render.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { createLogger } from '../../src/observability/logger.js';

const engine = new PlaydoitEngine(loadConfig(process.env, { profileDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qb-dbg-')), logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qb-dbgl-')) }), { logger: createLogger({ level: 'warn', dir: null }) });
await engine.start();
const evs = engine.index.bySport(66).filter((e) => !e.isLive && !e.partial && e.startMs > Date.now() + 7200_000 && e.markets.some((m) => m.typeId === 1)).slice(0, 3);
const r = await engine.prepareBet({ version: 2, requestId: 'dbg', type: 'parlay', stake: { amount: 30 }, legs: evs.map((e) => ({ sport: 'soccer', event: { home: e.home.name, away: e.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' } })) });
console.log(r.status, r.betslip?.betType, r.betslip?.stake, JSON.stringify(r.betslip?.totals));
for (const ms of [100, 300, 700, 1500, 3000]) {
  await new Promise((res) => setTimeout(res, ms));
  const st = await engine.session!.page!.evaluate(() => (window as any).__qb.readSlip());
  console.log(`+${ms}ms betType=${st.betType} mult=${st.multipleStake} totals=${JSON.stringify(st.totals)} input=${st.inputValue} tabs? header=${st.headerText}`);
}
const out = await engine.session!.page!.evaluate(new Function(`
  const host = document.getElementById('altenar'); let sr = null; for (const c of host.children) if (c.shadowRoot) sr = c.shadowRoot;
  const els = [...sr.querySelectorAll('[class*="Totals"], [class*="TotalWin"]')];
  return els.slice(0, 12).map((e) => { let p = e, chain = []; for (let i = 0; i < 6 && p; i++) { chain.push(String(p.getAttribute && p.getAttribute('class') || p.nodeName).split(' ')[0].slice(0, 40)); p = p.parentElement; } return { cls: String(e.getAttribute('class')).split(' ')[0], text: (e.textContent || '').trim().slice(0, 60), chain: chain.join(' < ') }; });
`) as () => unknown);
console.log(JSON.stringify(out, null, 1));
const slipCls = await engine.session!.page!.evaluate(new Function(`const host = document.getElementById('altenar'); let sr = null; for (const c of host.children) if (c.shadowRoot) sr = c.shadowRoot; const s = sr.querySelector('[class*="BetSlipContainer-"]'); return s ? String(s.getAttribute('class')).slice(0, 120) : null;`) as () => unknown);
console.log('slip container:', slipCls);
await engine.clearBetslip();
await engine.stop();
process.exit(0);
