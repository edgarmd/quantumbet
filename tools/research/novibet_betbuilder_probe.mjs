// Recon cuidadoso de "Crear Bet Builder" / "Creador de apuestas" de Novibet (docs/novibet.md §8.3).
// Perfil PROPIO y ANÓNIMO (`.profile-novibet-bb`): no hay cuenta, así que aunque algo fallara no existe forma de
// colocar una apuesta real. Aun así, mismas garantías que novibet_betslip_click_probe.mjs:
//   - Guardia deny-by-default a CUALQUIER host: todo no-GET se aborta salvo `getorcreate` y lo que pases con
//     --allow=<regex de path>. Lo abortado se registra igual (método, URL, cuerpo): así se DESCUBRE el endpoint
//     de Bet Builder sin dejarlo salir; recién tras revisarlo se corre otra vez con --allow=<ese path>.
//   - NUNCA hace clic en nada cuyo texto sea de colocar/confirmar, y nunca escribe credenciales.
//
// Modos:
//   --find="Wieczysta,Hertha"   lista (día 0..4 del feed) los partidos cuyo nombre contenga alguno de esos textos y
//                               su URL; no toca cuotas ni cupón.
//   --dump=48179172,48227509   vuelca el feed (solo GET, categorías MAIN/GOALS/CORNERS/HALVES) de esos eventId.
//   --url=<página del partido>  abre el partido, localiza el interruptor "Creador de apuestas", lo activa y vuelca
//                               DOM / red. Con --click=0,3 pulsa esas cuotas (índices de items_after.json) UNA a
//                               UNA, sin repetir las ya marcadas (toggleitem ALTERNA: pulsar una elegida la quita).
//
// usage: node tools/research/novibet_betbuilder_probe.mjs <outdir> [--find=a,b | --url=...] [--click=i,j] [--allow=<regex>]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const OUT = args.find((a) => !a.startsWith('--')) || 'out/novibet-bb';
const PROFILE = path.resolve('.profile-novibet-bb');
const BRAVE_EXE = process.env.QB_NOVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const ALLOW = [/\/spt\/betslips\/betslip\/getorcreate$/i, ...(flag('allow') ? [new RegExp(flag('allow'), 'i')] : [])];
const DUMP = flag('dump')?.split(',').map((x) => x.trim()).filter(Boolean);
const FIND = flag('find')?.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const NOBB = args.includes('--nobb');
const PRESS = flag('press'); // texto exacto de UN botón del cupón a pulsar (nunca de colocar)
const CLICKS = flag('click')?.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n)) ?? [];
fs.mkdirSync(OUT, { recursive: true });

// SingletonLock es un symlink a "<host>-<pid>" que no existe como archivo: existsSync lo da por inexistente SIEMPRE;
// lstat sí lo ve (con un proceso vivo o huérfano).
const hasLock = (dir) => { try { fs.lstatSync(path.join(dir, 'SingletonLock')); return true; } catch { return false; } };
if (hasLock(PROFILE)) {
  console.error(`El perfil ${PROFILE} está abierto — ciérralo antes de continuar`);
  process.exit(1);
}

// texto de botones que colocan/confirman: nunca se pulsan (espejo de NOVIBET_PLACE_TEXT en src/books/novibet/guard.ts)
const PLACE_TEXT = /realizar apuesta|apostar ahora|^apostar$|place bet|aceptar\s*(&|y)\s*realizar|confirmar apuesta|confirm bet|hacer apuesta/i;
const QS = 'lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX';

const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: fs.existsSync(BRAVE_EXE) ? BRAVE_EXE : undefined,
  viewport: { width: 1440, height: 900 },
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
});

const log = [];
const t0 = Date.now();
const redact = (s) => s.replace(/("?(?:authorization|token|password|pass|secret|cookie)"?\s*[:=]\s*)"?[^",&\s}]+/gi, '$1"[redacted]"');
await context.route('**/*', (route) => {
  const req = route.request();
  const m = req.method();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
  const u = new URL(req.url());
  const entry = { t: Date.now() - t0, method: m, host: u.hostname, path: u.pathname, query: u.search.slice(0, 200), postData: redact((req.postData() || '').slice(0, 3000)) };
  const allowed = /(^|\.)novibet\.mx$/i.test(u.hostname) && ALLOW.some((re) => re.test(u.pathname));
  log.push({ ev: allowed ? 'nonget-allowed' : 'nonget-BLOCKED', ...entry });
  if (/(^|\.)novibet\.mx$/i.test(u.hostname) && /\/spt\/|\/ngapi\/|\/nat\/|\/cas\/|builder|combin/i.test(u.pathname)) console.log(allowed ? 'PASA   ' : 'BLOQUEA', m, u.pathname, entry.postData.slice(0, 160));
  return allowed ? route.continue() : route.abort('blockedbyclient');
});

const page = context.pages()[0] ?? (await context.newPage());
page.on('response', async (res) => {
  const req = res.request();
  if (!['xhr', 'fetch'].includes(req.resourceType())) return;
  const u = new URL(res.url());
  if (!/novibet\.mx$/i.test(u.hostname)) return;
  const entry = { t: Date.now() - t0, ev: 'res', method: req.method(), status: res.status(), path: u.pathname, query: u.search.slice(0, 160) };
  if (/json/.test(res.headers()['content-type'] || '') && /betslip|builder|bb/i.test(u.pathname)) {
    entry.body = redact((await res.text().catch(() => '')).slice(0, 5000));
    if (req.method() !== 'GET') entry.postData = redact((req.postData() || '').slice(0, 3000));
  }
  log.push(entry);
});

const save = (name, data) => fs.writeFileSync(path.join(OUT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 1));
const shot = (name) => page.screenshot({ path: path.join(OUT, name), timeout: 15000 }).catch((e) => console.log(`captura ${name} falló: ${String(e).slice(0, 80)}`));
const finish = async (code = 0) => {
  save('network_log.json', log);
  console.log(`listo: ${log.length} entradas en ${OUT}/network_log.json`);
  await context.close().catch(() => {});
  process.exit(code);
};
const goto = (u) => page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
const dismissBanners = async () => {
  const cookieOk = page.getByRole('button', { name: 'Aceptar', exact: true });
  if (await cookieOk.count().catch(() => 0)) { await cookieOk.first().click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(1000); }
  const noThanks = page.getByText('No, gracias', { exact: true });
  if (await noThanks.count().catch(() => 0)) await noThanks.first().click({ timeout: 2000 }).catch(() => undefined);
};

// ── modo --find: localizar partidos en el feed (GET same-origin; la cookie de Cloudflare la da el navegador) ──
if (FIND || DUMP) {
  const r = await goto('https://www.novibet.mx/apuestas-deportivas');
  console.log('portada:', r?.status());
  if (r?.status() === 403) { console.error('Cloudflare 403 en el perfil propio: resuelve el reto a mano en la ventana (90 s)'); await shot('cloudflare.png'); await page.waitForTimeout(90000); }
  await page.waitForTimeout(4000);
  for (const eid of DUMP ?? []) {
    for (const alias of ['MAIN', 'GOALS', 'CORNERS', 'HALVES']) {
      const raw = await page.evaluate(async (u) => { const x = await fetch(u, { credentials: 'include' }); return { status: x.status, text: await x.text() }; }, `/spt/feed/marketviews/event/4324/${eid}?${QS}&filterAlias=${alias}&timestamp=${Date.now()}`);
      save(`e${eid}_${alias}.json`, raw.status === 200 ? raw.text : JSON.stringify({ status: raw.status }));
      console.log(`e${eid} ${alias}: HTTP ${raw.status} (${raw.text.length} bytes)`);
      await page.waitForTimeout(300);
    }
  }
  const found = [];
  for (let day = 0; day <= (FIND ? 4 : -1); day++) {
    const raw = await page.evaluate(async (u) => { const x = await fetch(u, { credentials: 'include' }); return { status: x.status, text: await x.text() }; }, `/spt/feed/marketviews/location/v2/4324/5117425/${day}/?${QS}&timestamp=${Date.now()}`);
    if (raw.status !== 200) { console.log(`día +${day}: HTTP ${raw.status}`); continue; }
    const items = JSON.parse(raw.text).flatMap((g) => g.betViews?.flatMap((bv) => bv.items ?? []) ?? []).filter(Boolean);
    for (const it of items) {
      const name = `${it.additionalCaptions?.competitor1 ?? ''} vs ${it.additionalCaptions?.competitor2 ?? ''}`;
      if (FIND.some((t) => name.toLowerCase().includes(t))) found.push({ day, eventId: it.eventBetContextId, name, comp: `${it.regionCaption} - ${it.competitionCaption}`, start: it.startDateTime, path: it.path, numMarkets: it.numMarkets });
    }
    await page.waitForTimeout(300);
  }
  const uniq = [...new Map(found.map((f) => [f.eventId, f])).values()];
  save('found.json', uniq);
  for (const f of uniq) console.log(`+${f.day}d  e${f.eventId}  ${f.name}  [${f.comp}]  ${f.start}  path=${f.path}`);
  if (!uniq.length) console.log('ninguno de esos partidos aparece en los días 0..4 del feed');
  await finish(0);
}

// ── modo --url: Bet Builder ──
const url = flag('url');
if (!url) { console.error('falta --url=<página del partido> o --find=<textos>'); await finish(1); }
const res = await goto(url);
console.log('estado:', res?.status());
if (res?.status() === 403) { console.error('Cloudflare 403: resuelve el reto a mano en la ventana (90 s)'); await shot('cloudflare.png'); await page.waitForTimeout(90000); await goto(url); }
await page.waitForTimeout(6000);
await dismissBanners();
await shot('before.png');

const ITEM = 'app-event-marketview sb-market-bet-item.marketDisplay_item';
await page.waitForSelector(ITEM, { timeout: 20000 }).catch(() => undefined);
const snapItems = () =>
  page.locator(ITEM).evaluateAll((els) =>
    els.map((el, i) => ({
      i,
      market: el.closest('app-event-marketview')?.querySelector('app-bet-title')?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 70) ?? '',
      caption: el.querySelector('.marketBetItem_caption')?.textContent?.trim() ?? '',
      price: el.querySelector('.marketBetItem_price')?.textContent?.trim() ?? '',
      selected: !!el.querySelector('.marketBetItem.selected'),
      cls: String(el.querySelector('.marketBetItem')?.className ?? '').slice(0, 160),
      attrs: Object.fromEntries(Array.from(el.attributes).map((a) => [a.name, a.value.slice(0, 80)])),
    })),
  );
save('items_before.json', await snapItems());

// 1. el interruptor: texto "Creador de apuestas" (el sitio lo abrevia "CA" en algunas vistas)
const sw = page.getByText(/creador de apuestas|bet ?builder/i);
const nSw = await sw.count().catch(() => 0);
console.log(`interruptor «creador de apuestas»: ${nSw} coincidencias`);
const switchInfo = await sw.evaluateAll((els) =>
  els.slice(0, 6).map((el) => ({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 80), cls: String(el.className).slice(0, 120), parent: el.parentElement?.outerHTML.slice(0, 900) ?? '', visible: !!(el.offsetWidth || el.offsetHeight) })),
).catch(() => []);
save('bb_switch.json', switchInfo);
console.log(JSON.stringify(switchInfo.map((s) => `${s.tag}.${s.cls.split(' ')[0]} «${s.text}» visible=${s.visible}`)));

if (nSw && !NOBB) {
  // el interruptor real es <cm-switch class="event_eventBetBuilder_switch"> (botón .switch_button); el texto "Creador de
  // apuestas" es solo la etiqueta vecina y pulsarla no lo activa
  const real = page.locator('cm-switch.event_eventBetBuilder_switch .switch_button').first();
  const target = (await real.count().catch(() => 0)) ? real : sw.filter({ visible: true }).first();
  const txt = (await target.textContent().catch(() => '')) ?? '';
  if (PLACE_TEXT.test(txt.trim())) { console.error('el interruptor coincide con texto de colocar: no se pulsa'); await finish(1); }
  await target.scrollIntoViewIfNeeded().catch(() => {});
  await target.click({ timeout: 6000 }).catch((e) => console.log('clic en interruptor falló:', String(e).slice(0, 140)));
  await page.waitForTimeout(4000);
  await dismissBanners();
}
await shot('after_toggle.png');
const after = await snapItems();
save('items_after.json', after);
console.log(`cuotas visibles tras activar: ${after.length} (antes: ${JSON.parse(fs.readFileSync(path.join(OUT, 'items_before.json'), 'utf8')).length})`);

// 2. cuotas pedidas con --click, una a una (nunca una ya marcada ni con texto de colocar)
for (const idx of CLICKS) {
  const it = (await snapItems())[idx];
  if (!it) { console.log(`índice ${idx}: no existe`); continue; }
  if (it.selected) { console.log(`#${idx} «${it.market} · ${it.caption}» ya está marcada: no se pulsa (alterna)`); continue; }
  if (PLACE_TEXT.test(it.caption)) { console.log(`#${idx} texto de colocar: no se pulsa`); continue; }
  console.log(`clic #${idx} «${it.market} · ${it.caption}» (${it.price})`);
  const el = page.locator(ITEM).nth(idx);
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await el.click({ timeout: 8000 }).catch((e) => console.log('clic falló:', String(e).slice(0, 140)));
  await page.waitForTimeout(3500);
  await dismissBanners();
}

// 2b. --press: un botón del cupón por su texto exacto (p. ej. "Crear Bet Builder"); jamás uno de colocar
if (PRESS) {
  if (PLACE_TEXT.test(PRESS)) { console.error(`--press «${PRESS}» coincide con texto de colocar: se rechaza`); await finish(1); }
  const slipEl = page.locator('app-betslip').first();
  const expand = slipEl.locator('.betslipHeader_titleCaptionContainer').first();
  if (await expand.count().catch(() => 0)) { await expand.click({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(1500); }
  const btn = slipEl.getByText(PRESS, { exact: true }).first();
  const n = await slipEl.getByText(PRESS, { exact: true }).count().catch(() => 0);
  console.log(`--press «${PRESS}»: ${n} coincidencias en el cupón`);
  if (n) {
    await shot('before_press.png');
    await btn.click({ timeout: 6000 }).catch((e) => console.log('press falló:', String(e).slice(0, 140)));
    await page.waitForTimeout(4000);
  }
}

// 3. el cupón / panel de Bet Builder tal como quedó: textos, botones (solo se listan), campos
const title = page.locator('app-betslip .betslipHeader_titleCaptionContainer').first();
if (CLICKS.length && (await title.count().catch(() => 0))) { await title.click({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(2000); }
await shot('final.png');
const slip = await page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const bb = Array.from(document.querySelectorAll('*')).filter((el) => /builder|creador/i.test(el.tagName + ' ' + el.className)).filter(vis).slice(0, 10).map((el) => ({ tag: el.tagName, cls: String(el.className).slice(0, 140), text: (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 400) }));
  const slipEl = document.querySelector('app-betslip');
  const buttons = Array.from(document.querySelectorAll('app-betslip button, app-betslip [role="button"]')).filter(vis).map((b) => (b.innerText || '').trim().replace(/\s+/g, ' ')).filter((t) => t && t.length < 80);
  const inputs = Array.from(document.querySelectorAll('app-betslip input')).filter(vis).map((i) => ({ type: i.type, placeholder: i.placeholder, cls: String(i.className).slice(0, 80), value: i.value }));
  return { bb, slipText: (slipEl?.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 1500), buttons: [...new Set(buttons)], inputs, slipHtml: (slipEl?.outerHTML ?? '').slice(0, 9000) };
});
save('slip_bb.json', slip);
console.log('bloques bet-builder:', slip.bb.map((b) => `${b.tag} «${b.text.slice(0, 70)}»`));
console.log('cupón:', slip.slipText.slice(0, 300));
console.log('botones del cupón (nunca se pulsan los de colocar):', slip.buttons);
save('after.html', await page.content());
await finish(0);
