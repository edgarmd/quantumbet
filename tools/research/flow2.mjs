// Flow research #2: real render, expanded betslip DOM, stake behaviour, UI click timing.
// NEVER clicks the place-bet button.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [eventId = '17641964', out = 'out/flow2'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const Q = 'culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const API = 'https://sb2frontend-altenar2.biahosted.com/api/';
const t0 = Date.now();
const timeline = [];
const mark = (label, extra = {}) => { const e = { t: Date.now() - t0, label, ...extra }; timeline.push(e); console.log(String(e.t).padStart(6), label, Object.keys(extra).length ? JSON.stringify(extra).slice(0, 220) : ''); };
const net = [];

const ev = await (await fetch(`${API}widget/GetEventDetails?${Q}&eventId=${eventId}`)).json();
const oddsById = new Map(ev.odds.map((o) => [o.id, o]));
const flat = (ids) => ids.flatMap((r) => (Array.isArray(r) ? r : [r]));
const m1x2 = ev.markets.find((m) => m.typeId === 1);
const [homeId, drawId, awayId] = flat(m1x2.desktopOddIds);

const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
const page = await context.newPage();
page.on('request', (r) => { if (/biahosted\.com\/api|playdoit\.mx\/api/.test(r.url())) net.push({ t: Date.now() - t0, ev: 'req', method: r.method(), url: r.url(), post: r.postData()?.slice(0, 3000) }); });
page.on('response', async (r) => { if (!/biahosted\.com\/api|playdoit\.mx\/api/.test(r.url())) return; const e = { t: Date.now() - t0, ev: 'res', status: r.status(), url: r.url() }; try { const b = await r.text(); e.size = b.length; if (b.length < 20000) e.body = b; } catch {} net.push(e); });
page.on('websocket', (ws) => { net.push({ t: Date.now() - t0, ev: 'ws-open', url: ws.url() }); ws.on('framereceived', (f) => net.push({ t: Date.now() - t0, ev: 'ws-in', url: ws.url(), len: f.payload.length, data: Buffer.from(f.payload).toString('latin1').replace(/[^\x20-\x7e]/g, '.').slice(0, 1500) })); ws.on('framesent', (f) => net.push({ t: Date.now() - t0, ev: 'ws-out', url: ws.url(), len: f.payload.length, data: Buffer.from(f.payload).toString('latin1').replace(/[^\x20-\x7e]/g, '.').slice(0, 800) })); });

const shadow = (src, a) => page.evaluate(([s, arg]) => { const sr = document.querySelector('#altenar > div')?.shadowRoot; if (!sr) return null; return new Function('sr', 'a', s)(sr, arg); }, [src, a]);
const waitFor = async (src, a, label, timeout = 20000) => { const s = Date.now(); while (Date.now() - s < timeout) { const v = await shadow(src, a).catch(() => null); if (v) { mark(label, { waited: Date.now() - s, v }); return v; } await page.waitForTimeout(20); } mark(label + ' TIMEOUT'); return null; };
const displayNames = () => shadow(`const c={}; sr.querySelectorAll('[class]').forEach(e=>String(e.getAttribute('class')).split(/\\s+/).forEach(k=>{const m=k.match(/^([A-Za-z0-9]+)-sc-/); if(m) c[m[1]]=(c[m[1]]||0)+1})); return c;`);
const snap = async (name) => {
  fs.writeFileSync(path.join(out, `${name}.displaynames.json`), JSON.stringify(await displayNames(), null, 1));
  fs.writeFileSync(path.join(out, `${name}.shadow.html`), await shadow('return sr.innerHTML'));
  try { fs.writeFileSync(path.join(out, `${name}.aria.yml`), await page.locator('#altenar').ariaSnapshot()); } catch (e) { console.error('aria', e.message.split('\n')[0]); }
  await page.screenshot({ path: path.join(out, `${name}.png`) });
};
await page.exposeFunction('__qbPush', (e) => { e.t = Date.now() - t0; timeline.push({ t: e.t, label: 'wsdk:' + e.ev, d: JSON.stringify(e.d)?.slice(0, 300) }); });
await page.addInitScript(() => {
  const hook = () => { const w = window.altenarWSDK; if (!w || !w.subscribe || window.__qbHooked) return false; window.__qbHooked = true; for (const ev of ['onSelectionCountChange', 'onBetStakeChange', 'onOddsChangeDataReceived', 'onUserTokenExpiration', 'onConnectionError', 'onBetPlacement', 'onBetPlacementError', 'onSportsbookReady', 'onBetTypeChange', 'onInsufficientBalance', 'onSignInButtonClick', 'onPopupToggle']) { try { w.subscribe(ev, (d) => window.__qbPush({ ev, d: d ?? null })); } catch {} } return true; };
  const iv = setInterval(() => { if (hook()) clearInterval(iv); }, 5);
});

// 1. cold deep-link to event
mark('goto');
await page.goto(`https://www.playdoit.mx/#page=event&eventId=${eventId}&sportId=66`, { waitUntil: 'domcontentloaded' });
mark('domcontentloaded');
const readySrc = `const skel=sr.querySelectorAll('[class*="EventDetailsMarketBoxSkeleton"],[class*="OddBoxSkeleton"]').length; const box=sr.querySelectorAll('[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])').length; return (box>0 && skel===0) ? {box} : null;`;
await waitFor(readySrc, null, 'event markets fully rendered (no skeletons)', 30000);
await page.waitForTimeout(300);
await snap('a_event');

// 2. UI click on away odd in 1X2 (find leaf containing exact name + a sibling price)
const awayName = oddsById.get(awayId).name;
const findOdd = `const boxes=[...sr.querySelectorAll('[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])')]; const box=boxes.find(b=>b.textContent.includes(a.market)); if(!box) return null; const leaves=[...box.querySelectorAll('*')].filter(e=>e.children.length===0 && e.textContent.trim()===a.name); if(!leaves.length) return null; let el=leaves[0]; for(let i=0;i<6 && el;i++){ const c=el.getAttribute('class')||''; if(/Odd|Button|Selection/.test(c) || el.tagName==='BUTTON') break; el=el.parentElement; } return el ? {cls:(el.getAttribute('class')||'').slice(0,200), tag:el.tagName, html:el.outerHTML.replace(/<svg.*?<\\/svg>/gs,'<svg/>').slice(0,1500)} : null;`;
const oddEl = await shadow(findOdd, { market: m1x2.name, name: awayName });
fs.writeFileSync(path.join(out, 'odd_button.json'), JSON.stringify(oddEl, null, 1));
mark('odd element found', { cls: oddEl?.cls, tag: oddEl?.tag });
if (oddEl) {
  const selector = '.' + oddEl.cls.split(/\s+/)[0];
  mark('UI click start');
  await shadow(`const boxes=[...sr.querySelectorAll('[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])')]; const box=boxes.find(b=>b.textContent.includes(a.market)); const el=[...box.querySelectorAll(a.sel)].find(e=>e.textContent.includes(a.name)); el.click(); return true;`, { market: m1x2.name, name: awayName, sel: selector });
  await waitFor(`return sr.querySelector('[class*="BetSlipSelectionCount"]')?.textContent?.trim()==='1' ? 'count=1' : null`, null, 'UI click -> betslip count 1', 8000);
  await page.waitForTimeout(400);
  await snap('b_after_ui_click');
}

// 3. expand betslip
mark('expand betslip');
await shadow(`const h=sr.querySelector('[class*="BetSlipHeaderContainer"]'); if(!h) return null; h.click(); return true;`);
await waitFor(`return sr.querySelector('input') && sr.querySelector('[class*="BetSlip"] input, [class*="Stake"] input') ? 'stake input present' : null`, null, 'betslip expanded (stake input present)', 8000);
await page.waitForTimeout(600);
await snap('c_betslip_open');

// 4. replace selection through API while betslip is open
mark('API set oddIds (home) clearBetSlip');
await page.evaluate((id) => window.altenarWSDK.set({ oddIds: [id], clearBetSlip: true }), homeId);
await waitFor(`const t=[...sr.querySelectorAll('[class*="BetSlip"]')].map(e=>e.textContent).join(' '); return t.includes(a) ? 'home in slip' : null`, oddsById.get(homeId).name, 'API -> home visible in open betslip', 8000);

// 5. stake via API
mark('API set betSlipStake=10');
await page.evaluate(() => window.altenarWSDK.set({ betSlipStake: 10 }));
await waitFor(`const v=[...sr.querySelectorAll('input')].map(i=>i.value); return v.some(x=>parseFloat(String(x).replace(/[^0-9.]/g,''))===10) ? v : null`, null, 'stake=10 visible', 4000);
await page.waitForTimeout(500);
await snap('d_stake_api');

// 6. stake via typing into input (UI path)
const stakeSel = await shadow(`const i=[...sr.querySelectorAll('input')].find(x=>x.closest('[class*="Stake"]')||x.inputMode==='decimal'||x.type==='text'); return i ? {cls:i.getAttribute('class'), ph:i.placeholder, type:i.type, mode:i.inputMode, val:i.value, parent:(i.parentElement.getAttribute('class')||'').slice(0,150)} : null`);
mark('stake input', stakeSel);
if (stakeSel) {
  const loc = page.locator('#altenar input.' + stakeSel.cls.split(/\s+/)[0]).first();
  mark('UI fill stake 25 start');
  await loc.click();
  await loc.fill('25');
  await waitFor(`return [...sr.querySelectorAll('input')].some(i=>i.value.replace(/[^0-9.]/g,'')==='25') ? 'ok' : null`, null, 'UI stake=25 visible', 3000);
  await page.waitForTimeout(700);
  await snap('e_stake_ui');
}

// 7. two selections (parlay) then back to single
mark('API add away (no clear) -> 2 selections');
await page.evaluate((id) => window.altenarWSDK.set({ oddIds: [id] }), drawId);
await waitFor(`return sr.querySelector('[class*="BetSlipSelectionCount"]')?.textContent?.trim()==='2' ? 'count=2' : null`, null, 'count=2', 6000);
await page.waitForTimeout(500);
await snap('f_two_selections');

fs.writeFileSync(path.join(out, 'localstorage.json'), JSON.stringify(await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)?.slice(0, 6000)]))), null, 1));
await page.evaluate(() => window.altenarWSDK.set({ clearBetSlip: true }));
await page.waitForTimeout(300);
fs.writeFileSync(path.join(out, 'timeline.json'), JSON.stringify(timeline, null, 1));
fs.writeFileSync(path.join(out, 'net.json'), JSON.stringify(net, null, 1));
await browser.close();
mark('done');
