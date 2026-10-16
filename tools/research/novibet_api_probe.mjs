// ¿Se puede armar el cupón de Novibet con las MISMAS llamadas que hace la página (toggleitem / saveamounts), enviadas
// desde la propia página (fetch de mismo origen, mismo guardia de red), en vez de clics por pestañas/líneas?
// Perfil propio .profile-novibet, anónimo. Pasa SOLO getorcreate/toggleitem/saveamounts; cualquier otro no-GET se aborta.
// Agrega UNA selección (Goles Más de 3.5) por API, recarga para ver si el cupón la muestra, y la quita (toggleitem otra vez).
// usage: node tools/research/novibet_api_probe.mjs <outdir> [url del partido]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [OUT = 'out/novibet-api', URL_ = 'https://www.novibet.mx/apuestas-deportivas/matches/atlante-fc-pumas-unam/e48494068'] = process.argv.slice(2);
const EVENT_ID = URL_.match(/\/e(\d+)$/)[1];
fs.mkdirSync(OUT, { recursive: true });
const profile = path.resolve('.profile-novibet');
if (fs.existsSync(path.join(profile, 'SingletonLock'))) { console.error('el perfil .profile-novibet está en uso por otro proceso'); process.exit(1); }
const ALLOW = /\/spt\/betslips\/betslip\/(getorcreate|toggleitem|saveamounts)$/;
const ctx = await chromium.launchPersistentContext(profile, { headless: false, executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
const seen = [];
await ctx.route('**/*', (r) => {
  const req = r.request();
  const u = new URL(req.url());
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return r.continue();
  const ok = /novibet\.mx$/.test(u.hostname) && ALLOW.test(u.pathname);
  if (ok && /betslips/.test(u.pathname)) {
    const h = req.headers();
    seen.push({ path: u.pathname, query: u.search, headerNames: Object.keys(h).sort(), custom: Object.fromEntries(Object.entries(h).filter(([k]) => /^(x-|content-type|accept$|origin|referer)/i.test(k))) });
  }
  return ok ? r.continue() : r.abort('blockedbyclient');
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const log = (...a) => console.log(...a);
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForSelector('app-event-marketview', { timeout: 20000 }).catch(() => undefined);
await page.waitForTimeout(3000);
const ok = page.getByRole('button', { name: 'Aceptar', exact: true });
if (await ok.count().catch(() => 0)) await ok.first().click({ timeout: 3000 }).catch(() => undefined);

// dónde guarda la página el id del cupón
const storage = await page.evaluate(() => {
  const dump = (s) => Object.keys(s).filter((k) => /betslip|slip|bet/i.test(k)).map((k) => [k, String(s.getItem(k)).slice(0, 160)]);
  return { local: dump(localStorage), session: dump(sessionStorage), cookies: document.cookie.split(';').map((c) => c.trim().split('=')[0]).filter((n) => /betslip|slip/i.test(n)) };
});
log('storage:', JSON.stringify(storage));
log('headers de las llamadas de cupón de la página:', JSON.stringify(seen.slice(-2), null, 1));

// id del cupón = el de la última llamada getorcreate de la página
const betslipId = (seen.reverse().find((s) => /betslipId=(\d+)/.test(s.query))?.query.match(/betslipId=(\d+)/) ?? [])[1];
log('betslipId:', betslipId);
if (!betslipId) { console.error('no pude obtener el betslipId'); await ctx.close(); process.exit(1); }

// la selección sale del MISMO feed que usa el motor: GOALS del partido
const api = await page.evaluate(async ([eventId, betslipId]) => {
  const feed = await (await fetch(`/spt/feed/marketviews/event/4324/${eventId}?lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX&filterAlias=GOALS`, { credentials: 'include' })).json();
  const bvs = (feed.marketCategories ?? []).flatMap((c) => (c.items ?? []).flatMap((i) => i.betViews ?? [])).filter(Boolean);
  const mk = bvs.find((b) => b.marketSysname.startsWith('SOCCER_UNDER_OVER') && (b.betItems ?? []).some((x) => x && x.caption === 'Más de 3.5'));
  const it = mk.betItems.find((x) => x && x.caption === 'Más de 3.5');
  const body = { betContextId: String(eventId), betInstanceId: String(it.id), marketInstanceId: String(mk.marketInstanceId ?? mk.marketId), price: it.price };
  const post = async () => {
    const r = await fetch(`/spt/betslips/betslip/toggleitem?betslipId=${betslipId}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    return { status: r.status, selections: j?.state?.selections?.map((s) => `${s.betInstanceState?.offerBetCaption} @ ${s.betInstanceState?.currentOdds?.price?.value}`) ?? null, stateType: j?.state?.$type ?? null, raw: j ? null : 'no-json' };
  };
  return { body, mkId: mk.marketId, add: await post() };
}, [EVENT_ID, betslipId]);
log('toggleitem (agregar) por API:', JSON.stringify(api, null, 1));

await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('app-event-marketview', { timeout: 20000 }).catch(() => undefined);
await page.waitForTimeout(4000);
const title = page.locator('app-betslip .betslipHeader_titleCaptionContainer').first();
if (await title.count().catch(() => 0)) { await title.click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(2000); }
const slipText = await page.evaluate(() => (document.querySelector('app-betslip')?.innerText ?? '').replace(/\n+/g, ' / ').slice(0, 600));
log('cupón tras recargar:', slipText);
await page.screenshot({ path: path.join(OUT, 'after_api_add.png'), timeout: 15000 }).catch(() => undefined);

// limpiar: quitar la selección que agregué (toggleitem otra vez, mismo cuerpo)
const rm = await page.evaluate(async ([b, id]) => {
  const r = await fetch(`/spt/betslips/betslip/toggleitem?betslipId=${id}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const j = await r.json().catch(() => null);
  return { status: r.status, selections: j?.state?.selections?.map((s) => s.betInstanceState?.offerBetCaption) ?? null };
}, [api.body, betslipId]);
log('toggleitem (quitar) por API:', JSON.stringify(rm));
fs.writeFileSync(path.join(OUT, 'api.json'), JSON.stringify({ storage, seen, api, slipText, rm }, null, 1));
await ctx.close();
