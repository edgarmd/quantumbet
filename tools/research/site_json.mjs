// Consulta JSON same-origin dentro de un sitio con Brave sin ventana (perfil propio). Guarda cada respuesta en <outdir>.
// uso: node _site_json.mjs <home-url> <outdir> <path1> [path2 ...]   (los paths son relativos al origen de home-url)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const [home, out, ...paths] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const ctx = await chromium.launchPersistentContext(path.resolve('.profile-novibet-scout'), { headless: true, executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', locale: 'en-US', viewport: { width: 1400, height: 900 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36', args: ['--headless=new', '--disable-blink-features=AutomationControlled'] });
await ctx.route('**/*', (r) => (['GET', 'HEAD', 'OPTIONS'].includes(r.request().method()) ? r.continue() : r.abort('blockedbyclient')));
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
await page.waitForTimeout(4000);
let i = 0;
for (const p of paths) {
  const r = await page.evaluate(async (u) => { try { const r = await fetch(u, { credentials: 'include' }); const t = await r.text(); return { status: r.status, text: t }; } catch (e) { return { status: 0, text: String(e) }; } }, p);
  const f = path.join(out, `${String(++i).padStart(2, '0')}_${p.replace(/[^a-z0-9]+/gi, '_').slice(0, 70)}.json`);
  fs.writeFileSync(f, r.text);
  let keys = '';
  try { const j = JSON.parse(r.text); keys = Array.isArray(j) ? `[array ${j.length}]` : Object.keys(j).join(','); } catch { keys = r.text.slice(0, 80).replace(/\s+/g, ' '); }
  console.log(String(r.status).padEnd(4), p.slice(0, 90).padEnd(90), r.text.length, '|', keys.slice(0, 120));
}
await ctx.close();
