// Flow research: deep-link to an event, add a selection through the WSDK public API,
// set stake, compare with a UI click. NEVER clicks the place-bet button.
// usage: node flow.mjs <eventId> <outdir>
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [eventId = '17641964', out = 'out/flow'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const Q = 'culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const API = 'https://sb2frontend-altenar2.biahosted.com/api/';

const t0 = Date.now();
const timeline = [];
const mark = (label, extra = {}) => { const e = { t: Date.now() - t0, label, ...extra }; timeline.push(e); console.log(String(e.t).padStart(6), label, Object.keys(extra).length ? JSON.stringify(extra).slice(0, 200) : ''); };
const net = [];

// --- resolve ids straight from the public API (no browser needed) ---
const ev = await (await fetch(`${API}widget/GetEventDetails?${Q}&eventId=${eventId}`)).json();
mark('api:GetEventDetails done', { markets: ev.markets.length, odds: ev.odds.length });
const oddsById = new Map(ev.odds.map((o) => [o.id, o]));
const m1x2 = ev.markets.find((m) => m.typeId === 1);
const flat = (ids) => ids.flatMap((r) => (Array.isArray(r) ? r : [r]));
const [homeId, drawId, awayId] = flat(m1x2.desktopOddIds);
const mTotal = ev.markets.find((m) => m.typeId === 18);
const over25 = flat(mTotal.desktopOddIds).map((id) => oddsById.get(id)).find((o) => o && /2\.5/.test(o.name) && o.typeId === 12);
mark('resolved', { home: oddsById.get(homeId), away: oddsById.get(awayId), over25 });

const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
const page = await context.newPage();
page.on('request', (r) => {
  if (!/biahosted\.com|playdoit\.mx\/api/.test(r.url()) || ['image', 'script', 'stylesheet', 'font'].includes(r.resourceType())) return;
  net.push({ t: Date.now() - t0, ev: 'req', method: r.method(), url: r.url(), post: r.postData()?.slice(0, 3000) });
});
page.on('response', async (r) => {
  if (!/biahosted\.com|playdoit\.mx\/api/.test(r.url()) || ['image', 'script', 'stylesheet', 'font'].includes(r.request().resourceType())) return;
  const e = { t: Date.now() - t0, ev: 'res', status: r.status(), url: r.url() };
  try { if (/json/.test(r.headers()['content-type'] || '')) { const b = await r.text(); e.size = b.length; if (b.length < 60000) e.body = b; } } catch {}
  net.push(e);
});
page.on('websocket', (ws) => { net.push({ t: Date.now() - t0, ev: 'ws-open', url: ws.url() }); ws.on('framereceived', (f) => net.push({ t: Date.now() - t0, ev: 'ws-in', url: ws.url(), data: String(f.payload).slice(0, 2000) })); ws.on('framesent', (f) => net.push({ t: Date.now() - t0, ev: 'ws-out', url: ws.url(), data: String(f.payload).slice(0, 2000) })); });

const shadow = (fn, arg) => page.evaluate(([src, a]) => { const sr = document.querySelector('#altenar > div')?.shadowRoot; if (!sr) return null; return new Function('sr', 'a', src)(sr, a); }, [fn, arg]);
const waitShadow = async (fn, arg, label, timeout = 20000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) { const v = await shadow(fn, arg).catch(() => null); if (v) { mark(label, { waited: Date.now() - s, v: typeof v === 'object' ? v : String(v).slice(0, 120) }); return v; } await page.waitForTimeout(25); }
  mark(label + ' TIMEOUT'); return null;
};
const displayNames = () => shadow(`const c={}; sr.querySelectorAll('[class]').forEach(e=>String(e.getAttribute('class')).split(/\\s+/).forEach(k=>{const m=k.match(/^([A-Za-z0-9]+)-sc-/); if(m) c[m[1]]=(c[m[1]]||0)+1})); return c;`);

// --- 1. deep link to event ---
mark('goto event deep-link');
await page.goto(`https://www.playdoit.mx/#page=event&eventId=${eventId}&sportId=66`, { waitUntil: 'domcontentloaded' });
mark('domcontentloaded');
await page.waitForFunction(() => !!document.querySelector('#altenar > div')?.shadowRoot, null, { timeout: 30000 });
mark('shadow root attached');
await waitShadow(`return sr.querySelector('[class*="EventDetailsMarketBox"]') ? 'markets rendered' : null`, null, 'event markets rendered', 30000);
await page.evaluate(() => { window.__qbEvents = []; for (const ev of ['onSelectionCountChange', 'onSelectionToggle', 'onBetStakeChange', 'onOddsChangeDataReceived', 'onUserTokenExpiration', 'onConnectionError', 'onBetPlacement', 'onBetPlacementError', 'onRouteChange', 'onWidgetReady', 'onSportsbookReady', 'onBetTypeChange']) { try { window.altenarWSDK.subscribe(ev, (d) => window.__qbEvents.push({ t: Date.now(), ev, d: JSON.parse(JSON.stringify(d ?? null)) })); } catch (e) { window.__qbEvents.push({ ev, err: String(e) }); } } });
fs.writeFileSync(path.join(out, 'displaynames_event.json'), JSON.stringify(await displayNames(), null, 1));
fs.writeFileSync(path.join(out, 'shadow_event.html'), await shadow('return sr.innerHTML'));
await page.screenshot({ path: path.join(out, '1_event.png') });

// --- 2. add selection via WSDK public API ---
const betslipHas = `const txt=[...sr.querySelectorAll('[class*="BetSlip"],[class*="Betslip"],[class*="betslip"]')].map(e=>e.textContent).join(' '); return txt.includes(a) ? txt.slice(0,300) : null;`;
mark('WSDK.set({oddIds}) start', { oddId: homeId });
await page.evaluate((id) => window.altenarWSDK.set({ oddIds: [id], clearBetSlip: true }), homeId);
await waitShadow(betslipHas, oddsById.get(homeId).name, 'betslip shows home selection');
await page.waitForTimeout(800);
fs.writeFileSync(path.join(out, 'displaynames_betslip.json'), JSON.stringify(await displayNames(), null, 1));
fs.writeFileSync(path.join(out, 'shadow_betslip.html'), await shadow('return sr.innerHTML'));
fs.writeFileSync(path.join(out, 'localstorage_1.json'), JSON.stringify(await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /playdoit2|bet|slip|wsdk/i.test(k)).map((k) => [k, localStorage.getItem(k)?.slice(0, 5000)]))), null, 1));
await page.screenshot({ path: path.join(out, '2_betslip_api.png') });

// --- 3. stake via WSDK public API ---
mark('WSDK.set({betSlipStake}) start');
await page.evaluate(() => window.altenarWSDK.set({ betSlipStake: 10 }));
await waitShadow(`const i=[...sr.querySelectorAll('input')].map(x=>x.value).filter(Boolean); return i.some(v=>/^10(\\.0+)?$/.test(v.replace(/[^0-9.]/g,''))) ? i : null`, null, 'stake input shows 10', 5000);
await page.waitForTimeout(500);
fs.writeFileSync(path.join(out, 'shadow_betslip_stake.html'), await shadow('return sr.innerHTML'));
fs.writeFileSync(path.join(out, 'localstorage_2.json'), JSON.stringify(await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /playdoit2|bet|slip|wsdk/i.test(k)).map((k) => [k, localStorage.getItem(k)?.slice(0, 5000)]))), null, 1));
await page.screenshot({ path: path.join(out, '3_stake.png') });

// --- 4. replace selection (over 2.5) with clearBetSlip ---
if (over25) {
  mark('WSDK.set replace with over2.5', { oddId: over25.id });
  await page.evaluate((id) => window.altenarWSDK.set({ oddIds: [id], clearBetSlip: true }), over25.id);
  await waitShadow(betslipHas, over25.name, 'betslip shows over2.5');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, '4_replace.png') });
}

// --- 5. clear, then UI click path for comparison ---
await page.evaluate(() => window.altenarWSDK.set({ clearBetSlip: true }));
await waitShadow(`const txt=[...sr.querySelectorAll('[class*="BetSlip"]')].map(e=>e.textContent).join(' '); return !txt.includes(a) ? 'cleared' : null`, over25?.name ?? '§', 'betslip cleared');
const awayName = oddsById.get(awayId).name;
mark('UI click start', { awayName });
const clicked = await shadow(`const cand=[...sr.querySelectorAll('[class*="EventDetailsMarketBox"] *')].filter(e=>e.children.length<=3 && e.textContent.trim().startsWith(a) && /\\d/.test(e.textContent)); const el=cand[0]; if(!el) return null; const btn=el.closest('button,[role=button],[class*="Odd"]')||el; btn.click(); return (btn.getAttribute('class')||'').slice(0,200);`, awayName);
mark('UI clicked', { clicked });
await waitShadow(betslipHas, awayName, 'betslip shows away via UI');
await page.screenshot({ path: path.join(out, '5_ui_click.png') });

// --- 6. hash deep-link with oddIds on an already-loaded page ---
await page.evaluate(() => window.altenarWSDK.set({ clearBetSlip: true }));
await page.waitForTimeout(500);
mark('hash oddIds start');
await page.evaluate(([e, id]) => { location.hash = `#page=event&eventId=${e}&sportId=66&oddIds=${id}`; }, [eventId, drawId]);
await waitShadow(betslipHas, oddsById.get(drawId).name, 'betslip shows draw via hash', 8000);
await page.screenshot({ path: path.join(out, '6_hash.png') });

fs.writeFileSync(path.join(out, 'wsdk_events.json'), JSON.stringify(await page.evaluate(() => window.__qbEvents), null, 1));
await page.evaluate(() => window.altenarWSDK.set({ clearBetSlip: true }));
fs.writeFileSync(path.join(out, 'timeline.json'), JSON.stringify(timeline, null, 1));
fs.writeFileSync(path.join(out, 'net.json'), JSON.stringify(net, null, 1));
await browser.close();
mark('done');
