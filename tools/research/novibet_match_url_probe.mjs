// Descubre la URL REAL de la página de un partido de Novibet leyendo los href de los enlaces de la UI
// (en vez de adivinar el formato — docs/novibet.md §8.2.2). Perfil real de Brave, deny-by-default para
// todo no-GET a cualquier host. Solo navega y lee; no hace clic en cuotas ni toca el cupón.
// usage: node tools/research/novibet_match_url_probe.mjs [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out = 'out/novibet-match-url'] = process.argv.slice(2);
const BRAVE_PROFILE = process.env.QB_NOVIBET_BRAVE_PROFILE_DIR || `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const BRAVE_EXE = process.env.QB_NOVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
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
const blocked = [];
await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  const u = new URL(req.url());
  blocked.push(`${m} ${u.hostname}${u.pathname}`);
  return route.abort('blockedbyclient');
});

const page = context.pages().find((p) => /novibet/i.test(p.url())) ?? context.pages()[0] ?? (await context.newPage());
const links = async () => page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => ({ href: a.href, text: (a.textContent || '').trim().slice(0, 80) })));
const result = { steps: [] };

for (const url of ['https://www.novibet.mx/apuestas-deportivas/futbol/4372606', 'https://www.novibet.mx/apuestas-deportivas']) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => console.log('goto falló', String(e).slice(0, 120)));
  await page.waitForTimeout(6000);
  const all = await links();
  const matchy = all.filter((l) => /match|partido|event|evento/i.test(l.href) && !/\/(menu|ayuda|promo)/i.test(l.href));
  result.steps.push({ url, finalUrl: page.url(), total: all.length, matchLinks: matchy.slice(0, 25) });
  console.log(`${url} → ${page.url()}  (${all.length} enlaces, ${matchy.length} parecen de partido)`);
  for (const l of matchy.slice(0, 8)) console.log('   ', l.href, '|', l.text);
}
// sesión: ¿se ve logueado? (solo el texto de la barra, nada de la cuenta)
result.loggedInHint = await page.evaluate(() => ({ iniciar: /Iniciar sesi[oó]n/i.test(document.body.innerText), registrate: /Reg[ií]strate/i.test(document.body.innerText) }));
console.log('barra:', JSON.stringify(result.loggedInHint));
await page.screenshot({ path: path.join(out, 'home.png') }).catch(() => {});
result.blocked = blocked;
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1));
console.log('no-GET bloqueados:', blocked.length);
await context.close();
