// Recon cuidadoso del flujo "agregar selección al cupón" de Novibet (docs/novibet.md §8.3 pasos 3–4).
// Abre la página REAL de un partido, hace clic en UNA cuota, y vuelca: las llamadas de red (incluidas las no-GET
// que el guardia bloquea, con su cuerpo), el DOM del cupón y los campos de monto. NUNCA hace clic en nada cuyo
// texto sea de colocar/confirmar, y NUNCA escribe credenciales.
//
// Guardia (deny-by-default, a CUALQUIER host): todo no-GET se aborta salvo `getorcreate` (la página lo dispara sola
// para abrir un cupón vacío) y lo que pases con --allow=<regex de path>. Las llamadas abortadas se registran igual
// (método, URL, cuerpo) — así se descubre el endpoint de "agregar" sin dejarlo salir; recién después de revisarlo
// se corre otra vez con --allow=<ese path>.
//
// Perfil: por omisión uno PROPIO (`.profile-novibet`, anónimo); --real usa el perfil real de Brave (cerrar Brave
// antes). --stake=<n> escribe ese monto en el campo del cupón (no coloca nada). --login-wait=<seg> espera a que
// inicies sesión TÚ en la ventana (nunca se manejan credenciales).
//
// usage: node tools/research/novibet_betslip_click_probe.mjs <outdir> [--url=<página del partido>] [--allow=<regex>] [--stake=10] [--real] [--login-wait=300]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const OUT = args.find((a) => !a.startsWith('--')) || 'out/novibet-click';
const REAL = args.includes('--real');
const PROFILE = REAL ? process.env.QB_NOVIBET_BRAVE_PROFILE_DIR || `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser` : path.resolve('.profile-novibet');
const BRAVE_EXE = process.env.QB_NOVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const ALLOW = [/\/spt\/betslips\/betslip\/getorcreate$/i, ...(flag('allow') ? [new RegExp(flag('allow'), 'i')] : [])];
const STAKE = flag('stake');
const LOGIN_WAIT_S = Number(flag('login-wait') ?? 0);
fs.mkdirSync(OUT, { recursive: true });

if (fs.existsSync(path.join(PROFILE, 'SingletonLock'))) {
  console.error(`El perfil ${PROFILE} está abierto — ciérralo por completo antes de continuar`);
  process.exit(1);
}

const PLACE_TEXT = /realizar apuesta|apostar ahora|^apostar$|place bet|aceptar\s*(&|y)\s*realizar|confirmar apuesta|confirm bet|hacer apuesta/i;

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
  if (/\/spt\/|\/ngapi\/|\/nat\/|\/cas\//i.test(u.pathname) && /novibet\.mx$/i.test(u.hostname)) console.log(allowed ? 'PASA   ' : 'BLOQUEA', m, u.hostname + u.pathname);
  return allowed ? route.continue() : route.abort('blockedbyclient');
});

const page = context.pages()[0] ?? (await context.newPage());
page.on('response', async (res) => {
  const req = res.request();
  if (!['xhr', 'fetch'].includes(req.resourceType())) return;
  const u = new URL(res.url());
  if (!/novibet\.mx$/i.test(u.hostname)) return;
  const entry = { t: Date.now() - t0, ev: 'res', method: req.method(), status: res.status(), path: u.pathname, query: u.search.slice(0, 160) };
  if (/json/.test(res.headers()['content-type'] || '') && /betslip/i.test(u.pathname)) {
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

// 1. página del partido (URL real: /apuestas-deportivas/matches/<slug>/e<eventId>; si no se pasa, el primer enlace de la portada)
let url = flag('url');
const goto = (u) => page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
if (!url) {
  const r = await goto('https://www.novibet.mx/apuestas-deportivas');
  console.log('portada:', r?.status());
  if (r?.status() === 403) { console.error('Cloudflare 403 en el perfil propio: resuelve el reto a mano en la ventana o usa --real'); await shot('cloudflare.png'); await new Promise((r) => setTimeout(r, 90000)); }
  await page.waitForTimeout(5000);
  url = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => a.href).find((h) => /\/apuestas-deportivas\/matches\/[^/]+\/e\d+$/.test(h)) ?? '');
  if (!url) { console.error('no encontré ningún enlace de partido en la portada'); await shot('home.png'); await finish(1); }
}
console.log('partido:', url);
const res = await goto(url);
console.log('estado:', res?.status());
await page.waitForTimeout(6000);
await shot('before.png');

const loggedIn = async () => page.evaluate(() => !/Iniciar sesi[oó]n/i.test(document.body.innerText));
if (LOGIN_WAIT_S > 0 && !(await loggedIn())) {
  console.log(`>>> Inicia sesión TÚ en la ventana (tienes ${LOGIN_WAIT_S}s). No toques nada más; yo espero.`);
  for (let i = 0; i < LOGIN_WAIT_S / 3 && !(await loggedIn()); i++) await page.waitForTimeout(3000);
  console.log(await loggedIn() ? 'sesión detectada' : 'no se detectó sesión; sigo anónimo');
  await goto(url);
  await page.waitForTimeout(5000);
}
// banner de cookies (perfil propio nuevo): tapa el cupón; es el botón "Aceptar" del propio banner
const cookieOk = page.getByRole('button', { name: 'Aceptar', exact: true });
if (await cookieOk.count().catch(() => 0)) { await cookieOk.first().click({ timeout: 3000 }).catch(() => undefined); await page.waitForTimeout(1000); }
const noThanks = page.getByText('No, gracias', { exact: true });
if (await noThanks.count().catch(() => 0)) await noThanks.first().click({ timeout: 2000 }).catch(() => undefined);
save('before.html', await page.content());

// 2. cuotas: los botones reales son <sb-market-bet-item class="marketDisplay_item"> dentro de <app-event-marketview>
// (caption + precio). NO los de los combos prearmados "NoviApuestas" (footer_odds / bbChain_*): esos son apuestas combinadas.
const ITEM = 'app-event-marketview sb-market-bet-item.marketDisplay_item';
await page.waitForSelector(ITEM, { timeout: 20000 }).catch(() => undefined);
const candidates = await page.locator(ITEM).evaluateAll((els) =>
  els.slice(0, 60).map((el, i) => ({
    i,
    caption: el.querySelector('.marketBetItem_caption')?.textContent?.trim() ?? '',
    price: el.querySelector('.marketBetItem_price')?.textContent?.trim() ?? '',
    selected: !!el.querySelector('.marketBetItem.selected'),
    market: el.closest('app-event-marketview')?.querySelector('app-bet-title')?.textContent?.trim().slice(0, 60) ?? '',
    html: el.outerHTML.slice(0, 700),
  })),
);
save('candidates.json', candidates);
console.log(`${candidates.length} cuotas; primeras:`, candidates.slice(0, 4).map((c) => `${c.market} | ${c.caption} | ${c.price}`));
const pick = candidates.find((c) => /^Más de 2\.5$/.test(c.caption) && !PLACE_TEXT.test(c.caption)) ?? candidates.find((c) => !PLACE_TEXT.test(c.caption));
if (!pick) { console.error('ninguna cuota candidata segura'); await finish(1); }
const el = page.locator(ITEM).nth(pick.i);
if (pick.selected) {
  console.log(`«${pick.market} · ${pick.caption}» ya está en el cupón (un toggleitem más la QUITARÍA): no se pulsa`);
} else {
  console.log(`clic en «${pick.market} · ${pick.caption}» (${pick.price})`);
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await el.click({ timeout: 8000 }).catch((e) => console.log('clic falló:', String(e).slice(0, 160)));
  await page.waitForTimeout(4000);
}
// el cupón arranca colapsado ("Boleto N" abajo a la derecha): se expande pulsando su título (no la papelera ni el cierre)
const title = page.locator('app-betslip .betslipHeader_titleCaptionContainer').first();
if (await title.count().catch(() => 0)) { await title.click({ timeout: 4000 }).catch((e) => console.log('expandir falló:', String(e).slice(0, 100))); await page.waitForTimeout(2500); }
const noThanks2 = page.getByText('No, gracias', { exact: true });
if (await noThanks2.count().catch(() => 0)) await noThanks2.first().click({ timeout: 2000 }).catch(() => undefined);
await shot('after_click.png');

// 3. el cupón: paneles y campos de monto visibles
const slip = await page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const panels = Array.from(document.querySelectorAll('*')).filter((el) => /slip|coupon|ticket/i.test(el.tagName) || /betslip|coupon|bet-slip|slip/i.test(String(el.className)) || /slip/i.test(el.getAttribute('data-testid') ?? '') || /slip/i.test(el.id)).filter((el) => !/prebuilt/i.test(el.tagName + el.className)).filter(vis).slice(0, 6).map((el) => ({ tag: el.tagName, cls: String(el.className).slice(0, 140), id: el.id, text: (el.innerText || '').slice(0, 600), html: el.outerHTML.slice(0, 3500) }));
  const inputs = Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"]')).filter(vis).map((el) => ({ tag: el.tagName, type: el.getAttribute('type'), name: el.getAttribute('name'), placeholder: el.getAttribute('placeholder'), inputmode: el.getAttribute('inputmode'), aria: el.getAttribute('aria-label'), testid: el.getAttribute('data-testid'), cls: String(el.className).slice(0, 100), value: el.value ?? el.textContent, parent: String(el.parentElement?.className ?? '').slice(0, 100) }));
  const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(vis).map((b) => (b.innerText || '').trim().replace(/\s+/g, ' ')).filter((t) => t && t.length < 60);
  return { panels, inputs, buttons: [...new Set(buttons)].slice(0, 60) };
});
save('slip_dom.json', slip);
console.log(`cupón: ${slip.panels.length} paneles, ${slip.inputs.length} campos visibles`, slip.inputs.map((i) => `${i.tag}[${i.placeholder ?? i.aria ?? i.name ?? ''}]`));
console.log('botones visibles (nunca se pulsan los de colocar):', slip.buttons.filter((t) => PLACE_TEXT.test(t)));

// 4. monto (solo si se pidió): se escribe en el campo del cupón; no se pulsa nada de apostar
if (STAKE) {
  const field = page.locator('app-betslip input.betslipInput_display:visible').first();
  if (!(await field.count())) {
    console.log('--stake: no hay campo de monto visible (¿cupón colapsado o sin selecciones?)');
  } else {
    // fill() NO sirve (deja el valor a la vista pero no dispara saveamounts: Apostar sigue gris) y teclear de corrido
    // tampoco (cada tecla dispara un saveamounts y su respuesta re-renderiza el campo: con "10" quedó guardado 1).
    // Se pulsa un dígito y se espera la respuesta de su saveamounts antes del siguiente.
    await field.click({ timeout: 4000 }).catch(() => {});
    await page.keyboard.press('Meta+A').catch(() => {});
    for (const ch of String(STAKE)) {
      const saved = page.waitForResponse((r) => /saveamounts/.test(r.url()), { timeout: 6000 }).catch(() => null);
      await page.keyboard.press(ch);
      await saved;
      await page.waitForTimeout(400);
    }
    console.log(`escribí ${STAKE} dígito a dígito en el campo del cupón`);
    await page.waitForTimeout(3500);
    await page.keyboard.press('Tab').catch(() => {}); // blur: algunas UIs mandan el monto al salir del campo
    await page.waitForTimeout(2500);
  }
  await shot('after_stake.png');
  save('slip_after_stake.json', await page.evaluate(() => ({ stake: document.querySelector('app-betslip input.betslipInput_display')?.value ?? null, text: (document.querySelector('app-betslip')?.innerText ?? '').slice(0, 1500), html: (document.querySelector('app-betslip .betslip_dialog')?.outerHTML ?? '').slice(0, 9000) })));
}

save('after.html', await page.content());
await finish(0);
