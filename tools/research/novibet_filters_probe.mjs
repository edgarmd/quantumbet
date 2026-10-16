// Recon: entra a un partido real y pide, vía fetch same-origin dentro de la página (cookies
// automáticas, sin tocar curl plano que Cloudflare bloquearía), cada filterAlias de mercados
// (CORNERS, GOALS, PLAYERS, PLAYER_SPECIALS, HALVES, STATS, CARDS, SPECIALS) para medir la
// profundidad real del catálogo. Perfil real de Brave, deny-by-default para todo no-GET. Solo lectura.
// usage: node tools/research/novibet_filters_probe.mjs <path-del-partido> [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [matchPath = '/apuestas-deportivas/matches/club-necaxa-atlas-fc/e48494037', out = 'out/novibet-filters'] = process.argv.slice(2);
const BRAVE_PROFILE = process.env.IVIBET_BRAVE_PROFILE_DIR || `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const BRAVE_EXE = process.env.IVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
fs.mkdirSync(out, { recursive: true });

if (fs.existsSync(path.join(BRAVE_PROFILE, 'SingletonLock'))) {
  console.error('Brave está abierto — ciérralo por completo (Cmd+Q) antes de continuar');
  process.exit(1);
}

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
await page.goto(`https://www.novibet.mx${matchPath}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(4000);

const eventId = matchPath.match(/e(\d+)$/)?.[1];
if (!eventId) { console.error('no pude extraer el eventId del path'); process.exit(1); }
console.log('eventId =', eventId);

const ALIASES = ['MAIN', 'GOALS', 'HALVES', 'PLAYERS', 'PLAYER_SPECIALS', 'CORNERS', 'CARDS', 'STATS', 'SPECIALS', 'ASIAN'];

for (const alias of ALIASES) {
  const url = `https://www.novibet.mx/spt/feed/marketviews/event/4324/${eventId}?lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX&filterAlias=${alias}`;
  try {
    const result = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      return { status: r.status, text: await r.text() };
    }, url);
    fs.writeFileSync(path.join(out, `${alias}.json`), result.text);
    let n = 0;
    try {
      const d = JSON.parse(result.text);
      const cat = (d.marketCategories || [])[0];
      n = (cat?.items || []).length;
    } catch {}
    console.log(`${alias}: status=${result.status} bytes=${result.text.length} items=${n}`);
  } catch (e) {
    console.log(`${alias}: ERROR ${e}`);
  }
  await page.waitForTimeout(400);
}

await context.close();
console.log('done');
