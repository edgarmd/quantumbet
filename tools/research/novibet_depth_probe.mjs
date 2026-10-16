// Recon: confirma el offset de día en location/v2/4324/5117425/<N> (clic en "Mañana") y busca el
// endpoint de detalle de partido con el catálogo completo de mercados (entra al primer partido real).
// Perfil real de Brave, deny-by-default para todo no-GET. Solo lectura.
// usage: node tools/research/novibet_depth_probe.mjs [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out = 'out/novibet-depth'] = process.argv.slice(2);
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

function saveJson(res, rt, tag) {
  return (async () => {
    try {
      const ct = res.headers()['content-type'] || '';
      if (!/json/.test(ct)) return;
      const body = await res.text();
      const u = new URL(res.url());
      const f = `${String(++n).padStart(3, '0')}_${tag}_${u.pathname.split('/').filter(Boolean).slice(-4).join('_')}.json`.slice(0, 190);
      fs.writeFileSync(path.join(out, f), body);
      log.push({ t: Date.now() - t0, ev: 'res', rt, tag, status: res.status(), url: res.url(), file: f, size: body.length });
    } catch (e) {
      log.push({ t: Date.now() - t0, ev: 'res-err', url: res.url(), err: String(e) });
    }
  })();
}
let currentTag = 'init';
page.on('response', (res) => {
  const rt = res.request().resourceType();
  if (['xhr', 'fetch'].includes(rt)) void saveJson(res, rt, currentTag);
});

async function step(name, tag, fn) {
  currentTag = tag;
  try {
    await fn();
    log.push({ t: Date.now() - t0, ev: 'step-ok', name, url: page.url() });
    console.log(`OK  ${name} → ${page.url()}`);
  } catch (e) {
    log.push({ t: Date.now() - t0, ev: 'step-fail', name, url: page.url(), err: String(e).slice(0, 300) });
    console.log(`FAIL ${name}: ${String(e).slice(0, 200)}`);
  }
}

await step('goto juegos', 'goto-juegos', async () => {
  await page.goto('https://www.novibet.mx/apuestas-deportivas/futbol/4372606/coupon', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
});

await step('click Mañana', 'window-manana', async () => {
  const chip = page.getByText('Mañana', { exact: true }).first();
  await chip.waitFor({ state: 'visible', timeout: 10000 });
  await chip.click();
  await page.waitForTimeout(3000);
});

await step('click domingo 18/10 (si existe)', 'window-dia-especifico', async () => {
  const chip = page.getByText(/18\/10/).first();
  await chip.waitFor({ state: 'visible', timeout: 8000 });
  await chip.click();
  await page.waitForTimeout(3000);
});

await step('volver a Hoy y abrir el primer partido', 'open-match', async () => {
  const hoy = page.getByText('Hoy', { exact: true }).first();
  await hoy.click();
  await page.waitForTimeout(3000);
  // El nombre de un equipo real es más estable que coordenadas; tomamos el primer link de partido.
  const matchLink = page.locator('a[href*="/matches/"]').first();
  await matchLink.waitFor({ state: 'visible', timeout: 10000 });
  await matchLink.click();
  await page.waitForTimeout(5000);
});

fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1));
try { fs.writeFileSync(path.join(out, 'dom.html'), await page.content()); } catch (e) { console.error('dom', e.message); }
try { await page.screenshot({ path: path.join(out, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch (e) { console.error('shot', e.message.split('\n')[0]); }
await context.close();
console.log(`done ${out}: ${log.length} events, ${n} json bodies`);
