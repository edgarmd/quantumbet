// Read-only recon: load Novibet's match page over the user's REAL Brave profile, download every JS
// bundle the page requests (plain GET, nothing else), and grep them for betslip-related endpoint
// strings/action names WITHOUT ever clicking anything. Zero interaction with the page — strictly safer
// than the click-based recon: no risk of touching a real betslip at all.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BRAVE_PROFILE = `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const BRAVE_EXE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const OUT = process.argv[2] || 'out';
fs.mkdirSync(OUT, { recursive: true });

if (fs.existsSync(path.join(BRAVE_PROFILE, 'SingletonLock'))) {
  console.error('Brave está abierto — ciérralo por completo antes de continuar');
  process.exit(1);
}

const context = await chromium.launchPersistentContext(BRAVE_PROFILE, {
  headless: false,
  executablePath: BRAVE_EXE,
  viewport: { width: 1440, height: 900 },
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
});

// Strict deny-by-default: ANY non-GET/HEAD/OPTIONS request, to any host, is blocked. This script never
// needs to send anything but GETs.
await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  console.log('BLOCKED', m, req.url());
  return route.abort('blockedbyclient');
});

const page = context.pages()[0] ?? (await context.newPage());
const bundles = new Set();
page.on('response', async (res) => {
  const ct = res.headers()['content-type'] || '';
  const url = res.url();
  if (/\.js(\?|$)/.test(url) && /novibet\.mx/.test(url)) bundles.add(url);
  void ct;
});

await page.goto('https://www.novibet.mx/apuestas-deportivas', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(3000);

console.log(`found ${bundles.size} JS bundles from novibet.mx`);
let i = 0;
const hits = [];
for (const url of bundles) {
  i++;
  try {
    const res = await page.request.get(url);
    const body = await res.text();
    const file = path.join(OUT, `bundle_${i}.js`);
    fs.writeFileSync(file, body);
    const lines = body.split(/(?<=.{300})/); // crude chunking so grep context stays small
    for (const l of lines) {
      if (/betslip/i.test(l) || /bet-?slip/i.test(l)) hits.push({ url, snippet: l.slice(0, 500) });
    }
  } catch (e) {
    console.error('fetch failed', url, String(e).slice(0, 200));
  }
}
fs.writeFileSync(path.join(OUT, 'betslip_hits.json'), JSON.stringify(hits, null, 1));
console.log(`done: ${hits.length} betslip-related snippets written to ${OUT}/betslip_hits.json`);
await context.close();
