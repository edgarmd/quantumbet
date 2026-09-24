// Where does the betslip render after warm-up? Dumps every shadow root / container holding BetSlip components.
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-dbg-'));
const engine = new PlaydoitEngine(loadConfig(process.env, { profileDir, logDir: profileDir, index: { ...loadConfig().index, leagues: ['Liga MX'], sportIds: [] } }));
await engine.start();
const ev = engine.index.all().find((e) => e.markets.some((m) => m.typeId === 1) && !e.isLive)!;
await engine.prepare({ version: 1, requestId: 'dbg', sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' }, stake: { amount: 10 } });
const info = await engine.session!.page!.evaluate(`(() => {
  const roots = [];
  const visit = (root, where) => {
    const els = [...root.querySelectorAll('[class*="BetSlip"]')];
    if (els.length) roots.push({ where, count: els.length, containers: [...new Set(els.map((e) => (e.getAttribute('class') || '').split(' ')[0].replace(/-sc-.*/, '')))].slice(0, 14), header: root.querySelector('[class*="BetSlipHeaderContainer"]')?.getAttribute('data-open') ?? null });
    root.querySelectorAll('*').forEach((e) => { if (e.shadowRoot) visit(e.shadowRoot, where + ' > ' + e.tagName + '#' + e.id + '.' + String(e.className).slice(0, 30)); });
  };
  visit(document, 'document');
  return { roots, hosts: [...document.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => e.tagName + '#' + e.id + ' parent=' + (e.parentElement && e.parentElement.id)), slipState: window.__qb.readSlip() };
})()`);
console.log(JSON.stringify(info, null, 1));
await engine.stop();
