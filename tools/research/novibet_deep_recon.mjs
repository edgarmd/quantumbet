// Recon multi-paso: navega varias URLs en la MISMA sesión persistente (perfil real de Brave),
// registrando cada petición XHR/fetch JSON por paso. Mismo guardia deny-by-default que
// novibet_recon.mjs (todo no-GET/HEAD/OPTIONS, a cualquier host, se bloquea y solo se loguea).
// Uso: node tools/research/novibet_deep_recon.mjs <outdir> <waitMs> <path1> [path2] [path3] ...
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out, waitMsArg, ...paths] = process.argv.slice(2);
const waitMs = Number(waitMsArg || '12000');
if (!out || paths.length === 0) {
  console.error('uso: node tools/research/novibet_deep_recon.mjs <outdir> <waitMs> <path1> [path2] ...');
  process.exit(1);
}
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

await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  const u = new URL(req.url());
  console.log(`BLOQUEADO ${m} ${u.hostname}${u.pathname}`);
  return route.abort('blockedbyclient');
});

const page = context.pages().find((p) => /novibet/i.test(p.url())) ?? context.pages()[0] ?? (await context.newPage());

for (let i = 0; i < paths.length; i++) {
  const urlPath = paths[i];
  const stepDir = path.join(out, `${String(i + 1).padStart(2, '0')}_${urlPath.replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}`);
  fs.mkdirSync(stepDir, { recursive: true });
  const log = [];
  let n = 0;
  const onReq = (req) => {
    const rt = req.resourceType();
    if (!['xhr', 'fetch', 'websocket', 'eventsource'].includes(rt)) return;
    log.push({ t: Date.now() - t0, ev: 'req', rt, method: req.method(), url: req.url() });
  };
  const onRes = async (res) => {
    const req = res.request();
    const rt = req.resourceType();
    if (!['xhr', 'fetch'].includes(rt)) return;
    const entry = { t: Date.now() - t0, ev: 'res', rt, status: res.status(), url: res.url(), ct: res.headers()['content-type'] };
    try {
      if (/json/.test(entry.ct || '')) {
        const body = await res.text();
        const u = new URL(res.url());
        const f = `${String(++n).padStart(3, '0')}_${u.host.split('.')[0]}_${u.pathname.split('/').filter(Boolean).slice(-2).join('_')}.json`.slice(0, 150);
        fs.writeFileSync(path.join(stepDir, f), body);
        entry.file = f;
        entry.size = body.length;
      }
    } catch (e) { entry.err = String(e); }
    log.push(entry);
  };
  page.on('request', onReq);
  page.on('response', onRes);

  const url = `https://www.novibet.mx${urlPath}`;
  console.log(`--- paso ${i + 1}/${paths.length}: ${url} ---`);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    log.push({ t: Date.now() - t0, ev: 'domcontentloaded', url });
    await page.waitForTimeout(waitMs);
  } catch (e) {
    log.push({ t: Date.now() - t0, ev: 'error', error: String(e) });
    console.error('nav error', e.message?.split('\n')[0]);
  }
  page.off('request', onReq);
  page.off('response', onRes);
  fs.writeFileSync(path.join(stepDir, 'log.json'), JSON.stringify(log, null, 1));
  try { fs.writeFileSync(path.join(stepDir, 'dom.html'), await page.content()); } catch {}
  try { await page.screenshot({ path: path.join(stepDir, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch {}
  console.log(`paso ${i + 1} listo: ${log.length} eventos, ${n} json`);
}

await context.close();
console.log(`done ${out}`);
