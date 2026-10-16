/**
 * Controlador de UNA ventana viva de Novibet para armar el cupón pick por pick: selecciones, "Crear Bet Builder" y,
 * si se pide, el monto. JAMÁS pulsa "Apostar": la persona revisa y apuesta ella misma en esa ventana (y es ella quien
 * inicia sesión, a mano). Va encima de `NovibetSlip` (src/books/novibet/slip.ts, que trae el guardia de red y el
 * chequeo de NOVIBET_PLACE_TEXT antes de cada clic); lo único propio es Bet Builder.
 *
 * El cupón de Novibet no persiste entre cargas de página, así que hace falta UN proceso que mantenga la ventana
 * abierta entre pick y pick. Se le habla por un archivo de comandos (una línea JSON por comando) y responde en otro:
 *
 *   npx tsx tools/novibet_armar.mts --cmd=<cmd.jsonl> --out=<out.jsonl> [--profile=.profile-novibet-bb]
 *
 *   {"id":1,"op":"add","picks":[{"eventId":48179172,"url":"https://www.novibet.mx/apuestas-deportivas/matches/<slug>/e48179172","marketId":1749277852,"caption":"Más de 1.5","alias":"GOALS"}]}
 *   {"id":2,"op":"bb"}                 → pulsa "Crear Bet Builder" (≥2 selecciones del mismo partido ya en el cupón)
 *   {"id":3,"op":"stake","amount":10}  → escribe el monto en el cupón (no lo confirma)
 *   {"id":4,"op":"view"} | {"op":"home"} (inicio + rótulo verde) | {"op":"estado"} (¿hay sesión?) | {"op":"clear"} | {"op":"release"} | {"op":"shot","file":"/ruta.png"} | {"op":"quit"}
 *
 * `release` levanta el guardia de red para que el clic final de la PERSONA en "Apostar" no sea bloqueado; cualquier
 * `add`/`clear`/`bb` posterior lo vuelve a poner antes de tocar nada.
 */
import fs from 'node:fs';
import type { Page } from 'playwright';
import { NovibetSlip, type NovibetPick } from '../src/books/novibet/slip.js';

const flag = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const CMD = flag('cmd');
const OUT = flag('out');
if (!CMD || !OUT) {
  console.error('uso: npx tsx tools/novibet_armar.mts --cmd=<cmd.jsonl> --out=<out.jsonl> [--profile=.profile-novibet-bb]');
  process.exit(1);
}
fs.writeFileSync(CMD, fs.existsSync(CMD) ? fs.readFileSync(CMD) : '');
const reply = (o: unknown) => fs.appendFileSync(OUT, JSON.stringify(o) + '\n');

const slip = new NovibetSlip({ profileDir: flag('profile') ?? '.profile-novibet-bb' });
// `open()` es privado en NovibetSlip: aquí hace falta la página para el botón "Crear Bet Builder", que la clase aún no
// cubre. Parche de herramienta hasta que exista NovibetSlip.createBetBuilder().
const pageOf = (): Promise<Page> => (slip as unknown as { open(): Promise<Page> }).open();

const american = (t: string): number => {
  const n = Number(t);
  return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
};

/** «Crear Bet Builder» una vez por partido con ≥2 piernas (NovibetSlip.createBetBuilders, que ya vigila cada clic). */
async function crearBetBuilder(): Promise<Record<string, unknown>> {
  const v = await slip.createBetBuilders();
  const m = v.text.match(/Creador de apuestas\s*\((\d+)\/(\d+)\)\s*([+-]\d+)/i);
  if (!m) return { ok: false, error: 'no se ve el Bet Builder armado en el cupón', text: v.text.slice(0, 400) };
  return { ok: true, piernas: Number(m[1]), maximo: Number(m[2]), americana: m[3], decimal: Number(american(m[3]!).toFixed(2)), text: v.text.slice(0, 400) };
}

/** Lleva la ventana al inicio de Novibet, la trae al frente y le pone un rótulo verde para distinguirla de otras. */
async function home(): Promise<Record<string, unknown>> {
  const page = await pageOf();
  await page.goto('https://www.novibet.mx/apuestas-deportivas', { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.waitForTimeout(3000);
  await page.bringToFront();
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.textContent = 'VENTANA DE CLAUDE · inicia sesión aquí (botón arriba a la derecha)';
    d.style.cssText = 'position:fixed;top:0;left:0;width:58%;z-index:2147483647;background:#16a34a;color:#fff;font:700 15px system-ui;text-align:center;padding:7px;pointer-events:none';
    document.body.appendChild(d);
    document.title = 'CLAUDE · Novibet — inicia sesión aquí';
  });
  const text = await slip.panelText();
  return { ok: true, logueado: !/Iniciar sesi[oó]n/i.test(text) };
}

async function run(c: Record<string, unknown>): Promise<Record<string, unknown>> {
  switch (c.op) {
    case 'add': return { ok: true, view: await slip.add(c.picks as NovibetPick[]) };
    case 'bb': return crearBetBuilder();
    case 'stake': return { ok: await slip.setStake(Number(c.amount), (c.mode as 'single' | 'parlay') ?? 'single'), amount: c.amount };
    case 'view': return { ok: true, view: await slip.view() };
    case 'home': return home();
    case 'estado': return { ok: true, logueado: !/Iniciar sesi[oó]n/i.test(await slip.panelText()) };
    case 'clear': await slip.clear(); return { ok: true };
    case 'release': slip.release(); return { ok: true, nota: 'guardia levantado: el clic de la persona en «Apostar» ya no se bloquea' };
    case 'shot': await slip.screenshot(String(c.file)); return { ok: true, file: c.file };
    default: return { ok: false, error: `op desconocida: ${String(c.op)}` };
  }
}

reply({ ev: 'listo', profile: slip.profileDir, nota: 'ventana abierta al primer comando; nunca se pulsa «Apostar»' });
let offset = 0;
for (;;) {
  const data = fs.readFileSync(CMD, 'utf8');
  const lines = data.slice(offset).split('\n');
  const complete = lines.slice(0, -1); // la última puede estar a medio escribir
  offset += complete.reduce((n, l) => n + l.length + 1, 0);
  for (const line of complete.filter((l) => l.trim())) {
    let c: Record<string, unknown>;
    try { c = JSON.parse(line); } catch (e) { reply({ ok: false, error: `JSON inválido: ${String(e)}` }); continue; }
    if (c.op === 'quit') { reply({ id: c.id, ok: true, ev: 'adiós' }); await slip.close(); process.exit(0); }
    try { reply({ id: c.id, op: c.op, ...(await run(c)) }); } catch (e) { reply({ id: c.id, op: c.op, ok: false, error: e instanceof Error ? e.message : String(e) }); }
  }
  await new Promise((r) => setTimeout(r, 400));
}
