/**
 * Recon de solo lectura (2026-10-21): ¿de qué endpoint sale el bloque «Partidos principales» de la página de fútbol de Novibet?
 * Abre el perfil propio del scout SIN ventana (la guarda de NovibetSession aborta todo lo que no sea GET), navega a la página
 * de fútbol y lista cada respuesta /spt/feed/ con sus títulos de bloque y cuántos partidos trae.
 *   npx tsx tools/research/novibet-principales-recon.mts [ruta]    (ruta por omisión: /apuestas-deportivas/futbol)
 */
import fs from 'node:fs';
import { NovibetSession } from '../../src/books/novibet/session.js';
import { silentLogger } from '../../src/observability/logger.js';

const ruta = process.argv[2] ?? '/apuestas-deportivas/futbol';
const out = process.argv[3];
const s = new NovibetSession({ profileDir: '.profile-novibet-scout', headless: true }, silentLogger);
await s.start();
const page = await s.openPage();
const seen: Array<{ url: string; status: number; body: unknown }> = [];
page.on('response', async (r) => {
  const u = r.url();
  if (!/\/spt\/feed\//.test(u)) return;
  try { seen.push({ url: u, status: r.status(), body: await r.json() }); } catch { /* no JSON */ }
});
await page.goto(`https://www.novibet.mx${ruta}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
await page.waitForTimeout(9000);
const texto = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000);
const links = await page.$$eval('a[href]', (as) => [...new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute('href')))].filter((h) => h && /futbol|soccer|principal/i.test(h)).slice(0, 40));
console.log('links:', links);
const resumen = seen.map((x) => {
  const groups = Array.isArray(x.body) ? x.body : [x.body];
  const caps = groups.flatMap((g: any) => [g?.caption, ...(g?.betViews ?? []).map((b: any) => `${b?.caption ?? '·'}:${(b?.items ?? []).length}`)]).filter(Boolean);
  return { url: x.url.replace(/[?&]timestamp=\d+/, '').replace(/lang=.*?usrGrp=MX/, '…'), status: x.status, caps: caps.slice(0, 12) };
});
console.log(JSON.stringify({ final: page.url(), resumen }, null, 1));
console.log('--- texto de la página ---\n' + texto);
if (out) fs.writeFileSync(out, JSON.stringify(seen, null, 1));
await s.stop();
