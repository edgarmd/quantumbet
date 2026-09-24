// Compare: set({oddIds}) (1 network call in page) vs toggleSelections(prebuilt selection) (0 calls).
import { chromium } from 'playwright';
const API = 'https://sb2frontend-altenar2.biahosted.com/api/';
const Q = 'culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const champ = await (await fetch(`${API}widget/GetEventsByChamp?${Q}&champIds=10009`)).json();

// Build selection objects exactly like the widget's own builder does from normalized data.
function buildSelection(d, oddId) {
  const odd = d.odds.find((o) => o.id === oddId);
  const market = d.markets.find((m) => m.oddIds.includes(oddId));
  const event = d.events.find((e) => e.marketIds.includes(market.id));
  const championship = d.champs.find((c) => c.id === event.champId);
  const category = d.categories.find((c) => c.id === event.catId);
  const sport = d.sports.find((s) => s.id === event.sportId);
  const competitors = event.competitorIds.map((id) => d.competitors.find((c) => c.id === id));
  return { odd, market, event, championship, category, sport, competitors, widgetInfo: { widget: 30, page: null, tabIndex: null, tipsterId: null, suggestionType: null } };
}
const ev = champ.events[1];
const m1 = champ.markets.find((m) => ev.marketIds.includes(m.id) && m.typeId === 1);
const [h, d, a] = m1.oddIds;

const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME_PATH });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-MX' })).newPage();
let calls = 0;
page.on('request', (r) => { if (/GetEventsByOdds/.test(r.url())) calls++; });
await page.goto('https://www.playdoit.mx/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.altenarWSDK && window.__WSDK_LOADED__ !== undefined && document.querySelector('#altenar > div')?.shadowRoot?.querySelector('[class*="BetSlip"]'), null, { timeout: 30000 });
await page.waitForTimeout(1500);
await page.evaluate(() => {
  window.__qbCount = 0;
  window.altenarWSDK.subscribe('onSelectionCountChange', (n) => { window.__qbCount = n; window.__qbCountAt = performance.now(); });
});
const measure = async (label, fn, arg, expect) => {
  const r = await page.evaluate(async ([src, a, exp]) => {
    window.altenarWSDK.set({ clearBetSlip: true });
    await new Promise((r) => setTimeout(r, 400));
    const s = performance.now();
    new Function('a', src)(a);
    while (performance.now() - s < 5000) {
      const sels = JSON.parse(localStorage.getItem('WSDK_playdoit2_betSelections') || '{}')?.state?.selections || [];
      if (window.__qbCount === exp && sels.length === exp) return { ms: Math.round(performance.now() - s), ids: sels.map((x) => x.odd.id), price: sels.map((x) => x.odd.price) };
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { timeout: true, count: window.__qbCount };
  }, [fn, arg, expect]);
  console.log(label.padEnd(44), JSON.stringify(r), 'GetEventsByOdds calls so far:', calls);
};
for (let i = 0; i < 3; i++) {
  await measure('set({oddIds:[home]})', 'window.altenarWSDK.set({ oddIds: [a], clearBetSlip: true })', h, 1);
  await measure('toggleSelections(prebuilt home)', 'window.altenarWSDK.toggleSelections({ selections: a, options: {} })', buildSelection(champ, h), 1);
}
await measure('toggleSelections(prebuilt [home, total over])', 'window.altenarWSDK.toggleSelections({ selections: a, options: {} })', [buildSelection(champ, h), buildSelection(champ, champ.markets.find((m) => ev.marketIds.includes(m.id) && m.typeId === 18).oddIds[0])], 2);
await page.evaluate(() => window.altenarWSDK.set({ clearBetSlip: true }));
await browser.close();
