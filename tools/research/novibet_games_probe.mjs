// Recon dirigido a la pestaña "Juegos" de Fútbol (todos los partidos, mezclando ligas, filtrados por
// ventana de tiempo) — la vista real que el usuario usa para su Fase 1. Perfil real de Brave,
// deny-by-default para todo no-GET. Solo lectura.
// usage: node tools/research/novibet_games_probe.mjs [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out = 'out/novibet-games'] = process.argv.slice(2);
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
      const f = `${String(++n).padStart(3, '0')}_${tag}_${u.pathname.split('/').filter(Boolean).slice(-3).join('_')}.json`.slice(0, 180);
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

await step('goto futbol', 'goto-futbol', async () => {
  await page.goto('https://www.novibet.mx/apuestas-deportivas/futbol/4372606', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
});

await step('click Juegos (tab)', 'click-juegos', async () => {
  const tab = page.getByText('Juegos', { exact: true }).first();
  await tab.waitFor({ state: 'visible', timeout: 10000 });
  await tab.click();
  await page.waitForTimeout(3000);
});

await step('click 12 horas', 'window-12h', async () => {
  const chip = page.getByText('12 horas', { exact: true }).first();
  await chip.waitFor({ state: 'visible', timeout: 10000 });
  await chip.click();
  await page.waitForTimeout(3000);
});

await step('click Hoy', 'window-hoy', async () => {
  const chip = page.getByText('Hoy', { exact: true }).first();
  await chip.waitFor({ state: 'visible', timeout: 10000 });
  await chip.click();
  await page.waitForTimeout(3000);
});

await step('abrir selector de orden', 'sort-open', async () => {
  const sortBtn = page.getByText('Tiempo Primero', { exact: false }).first();
  await sortBtn.waitFor({ state: 'visible', timeout: 10000 });
  await sortBtn.click();
  await page.waitForTimeout(1500);
});

try {
  const html = await page.content();
  fs.writeFileSync(path.join(out, 'dom_sort_open.html'), html);
  const m = [...html.matchAll(/>([^<]{2,40})<\/(?:span|div|li|button)>/g)].map((x) => x[1].trim()).filter((s) => /popular|hora|fecha|relevan/i.test(s));
  console.log('Opciones de orden detectadas (candidatas):', [...new Set(m)].slice(0, 20));
} catch {}

await step('click Popularidad (si existe)', 'sort-popularidad', async () => {
  const opt = page.getByText(/popular/i).first();
  await opt.waitFor({ state: 'visible', timeout: 5000 });
  await opt.click();
  await page.waitForTimeout(3000);
});

fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1));
try { fs.writeFileSync(path.join(out, 'dom.html'), await page.content()); } catch (e) { console.error('dom', e.message); }
try { await page.screenshot({ path: path.join(out, 'screen.png'), timeout: 8000, animations: 'disabled' }); } catch (e) { console.error('shot', e.message.split('\n')[0]); }
await context.close();
console.log(`done ${out}: ${log.length} events, ${n} json bodies`);
