/**
 * Interfaz web mínima para meter jugadas en el cupón de Novibet: pegas jugadas (una por línea, o directo la tabla de
 * un tipster), ves lo que se entendió, pulsas «Meter apuestas» y se arma la sencilla o el parlay en una ventana del
 * navegador (Bet Builder cuando hay ≥2 piernas del mismo partido). JAMÁS pulsa «Apostar»: ese clic es de la persona.
 *
 *   npm run novibet:ui            → http://127.0.0.1:8790   (solo escucha en esta máquina)
 *   npm run novibet:ui -- --port=8791 --profile=.profile-novibet
 *
 * Camino directo y ligero: no levanta el motor completo ni el catálogo multicasa; lee el feed de Novibet por la misma
 * ventana donde arma el cupón (src/books/novibet/picks.ts). La ventana se abre al cargar la página, para que el primer
 * «Meter apuestas» ya la encuentre lista.
 */
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { listMatches } from '../books/novibet/feed.js';
import { buildSlip, checkLegs, extractPicks, resolvePicks, type PickRequest, type ResolvedPick } from '../books/novibet/picks.js';
import { NovibetSlip } from '../books/novibet/slip.js';

const flag = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const PORT = Number(flag('port') ?? process.env.NOVIBET_UI_PORT ?? 8790);
const PROFILE = flag('profile') ?? process.env.NOVIBET_UI_PROFILE ?? '.profile-novibet-bb';
const PAGE = fs.readFileSync(fileURLToPath(new URL('../service/novibet-ui.html', import.meta.url)), 'utf8');

// el rótulo amarillo arriba al centro identifica ESTA ventana entre las demás que haya abiertas (los clics lo atraviesan)
const slip = new NovibetSlip({ profileDir: PROFILE, banner: 'AGENTE «UI» · QuantumBet · meter apuestas' });
const log = (m: string) => console.log(`${new Date().toLocaleTimeString('es-MX')}  ${m}`);

let browser: 'cerrado' | 'abriendo' | 'listo' | 'error' = 'cerrado';
let browserError = '';
/** Abre la ventana (y valida Cloudflare) leyendo el listado de hoy; se llama al cargar la página. */
function warm(): void {
  if (browser === 'abriendo' || browser === 'listo') return;
  browser = 'abriendo';
  browserError = '';
  listMatches(slip, 0).then(
    () => { browser = 'listo'; log('ventana de Novibet lista'); },
    (e) => { browser = 'error'; browserError = e instanceof Error ? e.message : String(e); log(`no se pudo abrir Novibet: ${browserError}`); },
  );
}

const americanToDecimal = (a: number) => (a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a));
const r2 = (x: number) => Math.round(x * 100) / 100;

const legView = (r: ResolvedPick) =>
  r.ok
    ? { ok: true, row: r.req.row, event: r.event.name, competition: r.event.competition, minutes: r.event.minutes, market: r.marketCaption, selection: r.pick.caption, price: r.price, tableOdds: r.req.odds ?? null, warnings: r.warnings, notes: r.notes }
    : { ok: false, row: r.req.row, error: r.error, options: r.options ?? null };

async function meter(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ex = extractPicks(String(body.text ?? ''));
  const stake = Number(body.stake) > 0 ? Number(body.stake) : undefined;
  const mode = body.mode === 'single' || body.mode === 'parlay' ? body.mode : 'auto';
  if (!ex.picks.length) return { ok: false, error: 'No encontré ninguna jugada en el texto.', skipped: ex.skipped, legs: [] };

  // partido elegido en la lista para una jugada ambigua: fila → eventId
  const choices: Record<string, number> = {};
  if (body.choices && typeof body.choices === 'object') for (const [row, id] of Object.entries(body.choices as Record<string, unknown>)) if (Number.isInteger(Number(id)) && Number(id) > 0) choices[row] = Number(id);

  const resolved = await resolvePicks(slip, ex.picks, { choices });
  const legs = resolved.map(legView);
  const failed = resolved.filter((r) => !r.ok).length;
  const toChoose = resolved.filter((r) => !r.ok && r.options?.length).length;
  if (failed && toChoose === failed) return { ok: false, choose: true, error: `${toChoose === 1 ? 'Una jugada coincide' : `${toChoose} jugadas coinciden`} con varios partidos: elige el correcto en la lista y se mete solo.`, skipped: ex.skipped, legs };
  if (failed) return { ok: false, error: `${failed} jugada${failed > 1 ? 's' : ''} no se pudo${failed > 1 ? 'ieron' : ''} resolver: no armé nada para no dejar el cupón a medias.`, skipped: ex.skipped, legs };
  const ok = resolved.filter((r): r is Extract<ResolvedPick, { ok: true }> => r.ok);
  const closed = ok.filter((r) => !r.available);
  if (closed.length) return { ok: false, error: `Novibet marca como no disponible: ${closed.map((c) => `${c.event.name} ${c.pick.caption}`).join(', ')}.`, skipped: ex.skipped, legs };

  const check = checkLegs(ok);
  if (check.impossible.length) return { ok: false, error: `Esas jugadas no pueden cumplirse juntas: ${check.impossible.join('; ')}.`, skipped: ex.skipped, legs };

  log(`armando ${ok.length} selección(es), monto ${stake ?? '—'}, modo ${mode}`);
  try {
    const built = await buildSlip(slip, ok.map((r) => r.pick), { stake, mode });
    const v = built.view;
    const house = v.parleyAmerican ? r2(americanToDecimal(Number(v.parleyAmerican))) : v.betBuilders.length === 1 ? r2(americanToDecimal(Number(v.betBuilders[0]!.american))) : undefined;
    return {
      ok: true,
      legs,
      skipped: ex.skipped,
      mode: built.mode,
      betBuilder: built.betBuilder,
      stake: built.stake ?? null,
      stakeOk: built.stakeOk ?? null,
      redundant: check.redundant,
      houseDecimal: house ?? null,
      productDecimal: r2(ok.reduce((p, r) => p * r.price, 1)),
      slip: { text: v.text, parleyAmerican: v.parleyAmerican ?? null, betBuilders: v.betBuilders, combinable: v.combinable },
    };
  } catch (e) {
    await slip.clear().catch(() => undefined); // un cupón a medias engaña: se vacía
    const msg = e instanceof Error ? e.message : String(e);
    log(`falló el armado: ${msg}`);
    return { ok: false, error: `${msg}. Vacié el cupón para no dejarlo a medias.`, skipped: ex.skipped, legs };
  }
}

const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 200_000) reject(new Error('cuerpo demasiado grande')); });
    req.on('end', () => { try { resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {}); } catch { reject(new Error('JSON inválido')); } });
  });

const send = (res: http.ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

let busy = false;
const server = http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/') { warm(); return send(res, 200, PAGE, 'text/html; charset=utf-8'); }
    if (req.method === 'GET' && path === '/api/estado') {
      warm();
      // ¿hay sesión? (hace falta para apostar, no para armar el cupón); no se consulta mientras se está armando algo
      let logueado: boolean | null = null;
      if (browser === 'listo' && !busy) logueado = await slip.panelText().then((t) => !/Iniciar sesi[oó]n/i.test(t), () => null);
      return send(res, 200, { browser, error: browserError || null, profile: PROFILE, logueado });
    }
    if (req.method === 'POST' && path === '/api/extract') {
      const b = await readBody(req);
      const ex = extractPicks(String(b.text ?? ''));
      return send(res, 200, { picks: ex.picks.map((p: PickRequest) => ({ row: p.row, teams: p.teams, home: p.home ?? null, away: p.away ?? null, kind: p.kind, period: p.period ?? 'full', team: p.team ?? null, wholeMatch: !!p.wholeMatch, side: p.side, line: p.line, odds: p.odds ?? null, note: p.note ?? null })), skipped: ex.skipped });
    }
    if (req.method === 'POST' && path === '/api/meter') {
      if (busy) return send(res, 409, { ok: false, error: 'Ya estoy armando otra apuesta; espera a que termine.' });
      busy = true;
      try { return send(res, 200, await meter(await readBody(req))); } finally { busy = false; }
    }
    if (req.method === 'POST' && path === '/api/limpiar') { await slip.clear(); return send(res, 200, { ok: true }); }
    return send(res, 404, { error: 'no existe' });
  } catch (e) {
    return send(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  log(`Novibet · meter apuestas → http://127.0.0.1:${PORT}   (perfil ${PROFILE}; nunca se pulsa «Apostar»)`);
});
const bye = () => { void slip.close().finally(() => process.exit(0)); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
