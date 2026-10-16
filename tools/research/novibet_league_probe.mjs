// Recon dirigido: navega Fútbol → México → Liga MX con clics reales (no URLs adivinadas), sobre el
// perfil real de Brave del usuario (igual que novibet_recon.mjs). Deny-by-default para todo no-GET,
// a cualquier host. Solo lectura: nunca hace clic en una cuota ni en nada de apuesta/depósito.
// usage: node tools/research/novibet_league_probe.mjs [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out = 'out/novibet-probe'] = process.argv.slice(2);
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

function saveJson(res, rt) {
  return (async () => {
    try {
      const ct = res.headers()['content-type'] || '';
      if (!/json/.test(ct)) return;
      const body = await res.text();
      const u = new URL(res.url());
      const f = `${String(++n).padStart(3, '0')}_${u.pathname.split('/').filter(Boolean).slice(-3).join('_')}.json`.slice(0, 160);
      fs.writeFileSync(path.join(out, f), body);
      log.push({ t: Date.now() - t0, ev: 'res', rt, status: res.status(), url: res.url(), file: f, size: body.length });
    } catch (e) {
      log.push({ t: Date.now() - t0, ev: 'res-err', url: res.url(), err: String(e) });
    }
  })();
}
page.on('response', (res) => {
  const rt = res.request().resourceType();
  if (['xhr', 'fetch'].includes(rt)) void saveJson(res, rt);
});

async function step(name, fn) {
  try {
    await fn();
    log.push({ t: Date.now() - t0, ev: 'step-ok', name, url: page.url() });
    console.log(`OK  ${name} → ${page.url()}`);
  } catch (e) {
    log.push({ t: Date.now() - t0, ev: 'step-fail', name, url: page.url(), err: String(e).slice(0, 300) });
    console.log(`FAIL ${name}: ${String(e).slice(0, 200)}`);
  }
}

await step('goto home', async () => {
  await page.goto('https://www.novibet.mx/apuestas-deportivas', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
});

await step('click Fútbol (sidebar)', async () => {
  const link = page.locator('a[href*="/apuestas-deportivas/futbol/"]').first();
  await link.waitFor({ state: 'visible', timeout: 10000 });
  await link.click();
  await page.waitForTimeout(4000);
});

await step('click México (categoría/país dentro de fútbol)', async () => {
  // Botones de categoría suelen ser texto exacto del país; probamos varias formas sin adivinar URLs.
  const candidates = page.getByText(/^México$/i);
  const count = await candidates.count();
  if (count === 0) throw new Error('no se encontró un elemento de texto "México"');
  await candidates.first().click();
  await page.waitForTimeout(4000);
});

await step('click Liga MX (competición)', async () => {
  const candidates = page.getByText(/Liga MX/i);
  const count = await candidates.count();
  if (count === 0) throw new Error('no se encontró "Liga MX" visible tras entrar a México');
  await candidates.first().click();
  await page.waitForTimeout(5000);
});

fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1));
try { fs.writeFileSync(path.join(out, 'dom.html'), await page.content()); } catch (e) { console.error('dom', e.message); }
try { await page.screenshot({ path: path.join(out, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch (e) { console.error('shot', e.message.split('\n')[0]); }
await context.close();
console.log(`done ${out}: ${log.length} events, ${n} json bodies, url final registrada en log.json`);
