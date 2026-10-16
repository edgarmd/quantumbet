// Solo lectura: ¿qué pestañas tiene la página de un partido de Novibet y qué mercados (app-event-marketview#<marketId>)
// trae cada una en el DOM? Perfil propio .profile-novibet, anónimo, todo no-GET abortado salvo getorcreate.
// usage: node tools/research/novibet_tabs_probe.mjs <outdir> <url del partido>
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [OUT = 'out/novibet-tabs', URL_ = 'https://www.novibet.mx/apuestas-deportivas/matches/atlante-fc-pumas-unam/e48494068'] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const profile = path.resolve('.profile-novibet');
if (fs.existsSync(path.join(profile, 'SingletonLock'))) { console.error('el perfil .profile-novibet está en uso por otro proceso'); process.exit(1); }
const ctx = await chromium.launchPersistentContext(profile, { headless: false, executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
await ctx.route('**/*', (r) => {
  const m = r.request().method();
  if (['GET', 'HEAD', 'OPTIONS'].includes(m) || /\/spt\/betslips\/betslip\/getorcreate$/.test(new URL(r.request().url()).pathname)) return r.continue();
  return r.abort('blockedbyclient');
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForSelector('app-event-marketview', { timeout: 20000 }).catch(() => undefined);
await page.waitForTimeout(3000);
const ok = page.getByRole('button', { name: 'Aceptar', exact: true });
if (await ok.count().catch(() => 0)) await ok.first().click({ timeout: 3000 }).catch(() => undefined);
const snap = () => page.evaluate(() => Array.from(document.querySelectorAll('app-event-marketview')).map((m) => ({ id: m.id, title: (m.querySelector('app-bet-title')?.textContent ?? '').trim().slice(0, 50), items: m.querySelectorAll('sb-market-bet-item.marketDisplay_item').length })));
// pestañas: el elemento hoja con el texto "Apuestas Principales" y sus hermanos
const tabs = await page.evaluate(() => {
  const leaf = Array.from(document.querySelectorAll('*')).find((e) => e.children.length === 0 && (e.textContent || '').trim() === 'Apuestas Principales');
  let row = leaf; for (let i = 0; i < 4 && row; i++) { if (row.parentElement && row.parentElement.children.length >= 4) { row = row.parentElement; break; } row = row.parentElement; }
  return { cls: String(leaf?.className ?? ''), rowCls: String(row?.className ?? ''), tabs: Array.from(row?.children ?? []).map((c) => (c.textContent || '').trim()).filter(Boolean) };
});
console.log('pestañas visibles:', JSON.stringify(tabs));
const result = { tabs, byTab: {} };
result.byTab['(inicial)'] = await snap();
console.log('(inicial)', result.byTab['(inicial)'].length, 'mercados');
for (const name of tabs.tabs) {
  const t = page.getByText(name, { exact: true }).first();
  if (!(await t.count())) continue;
  await t.click({ timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(2000);
  result.byTab[name] = await snap();
  console.log(name.padEnd(28), result.byTab[name].length, 'mercados:', result.byTab[name].slice(0, 6).map((m) => `${m.id}:${m.title}`).join(' | '));
}
fs.writeFileSync(path.join(OUT, 'tabs.json'), JSON.stringify(result, null, 1));
await ctx.close();
