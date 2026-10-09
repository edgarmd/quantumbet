// Recon: load Novibet pages over the user's REAL Brave profile (a blank Playwright profile trips
// Cloudflare, see docs/casas-de-apuestas.md §1.2), record every XHR/fetch JSON body. Deny-by-default:
// every non-GET/HEAD/OPTIONS request, to any host, is blocked and only logged — never reaches the
// network. Read-only on purpose; never clicks odds/login/deposit.
// usage: node tools/research/novibet_recon.mjs [path] [outdir] [waitMs]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [urlPath = '/apuestas-deportivas', out = 'out/novibet', waitMs = '15000'] = process.argv.slice(2);
const BRAVE_PROFILE = process.env.IVIBET_BRAVE_PROFILE_DIR || `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const BRAVE_EXE = process.env.IVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
fs.mkdirSync(out, { recursive: true });

if (fs.existsSync(path.join(BRAVE_PROFILE, 'SingletonLock'))) {
  console.error('Brave está abierto — ciérralo por completo (Cmd+Q) antes de continuar');
  process.exit(1);
}

const t0 = Date.now();
const context = await chromium.launchPersistentContext(BRAVE_PROFILE, {
  headless: false,
  executablePath: BRAVE_EXE,
  viewport: { width: 1440, height: 900 },
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
});
const log = [];
let n = 0;

await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  const u = new URL(req.url());
  log.push({ t: Date.now() - t0, ev: 'blocked', method: m, host: u.hostname, path: u.pathname });
  console.log(`BLOQUEADO ${m} ${u.hostname}${u.pathname}`);
  return route.abort('blockedbyclient');
});

const page = context.pages().find((p) => /novibet/i.test(p.url())) ?? context.pages()[0] ?? (await context.newPage());

page.on('request', (req) => {
  const rt = req.resourceType();
  if (!['xhr', 'fetch', 'websocket', 'eventsource'].includes(rt)) return;
  log.push({ t: Date.now() - t0, ev: 'req', rt, method: req.method(), url: req.url() });
});
page.on('response', async (res) => {
  const req = res.request();
  const rt = req.resourceType();
  if (!['xhr', 'fetch'].includes(rt)) return;
  const entry = { t: Date.now() - t0, ev: 'res', rt, status: res.status(), url: res.url(), ct: res.headers()['content-type'] };
  try {
    if (/json/.test(entry.ct || '')) {
      const body = await res.text();
      const u = new URL(res.url());
      const f = `${String(++n).padStart(3, '0')}_${u.host.split('.')[0]}_${u.pathname.split('/').filter(Boolean).slice(-2).join('_')}.json`.slice(0, 150);
      fs.writeFileSync(path.join(out, f), body);
      entry.file = f;
      entry.size = body.length;
    }
  } catch (e) { entry.err = String(e); }
  log.push(entry);
});
page.on('websocket', (ws) => {
  log.push({ t: Date.now() - t0, ev: 'ws-open', url: ws.url() });
  ws.on('framereceived', (f) => log.push({ t: Date.now() - t0, ev: 'ws-in', url: ws.url(), data: String(f.payload).slice(0, 2000) }));
});

const url = `https://www.novibet.mx${urlPath}`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
log.push({ t: Date.now() - t0, ev: 'domcontentloaded', url });
await page.waitForTimeout(Number(waitMs));
fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1));
try { fs.writeFileSync(path.join(out, 'dom.html'), await page.content()); } catch (e) { console.error('dom', e.message); }
try { await page.screenshot({ path: path.join(out, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch (e) { console.error('shot', e.message.split('\n')[0]); }
await context.close();
console.log(`done ${out}: ${log.length} events, ${n} json bodies`);
