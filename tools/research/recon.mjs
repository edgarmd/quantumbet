// Recon: load a Playdoit URL, record every XHR/fetch/WS frame to disk.
// usage: node recon.mjs <url> <outdir> [waitMs] [--headed]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [url = 'https://www.playdoit.mx/', out = 'out/home', waitMs = '12000'] = process.argv.slice(2);
const headed = process.argv.includes('--headed');
fs.mkdirSync(out, { recursive: true });

const t0 = Date.now();
const browser = await chromium.launch({ headless: !headed, executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
  recordHar: { path: path.join(out, 'trace.har'), content: 'embed' },
});
const page = await context.newPage();
const log = [];
let n = 0;

page.on('request', (req) => {
  const rt = req.resourceType();
  if (!['xhr', 'fetch', 'websocket', 'eventsource', 'document'].includes(rt)) return;
  log.push({ t: Date.now() - t0, ev: 'req', rt, method: req.method(), url: req.url(), post: req.postData()?.slice(0, 4000) });
});
page.on('response', async (res) => {
  const req = res.request();
  const rt = req.resourceType();
  if (!['xhr', 'fetch', 'document'].includes(rt)) return;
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
  ws.on('framereceived', (f) => log.push({ t: Date.now() - t0, ev: 'ws-in', url: ws.url(), data: String(f.payload).slice(0, 3000) }));
  ws.on('framesent', (f) => log.push({ t: Date.now() - t0, ev: 'ws-out', url: ws.url(), data: String(f.payload).slice(0, 3000) }));
  ws.on('close', () => log.push({ t: Date.now() - t0, ev: 'ws-close', url: ws.url() }));
});

await page.goto(url, { waitUntil: 'domcontentloaded' });
log.push({ t: Date.now() - t0, ev: 'domcontentloaded' });
await page.waitForTimeout(Number(waitMs));
fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1));
try { fs.writeFileSync(path.join(out, 'dom.html'), await page.content()); } catch (e) { console.error('dom', e.message); }
try { await page.screenshot({ path: path.join(out, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch (e) { console.error('shot', e.message.split('\n')[0]); }
await context.close();
await browser.close();
console.log(`done ${out}: ${log.length} events, ${n} json bodies`);
