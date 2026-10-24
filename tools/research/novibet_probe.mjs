// Prueba endpoints concretos de Novibet por fetch same-origin (page.evaluate), reutilizando una sola
// pestaña ya cargada (cookies/sesión reales). Deny-by-default igual que los otros scripts de recon.
// Uso: node tools/research/novibet_probe.mjs <outdir> <url1> [url2] ...  (urls relativas a www.novibet.mx)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [out, ...urls] = process.argv.slice(2);
if (!out || urls.length === 0) {
  console.error('uso: node tools/research/novibet_probe.mjs <outdir> <url1> [url2] ...');
  process.exit(1);
}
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
if (!/novibet/i.test(page.url())) {
  await page.goto('https://www.novibet.mx/apuestas-deportivas', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
}

for (let i = 0; i < urls.length; i++) {
  const url = urls[i];
  const full = url.startsWith('http') ? url : `https://www.novibet.mx${url}`;
  console.log(`--- probe ${i + 1}/${urls.length}: ${full}`);
  const result = await page.evaluate(async (u) => {
    try {
      const r = await fetch(u, { credentials: 'include' });
      const text = await r.text();
      return { status: r.status, len: text.length, body: text };
    } catch (e) {
      return { error: String(e) };
    }
  }, full);
  const f = path.join(out, `probe_${String(i + 1).padStart(2, '0')}.json`);
  fs.writeFileSync(f, JSON.stringify({ url: full, status: result.status, len: result.len, error: result.error }, null, 1));
  if (result.body) fs.writeFileSync(f.replace('.json', '_body.json'), result.body);
  console.log(`  status=${result.status} len=${result.len ?? 'n/a'} error=${result.error ?? ''}`);
}

await context.close();
console.log('done');
