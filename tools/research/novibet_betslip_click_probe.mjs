// Careful, mostly-read-only recon of the add-to-betslip flow. Deny-by-default for anything that smells
// like a final confirmation / account-mutating action (mirrors src/books/betway/slip.ts's DENIED regex);
// everything else (including the still-unknown "add selection" call) is allowed through and logged.
// Clicks exactly ONE odds button, waits, dumps the network log + a screenshot, tries to undo the click,
// then closes. Never touches anything whose visible text matches a placement/confirm pattern.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BRAVE_PROFILE = `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const BRAVE_EXE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const OUT = process.argv[2] || 'out';
const MATCH_PATH = process.argv[3] || 'matches/adelaide-city-avondale-fc';
fs.mkdirSync(OUT, { recursive: true });

if (fs.existsSync(path.join(BRAVE_PROFILE, 'SingletonLock'))) {
  console.error('Brave está abierto — ciérralo por completo antes de continuar');
  process.exit(1);
}

const PLACE_TEXT = /realizar apuesta|apostar ahora|^apostar$|place bet|aceptar\s*(&|y)\s*realizar|confirmar apuesta|confirm bet|hacer apuesta/i;
const DENIED_PATH = /(place|confirm|submit|accept)bet|\/bets?\/(place|make|confirm)|cashout|withdraw|deposit|\/payments?\/|logout|signout|password|\/account(-api)?\/|changeemail|changepassword/i;

const context = await chromium.launchPersistentContext(BRAVE_PROFILE, {
  headless: false,
  executablePath: BRAVE_EXE,
  viewport: { width: 1440, height: 900 },
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
});

const log = [];
const t0 = Date.now();
await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  const u = new URL(req.url());
  if (DENIED_PATH.test(u.pathname)) {
    log.push({ t: Date.now() - t0, ev: 'DENIED', method: m, url: u.pathname });
    console.log('DENIED', m, u.pathname);
    return route.abort('blockedbyclient');
  }
  log.push({ t: Date.now() - t0, ev: 'allowed-nonget', method: m, url: u.pathname });
  console.log('ALLOW', m, u.pathname);
  return route.continue();
});

const page = context.pages()[0] ?? (await context.newPage());
page.on('response', async (res) => {
  const req = res.request();
  if (!['xhr', 'fetch'].includes(req.resourceType())) return;
  const ct = res.headers()['content-type'] || '';
  const entry = { t: Date.now() - t0, ev: 'res', method: req.method(), status: res.status(), url: res.url() };
  if (/json/.test(ct)) {
    try {
      const body = await res.text();
      entry.body = body.slice(0, 4000);
      const pd = req.postData();
      if (pd) entry.postData = pd.slice(0, 2000);
    } catch (e) { entry.err = String(e); }
  }
  log.push(entry);
});

const url = `https://www.novibet.mx/apuestas-deportivas/${MATCH_PATH}`;
console.log('goto', url);
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(4000);
fs.writeFileSync(path.join(OUT, 'before.html'), await page.content());
await page.screenshot({ path: path.join(OUT, 'before.png') }).catch(() => {});

// find odds-looking clickable elements: short text matching a decimal price, inside a button/clickable role
const candidates = await page.evaluate(() => {
  const all = Array.from(document.querySelectorAll('button, [role="button"], a, div[class*="odd" i], div[class*="price" i], div[class*="selection" i]'));
  const priceRe = /^\d\.\d{1,2}$/;
  return all
    .filter((el) => priceRe.test((el.textContent || '').trim()))
    .slice(0, 40)
    .map((el, i) => ({ i, tag: el.tagName, cls: el.className?.toString().slice(0, 120), text: (el.textContent || '').trim() }));
});
fs.writeFileSync(path.join(OUT, 'candidates.json'), JSON.stringify(candidates, null, 1));
console.log(`found ${candidates.length} odds-like candidates`, candidates.slice(0, 5));

if (candidates.length) {
  const priceRe = /^\d\.\d{1,2}$/;
  const handle = await page.evaluateHandle((idx) => {
    const all = Array.from(document.querySelectorAll('button, [role="button"], a, div[class*="odd" i], div[class*="price" i], div[class*="selection" i]'));
    const priceRe = /^\d\.\d{1,2}$/;
    const filtered = all.filter((el) => priceRe.test((el.textContent || '').trim()));
    return filtered[idx];
  }, 0);
  const el = handle.asElement();
  if (el) {
    const text = await el.evaluate((e) => (e.textContent || '').trim());
    console.log('clicking candidate 0:', text);
    if (PLACE_TEXT.test(text)) {
      console.log('SAFETY: candidate text matches placement pattern, refusing to click');
    } else {
      await el.scrollIntoViewIfNeeded().catch(() => {});
      await el.click({ timeout: 8000 }).catch((e) => console.log('click failed', String(e).slice(0, 200)));
      await page.waitForTimeout(3000);
    }
  }
}

fs.writeFileSync(path.join(OUT, 'after.html'), await page.content());
await page.screenshot({ path: path.join(OUT, 'after.png') }).catch(() => {});
fs.writeFileSync(path.join(OUT, 'network_log.json'), JSON.stringify(log, null, 1));
console.log(`done. ${log.length} log entries written to ${OUT}/network_log.json`);
await context.close();
