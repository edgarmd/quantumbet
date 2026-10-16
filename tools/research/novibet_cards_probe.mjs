// Solo lectura: ¿qué mide SOCCER_POINT_CARDS_UNDER_OVER ("Total de tarjetas") frente a los mercados de la pestaña
// Tarjetas? Vuelca, de los feeds MAIN y CARDS de un partido, todos los mercados de tarjetas con sus claves y datos
// extra (metrics, marketStatistic, textos de ayuda). Perfil propio, no-GET abortado salvo getorcreate.
// usage: node tools/research/novibet_cards_probe.mjs <outfile.json> [eventId] [url del partido]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const [OUT = 'out/cards.json', EVENT = '48494068', URL_ = 'https://www.novibet.mx/apuestas-deportivas/matches/atlante-fc-pumas-unam/e48494068'] = process.argv.slice(2);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const profile = path.resolve('.profile-novibet');
if (fs.existsSync(path.join(profile, 'SingletonLock'))) { console.error('perfil en uso'); process.exit(1); }
const ctx = await chromium.launchPersistentContext(profile, { headless: false, executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
await ctx.route('**/*', (r) => (['GET', 'HEAD', 'OPTIONS'].includes(r.request().method()) || /betslip\/getorcreate$/.test(new URL(r.request().url()).pathname) ? r.continue() : r.abort('blockedbyclient')));
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForSelector('app-event-marketview', { timeout: 20000 }).catch(() => undefined);
const res = {};
for (const alias of ['MAIN', 'CARDS', 'STATS']) {
  res[alias] = await page.evaluate(async ([ev, a]) => {
    const j = await (await fetch(`/spt/feed/marketviews/event/4324/${ev}?lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX&filterAlias=${a}`, { credentials: 'include' })).json();
    const bvs = (j.marketCategories ?? []).flatMap((c) => (c.items ?? []).map((i) => ({ cat: c.sysname, group: i.caption, bvs: i.betViews ?? [] })));
    return bvs.flatMap((g) => g.bvs.filter(Boolean).filter((b) => /CARD/i.test(b.marketSysname) || /tarjeta/i.test(b.caption ?? '')).map((b) => ({ cat: g.cat, group: g.group, sysname: b.marketSysname, caption: b.caption, displayCaption: b.displayCaption, marketId: b.marketId, entityId: b.marketEntityId, metrics: b.metrics, marketStatistic: b.marketStatistic, items: (b.betItems ?? []).filter(Boolean).map((x) => `${x.code}|${x.caption}|${x.instanceCaption}|${x.price}`), otherKeys: Object.keys(b).filter((k) => !['betItems', 'metrics', 'marketStatistic'].includes(k)) })));
  }, [EVENT, alias]);
  console.log(alias, res[alias].length, 'mercados de tarjetas');
}
// ayuda visible: el icono (i) junto a "Prom." y cualquier texto de reglas en la página
res.promTooltip = await page.evaluate(() => Array.from(document.querySelectorAll('[class*="avgInfo" i]')).slice(0, 3).map((e) => ({ text: e.textContent.trim(), title: e.getAttribute('title'), parent: e.parentElement?.parentElement?.innerText?.replace(/\n+/g, ' / ').slice(0, 120) })));
fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
await ctx.close();
