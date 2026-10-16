/**
 * qb apostar — arma una apuesta (sencilla o parlay) escrita a mano en Playdoit, Ivibet, Betway y Novibet.
 *
 *   bet  (o qb apostar)                         menú: 1 apuesta sencilla · 2 parlay; pide las selecciones
 *   qb apostar parlay "Palmeiras más de 4.5 córners" "Palmeiras menos de 3.5 goles" [--monto 100] [--casa ambas]
 *   qb apostar apuesta "Atlas +0.5" --casa ivibet
 *   qb apostar parlay "Necaxa gana" "Pumas más de 0.5 goles" --casa novibet   (Novibet solo se usa si se pide por nombre)
 *
 * Lee el texto sin modelo de lenguaje (src/cli/ticket-text.ts), busca el partido y la cuota en cada casa
 * (solo lectura), muestra qué encontró y, con tu visto bueno, deja la selección en el cupón: Playdoit y Betway en
 * su ventana del navegador, Ivibet en tu cupón real (se ve en la app). NUNCA confirma ni gasta: el clic final de
 * "Apostar" es tuyo. Dos selecciones del mismo partido no se combinan en parlay (ni en Playdoit ni aquí
 * en Ivibet): se avisa y no se arma nada a medias.
 *
 * El resolver/armar en sí (corregir equipos, elegir partido, cotizar en cada casa, armar lo elegido) vive en
 * src/cli/ticket-resolve.ts (`prepareTicketCore`), compartido con el endpoint HTTP `POST /v2/ticket/prepare`
 * (src/service/http-server.ts). Este archivo solo hace lo interactivo (menú, preguntas) y decide CÓMO se
 * consigue cada casa (motor propio o el del servicio 24/7 ya corriendo; cupones de Ivibet/Betway).
 */
import readline from 'node:readline';
import { buildSystem, openStores } from '../app/system.js';
import { BetwaySlip } from '../books/betway/slip.js';
import { IvibetSlip } from '../books/ivibet/slip.js';
import { NovibetSlip } from '../books/novibet/slip.js';
import { loadConfig } from '../config/config.js';
import type { Bet } from '../model/bet.js';
import { SPORTS, type SportKey } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import { createLogger } from '../observability/logger.js';
import { SPORT_IDS } from '../altenar/enums.js';
import { interpretationLines, parseCasas, prepareTicketCore, type EventLike, type PlaydoitHandle, type TicketEngineHandles } from './ticket-resolve.js';
import { buildTicket, parseTicketType, type TicketType } from './ticket-text.js';
import { c, print } from './format.js';

type Opts = Record<string, string | boolean | undefined>;

/** Líneas de stdin una a una (sirve en terminal y con tubería). */
function lineReader() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  rl.on('SIGINT', () => process.emit('SIGINT'));
  const it = rl[Symbol.asyncIterator]();
  return {
    async next(prompt?: string): Promise<string | undefined> {
      if (prompt) process.stdout.write(prompt);
      const r = await it.next();
      return r.done ? undefined : r.value;
    },
    close: () => rl.close(),
  };
}

/**
 * Playdoit a través del servicio 24/7 (`qb run`/`qb serve`) cuando ya está en marcha: comparte su ventana de navegador,
 * así que `bet` no abre otra; usa su HTTP local (vista previa, cupón y lista de partidos).
 */
class ServicePlaydoit {
  private readonly base: string;
  constructor(private readonly cfg: { host: string; port: number; token?: string }) {
    this.base = `http://${cfg.host}:${cfg.port}`;
  }
  private async call<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown, timeoutMs = 60_000): Promise<T> {
    const res = await fetch(this.base + path, { method, headers: { 'content-type': 'application/json', ...(this.cfg.token ? { authorization: `Bearer ${this.cfg.token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`servicio ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }
  /** ¿Está en marcha? */
  async running(): Promise<boolean> {
    try { await this.call('/v1/health', 'GET', undefined, 1500); return true; } catch { return false; }
  }
  /** ¿Es una versión que entiende lo que `bet` pide (lista de partidos, vista previa)? Las anteriores responden 404. */
  async supported(): Promise<boolean> {
    try { await this.events('soccer'); return true; } catch { return false; }
  }
  async events(sport: SportKey): Promise<EventLike[]> {
    return (await this.call<{ events: EventLike[] }>(`/v2/events?sport=${sport}`, 'GET', undefined, 10_000)).events;
  }
  dryRun(bet: Bet): Promise<BetResult> { return this.call<BetResult>('/v2/bets/prepare?dryRun=1', 'POST', bet); }
  arm(bet: Bet): Promise<BetResult> { return this.call<BetResult>('/v2/bets/prepare', 'POST', bet, 120_000); }
  async clear(): Promise<void> { await this.call('/v1/betslip/clear', 'POST', {}, 30_000); }
}

export async function apostarCommand(a: string[], o: Opts): Promise<void> {
  const io = lineReader();
  try {
    await run(a, o, io);
  } finally {
    io.close();
    // todo quedó cerrado; si algún handle residual (navegador, sqlite) retuviera el proceso, no esperar
    setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref();
  }
}

async function run(a: string[], o: Opts, io: ReturnType<typeof lineReader>): Promise<void> {
  const sport = (typeof o.sport === 'string' ? o.sport : 'soccer') as SportKey;
  if (!SPORTS.includes(sport)) throw new Error(`deporte inválido (${SPORTS.join(', ')})`);
  const tty = !!process.stdin.isTTY;

  // 1) tipo
  let type = parseTicketType(a[0]);
  let lines = a.slice(type ? 1 : 0).flatMap((x) => x.split('\n')).map((x) => x.trim()).filter(Boolean);
  if (!type && tty) print([c.bold('\nQuantumBet · armar una apuesta'), '  1) Apuesta sencilla', '  2) Parlay (combinada)', '  0) Salir']);
  while (!type) {
    const w = await io.next(tty ? 'Opción: ' : 'Tipo (apuesta / parlay): ');
    if (w === undefined) throw new Error('uso: qb apostar <apuesta|parlay> "selección" ["selección" …]');
    if (w.trim() === '0') return;
    type = w.trim() === '1' ? 'single' : w.trim() === '2' ? 'parlay' : parseTicketType(w);
    if (!type) print(c.yellow('Elige 1 (apuesta sencilla) o 2 (parlay).'));
  }

  // 2) selecciones (una por línea; vacía = listo)
  const readSelections = async (hint: string) => {
    if (tty) print(c.dim(hint));
    for (;;) {
      const l = await io.next(tty ? '  - ' : undefined);
      if (l === undefined || !l.trim()) break;
      lines.push(l.trim());
    }
  };
  if (!lines.length) await readSelections(type === 'parlay' ? 'Escribe cada selección y Enter, ej. "Fluminense más de 0.5 goles" o "Fluminense rango 1-3 goles". Línea vacía para terminar:' : 'Escribe la selección, ej. "Fluminense vs Palmeiras más de 0.5 goles", y Enter (línea vacía para terminar):');

  // 3) monto (opcional). Si en vez de un número llega otra selección (se pegó otra línea tras la vacía), se agrega y se sigue.
  let stake: number | undefined;
  let montoRaw = typeof o.monto === 'string' ? o.monto : undefined;
  for (let tries = 0; tty && montoRaw === undefined && tries < 8; tries++) {
    const ans = await io.next('Monto en MXN (Enter = sin monto): ');
    if (ans === undefined || !ans.trim()) { montoRaw = ''; break; }
    if (Number.isFinite(Number(ans.trim().replace(/[$\s]/g, '').replace(',', '.')))) { montoRaw = ans; break; }
    if (/\p{L}{3,}/u.test(ans)) {
      lines.push(ans.trim());
      await readSelections('Eso parece otra selección: la agregué. ¿Alguna más? (línea vacía para seguir al monto)');
      continue;
    }
    print(c.yellow('Escribe solo el número, ej. 100 (o Enter para no poner monto).'));
  }
  if (montoRaw?.trim()) {
    stake = Number(montoRaw.trim().replace(/[$\s]/g, '').replace(',', '.'));
    if (!Number.isFinite(stake) || stake <= 0) throw new Error(`monto inválido: "${montoRaw}"`);
  }

  // 4) interpretar (local, sin red)
  const stores = openStores();
  let t = buildTicket(type as TicketType, lines, sport, stores.normalizer, { stake });
  if (!t.bet) {
    print([c.bold('No pude armar la apuesta:'), ...t.errors.map((e) => `✗ ${e}`)]);
    process.exitCode = 1;
    return;
  }
  let bet: Bet = t.bet;
  print(interpretationLines(bet, t, stake));

  // 5) casas
  const casa = typeof o.casa === 'string' ? o.casa.toLowerCase() : undefined;
  const wanted = parseCasas(casa);
  const cfg = loadConfig();
  // si el servicio 24/7 ya está en marcha tiene la ventana de Playdoit: se usa a través de él (no se abre otra)
  let remote: ServicePlaydoit | undefined;
  if (wanted.includes('playdoit')) {
    const svc = new ServicePlaydoit(cfg.http);
    if (await svc.running()) {
      if (await svc.supported()) { remote = svc; print(c.dim('El servicio de QuantumBet está activo: Playdoit se usa a través de él (en su ventana).')); }
      else print(c.yellow('⚠ El servicio en marcha es de una versión anterior y no deja usar Playdoit desde aquí: sigo sin Playdoit. (`tools/service.sh restart` lo actualiza.)'));
    }
  }
  const useLocalPlaydoit = wanted.includes('playdoit') && !remote && !(await new ServicePlaydoit(cfg.http).running());
  const hasPlaydoit = !!remote || useLocalPlaydoit;
  const books = wanted.filter((b) => b !== 'playdoit' || hasPlaydoit);
  if (!books.length) { print(c.red('✗ Solo pediste Playdoit y no está disponible ahora (servicio en marcha de una versión anterior).')); process.exitCode = 1; return; }
  print(c.dim('\nBuscando en las casas (solo lectura)…'));
  // el detalle del motor va al archivo de log (logs/engine-*.log), no a la terminal
  const sys = await buildSystem({ telegram: false, http: false, engine: useLocalPlaydoit, log: createLogger({ level: cfg.logLevel, dir: cfg.logDir, console: false }) });
  const slip = wanted.includes('ivibet') ? new IvibetSlip({ log: sys.log }) : undefined;
  const bslip = wanted.includes('betway') ? new BetwaySlip({ log: sys.log }) : undefined;
  // Novibet: una sola ventana (perfil propio) lee el feed y arma el cupón; nada se abre hasta la primera lectura
  const nslip = wanted.includes('novibet') ? new NovibetSlip({ log: sys.log, banner: process.env.QB_NOVIBET_BANNER ?? 'AGENTE «JORNADA» · QuantumBet' }) : undefined;
  const shutdown = async () => {
    await slip?.close().catch(() => undefined);
    await bslip?.close().catch(() => undefined);
    await nslip?.close().catch(() => undefined);
    await sys.stop().catch(() => undefined);
  };
  try {
    const playdoitHandle: PlaydoitHandle | undefined = remote
      ? { label: 'servicio', events: (s) => remote!.events(s), dryRun: (b) => remote!.dryRun(b), arm: (b) => remote!.arm(b) }
      : sys.engine
      ? { label: 'motor', events: async (s) => sys.engine!.index.bySport(SPORT_IDS[s]), dryRun: (b) => sys.engine!.prepareBet(b, { dryRun: true }), arm: (b) => sys.engine!.prepareBet(b) }
      : undefined;
    const engines: TicketEngineHandles = { playdoit: playdoitHandle, ivibetSlip: slip, betwaySlip: bslip, novibetSlip: nslip };
    const result = await prepareTicketCore({ bet, ticket: t, lines, type: type as TicketType, sport, stake, wanted, casaRaw: casa, tty, io, stores, engines, log: sys.log, emit: print });
    if (result.abort) { process.exitCode = 1; return; }

    // mantener la ventana de Playdoit (motor propio), de Betway o de Novibet viva mientras confirmas
    if (result.heldPlaydoit || result.heldBetway || result.heldNovibet) {
      const where = [result.heldPlaydoit && 'Playdoit', result.heldBetway && 'Betway', result.heldNovibet && 'Novibet'].filter(Boolean).join(' y ');
      print(c.dim(tty ? `Deja esta terminal abierta mientras confirmas en ${where}. Enter = vaciar los cupones y salir · Ctrl+C = salir (Ivibet se queda en tu cupón).` : 'Ctrl+C para salir.'));
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve());
        if (tty) void io.next().then((l) => { if (l !== undefined) { void (async () => { await Promise.resolve(remote ? remote.clear() : sys.engine?.clearSlipFor(result.bet!.requestId)).catch(() => false); if (result.ivibetAdded.length) await slip?.remove(result.ivibetAdded).catch(() => undefined); if (result.betwayAdded.length) await bslip?.remove(result.betwayAdded).catch(() => undefined); if (result.novibetAdded.length) await nslip?.clear().catch(() => undefined); print('Cupones vaciados.'); resolve(); })(); } });
      });
    }
  } finally {
    await shutdown();
  }
}
