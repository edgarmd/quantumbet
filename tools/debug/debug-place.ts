import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-dbg-'));
const engine = new PlaydoitEngine(loadConfig(process.env, { profileDir, logDir: profileDir, index: { ...loadConfig().index, leagues: ['Liga MX'], sportIds: [] } }));
await engine.start();
const ev = engine.index.all().find((e) => e.markets.some((m) => m.typeId === 1) && !e.isLive)!;
const r = await engine.prepare({ version: 1, requestId: 'dbg', sport: 'soccer', event: { home: ev.home.name, away: ev.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' }, stake: { amount: 10 } });
const page = engine.session!.page!;
const info = await page.evaluate(() => {
  const sr = (window as any).__qb.sr();
  return {
    place: [...sr.querySelectorAll('[class*="PlaceBetButton"]')].map((e: any) => ({ cls: e.getAttribute('class').slice(0, 90), text: e.textContent.trim().slice(0, 80), tag: e.tagName })),
    inputs: [...sr.querySelectorAll('input')].map((e: any) => ({ ph: e.placeholder, v: e.value, cls: (e.getAttribute('class') || '').slice(0, 60) })),
    state: (window as any).__qb.readSlip(),
  };
});
console.log(JSON.stringify({ status: r.status, view: r.betslip, info }, null, 1).slice(0, 4000));
await engine.stop();
