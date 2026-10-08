/**
 * qb apostar — arma una apuesta (sencilla o parlay) escrita a mano en Playdoit, Ivibet y Betway.
 *
 *   bet  (o qb apostar)                         menú: 1 apuesta sencilla · 2 parlay; pide las selecciones
 *   qb apostar parlay "Palmeiras más de 4.5 córners" "Palmeiras menos de 3.5 goles" [--monto 100] [--casa ambas]
 *   qb apostar apuesta "Atlas +0.5" --casa ivibet
 *
 * Lee el texto sin modelo de lenguaje (src/cli/ticket-text.ts), busca el partido y la cuota en cada casa
 * (solo lectura), muestra qué encontró y, con tu visto bueno, deja la selección en el cupón: Playdoit y Betway en
 * su ventana del navegador, Ivibet en tu cupón real (se ve en la app). NUNCA confirma ni gasta: el clic final de
 * "Apostar" es tuyo. Dos selecciones del mismo partido no se combinan en parlay (ni en Playdoit ni aquí
 * en Ivibet): se avisa y no se arma nada a medias.
 */
import readline from 'node:readline';
import { buildSystem, openStores } from '../app/system.js';
import { priceOf } from '../app/compare.js';
import { eventUrl } from '../books/betway/client.js';
import { BetwayEngine, betwayInfoOf } from '../books/betway/engine.js';
import { BetwaySlip } from '../books/betway/slip.js';
import { IvibetEngine, ivibetRefsOf } from '../books/ivibet/engine.js';
import { IvibetSlip } from '../books/ivibet/slip.js';
import type { BookId } from '../books/types.js';
import { loadConfig } from '../config/config.js';
import { parlayConflicts } from '../engine/parlay.js';
import type { Bet } from '../model/bet.js';
import { KIND_LABEL, SPORTS, type SportKey } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import { availabilityLines, legLabel, price } from '../present/describe.js';
import { createLogger } from '../observability/logger.js';
import { localDay, localTime } from '../store/db.js';
import { registerTeamAliases } from '../catalog/aliases.js';
import { normalizeName, teamSimilarity } from '../catalog/normalize.js';
import { SPORT_IDS } from '../altenar/enums.js';
import { KNOWN_SCORE, rankTeams, replaceTeam, teamTexts, type TeamGuess } from './team-fix.js';
import { buildTicket, parseTicketType, type TicketBuild, type TicketType } from './ticket-text.js';
import { c, print } from './format.js';

type Opts = Record<string, string | boolean | undefined>;

const NAME: Record<string, string> = { playdoit: 'Playdoit', ivibet: 'Ivibet', betway: 'Betway' };
const ALL_BOOKS: BookId[] = ['playdoit', 'ivibet', 'betway'];

/** --casa playdoit | ivibet,betway | todas (por omisión) | ver (solo mirar, en todas) → casas donde buscar. */
function parseCasas(casa: string | undefined): BookId[] {
  if (!casa || ['todas', 'ambas', 'ambos', 'ver', 'ninguna'].includes(casa)) return ALL_BOOKS;
  const list = casa.split(/[,+\s]+/).filter(Boolean);
  const bad = list.filter((b) => !ALL_BOOKS.includes(b as BookId));
  if (bad.length) throw new Error(`--casa: ${ALL_BOOKS.join(' | ')} | todas | ver (solo mirar). No reconozco: ${bad.join(', ')}`);
  return list as BookId[];
}
const failed = (e: unknown) => ({ status: 'FAILED', type: 'single', legs: [], failedLegs: [], warnings: [], error: { code: 'ERROR', message: e instanceof Error ? e.message : String(e), stage: 'cli', retryable: false } }) as unknown as BetResult;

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

/** Lo mínimo de un partido que `bet` necesita del índice de Playdoit (el motor local o el servicio lo entregan igual). */
interface EventLike {
  startMs: number;
  champName: string;
  isLive: boolean;
  flags: { women: boolean; youth: boolean; reserve: boolean };
  home: { name: string };
  away: { name: string };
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

/**
 * El partido se resuelve una vez (Playdoit, que entiende "Palmeiras" a secas) y a Ivibet se le pide ESE partido
 * con ambos equipos y la hora: un nombre suelto casa peor ("Palmeiras" ≈ "Palmeira", "Las Palmas") que el par.
 */
function withEventsFrom(bet: Bet, r: BetResult | undefined): Bet {
  if (!r) return bet;
  return {
    ...bet,
    legs: bet.legs.map((leg, i) => {
      const ev = r.legs[i]?.resolved?.event ?? r.legs[i]?.event;
      if (!ev?.home || !ev.away) return leg;
      // la selección nombra al equipo como lo escribió el usuario ("aranaense"): se reemplaza por el nombre del mismo lado en el
      // partido ya resuelto, para que las otras casas no busquen un nombre mal escrito
      const named = leg.selection.team;
      const team = named ? (teamSimilarity(named, ev.home) >= teamSimilarity(named, ev.away) ? ev.home : ev.away) : undefined;
      return { ...leg, event: { ...leg.event, home: ev.home, away: ev.away, participants: undefined, ...(ev.startTime ? { startTime: ev.startTime } : {}) }, selection: { ...leg.selection, ...(team ? { team } : {}) } };
    }),
  };
}

/** Una pierna por evento: dos selecciones del mismo partido no se combinan (regla de src/engine/parlay.ts). */
function sameEventConflicts(bet: Bet, r: BetResult): string[] {
  if (bet.type !== 'parlay') return [];
  const legs = r.legs.filter((l) => l.status === 'RESOLVED' && l.resolved).map((l) => ({ index: l.index, eventId: l.resolved!.event.id, eventName: l.resolved!.event.name, oddId: l.resolved!.selection.oddId }));
  const groups = new Map<number, number[]>();
  for (const l of legs) groups.set(l.eventId, [...(groups.get(l.eventId) ?? []), l.index + 1]);
  const msgs = [...groups.entries()].filter(([, idx]) => idx.length > 1).map(([id, idx]) => `las selecciones ${idx.join(', ')} son del mismo partido ("${legs.find((l) => l.eventId === id)!.eventName}"): no se pueden combinar en un parlay`);
  // dos veces la misma cuota (sin ser del mismo partido) también se rechaza
  return msgs.length ? msgs : [...new Set(parlayConflicts(legs).map((e) => e.message))];
}

/** Mensajes del motor de Playdoit, en español. */
const esEngine = (m: string) => m.replace(/^legs? ([\d, ]+) (?:is|are) on the same event \("(.+?)"\): Playdoit cannot combine them in a parlay$/, (_x, idx: string, name: string) => `las selecciones ${idx} son del mismo partido ("${name}"): no se pueden combinar en un parlay`);

const STATUS_ES: Record<string, string> = { UNAVAILABLE: 'no disponible', NOT_FOUND: 'evento no encontrado', AMBIGUOUS: 'ambiguo', SUSPENDED: 'suspendida', INCOMPATIBLE: 'no combinable', REJECTED: 'cuota rechazada', ERROR: 'error' };

/** Piernas de un resultado: partido, mercado (con respaldo si la casa no devolvió el nombre) y cuota. */
function legLines(bet: Bet, r: BetResult): string[] {
  const out: string[] = [];
  r.legs.forEach((o, i) => {
    const leg = bet.legs[i];
    const res = o.resolved;
    const ev = res?.event.name ?? o.event?.name ?? '?';
    const n = r.legs.length > 1 ? `${i + 1}. ` : '';
    if (res) {
      const market = res.market.name.replace(/\s+/g, ' ').trim() || (leg ? `${KIND_LABEL[leg.market.kind]}${leg.selection.team ? ` · ${leg.selection.team}` : ''}` : '');
      out.push(`${o.status === 'RESOLVED' ? '•' : '✗'} ${n}${ev} — ${market}: ${res.selection.name} @ ${price(res.selection.priceDecimal)}${o.status !== 'RESOLVED' ? ` [${STATUS_ES[o.status] ?? o.status}]` : ''}`);
    } else {
      out.push(`✗ ${n}${o.event?.name ?? (leg ? legLabel(leg) : '?')} — ${leg ? legLabel(leg) : ''} [${STATUS_ES[o.status] ?? o.status}]`);
    }
    if (o.availability) for (const l of availabilityLines(o.availability)) out.push(`   ${l}`);
    else if (o.error && o.status !== 'RESOLVED') out.push(`   ${esEngine(o.error.message)}`);
  });
  if (!r.legs.length && r.error) out.push(`   ${r.error.code}: ${r.error.message}`);
  if (r.combined) out.push(`Momio combinado ${price(r.combined.priceDecimal)}`);
  return out;
}

function block(book: BookId, bet: Bet, r: BetResult, conflicts: string[], stake?: number): string[] {
  const ok = r.status === 'READY' && !conflicts.length;
  const out = [c.bold(`── ${NAME[book]} · ${ok ? c.green('disponible') : c.red('NO disponible')}`)];
  // se escribió solo el equipo: dejar claro QUÉ partido se eligió (el más próximo) y cuándo se juega
  const seen = new Set<number>();
  for (const l of r.legs) {
    const ev = l.resolved?.event ?? l.event;
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    if (ev.startTime) out.push(c.dim(`Partido: ${ev.name} · ${localDay(ev.startTime)} ${localTime(ev.startTime)}`));
  }
  out.push(...legLines(bet, r));
  for (const msg of conflicts) out.push(`✗ ${msg}`);
  const p = priceOf(book, r).price;
  if (ok && p && stake) out.push(c.dim(`Con $${stake}: pagaría $${(stake * p).toFixed(2)} (ganancia $${(stake * (p - 1)).toFixed(2)}) @ ${price(p)}`));
  return out;
}

const INFO_NOTE = /^(rango|las dos formas|más de|menos de)/;

/** Qué entendió el programa, línea por línea (y de qué línea escrita salió cada pierna). */
function showInterpretation(bet: Bet, t: TicketBuild, stake?: number): void {
  const out = [c.bold(`${bet.type === 'parlay' ? `PARLAY de ${bet.legs.length}` : 'APUESTA sencilla'}${stake ? ` · $${stake}` : ''}`)];
  let lastFrom: string | undefined;
  t.legs.forEach((l, i) => {
    if (l.from && l.from !== lastFrom) out.push(c.dim(`  «${l.from}»`));
    lastFrom = l.from;
    out.push(`${bet.legs.length > 1 ? `${i + 1}. ` : '• '}${l.text}  ${c.dim(`→ ${legLabel(l.leg)}`)}`);
    for (const n of l.notes) out.push(INFO_NOTE.test(n) ? c.dim(`     ↳ ${n}`) : c.yellow(`     ⚠ ${n}`));
  });
  print(out);
}

type Stores = ReturnType<typeof openStores>;

const FMT_DAY = (ms: number) => `${localDay(ms)} ${localTime(ms)}`;

/**
 * Un equipo sin rival ("Fluminense …") puede tener varios partidos próximos: se pregunta cuál (por omisión el más próximo) y
 * se fija el partido en las piernas (equipos + hora) SIN cambiar lo que se apuesta (el total del equipo sigue siendo del equipo).
 */
async function chooseEvents(bet: Bet, events: EventLike[], io: ReturnType<typeof lineReader>, tty: boolean): Promise<Bet> {
  const pick = new Map<string, EventLike>();
  const now = Date.now();
  for (const text of new Set(bet.legs.filter((l) => !(l.event.home && l.event.away) && (l.event.participants?.length ?? 0) === 1).map((l) => l.event.participants![0]!))) {
    const wantsWomen = /femenil|femenino|women|\(f\)|\bsub[- ]?\d{2}\b|\bu[- ]?\d{2}\b/i.test(text);
    const cands = events
      .filter((e) => !e.isLive && e.startMs > now - 3 * 3600_000 && (wantsWomen || !(e.flags.women || e.flags.youth || e.flags.reserve)))
      .filter((e) => Math.max(teamSimilarity(text, e.home.name), teamSimilarity(text, e.away.name)) >= KNOWN_SCORE)
      .sort((a, b) => a.startMs - b.startMs);
    if (cands.length < 2) continue;
    let chosen = cands[0]!;
    const rival = (e: EventLike) => (teamSimilarity(text, e.home.name) >= teamSimilarity(text, e.away.name) ? `${e.home.name} vs ${e.away.name}` : `${e.away.name} @ ${e.home.name}`);
    if (tty) {
      const shown = cands.slice(0, 6);
      print(['', `«${text}» juega varios partidos próximos. ¿Cuál?`, ...shown.map((e, i) => `  ${i + 1}) ${rival(e)} · ${FMT_DAY(e.startMs)} · ${e.champName}`)]);
      const ans = ((await io.next('Elige [Enter = 1, el más próximo]: ')) ?? '').trim();
      const n = ans === '' ? 1 : Number(ans);
      chosen = Number.isInteger(n) && n >= 1 && n <= shown.length ? shown[n - 1]! : cands[0]!;
    } else print(c.dim(`«${text}» juega ${cands.length} partidos próximos: se usa el más próximo (${rival(chosen)} · ${FMT_DAY(chosen.startMs)}).`));
    pick.set(text, chosen);
  }
  if (!pick.size) return bet;
  return {
    ...bet,
    legs: bet.legs.map((l) => {
      const ev = l.event.participants?.length === 1 && !(l.event.home && l.event.away) ? pick.get(l.event.participants[0]!) : undefined;
      return ev ? { ...l, event: { ...l.event, home: ev.home.name, away: ev.away.name, participants: undefined, startTime: new Date(ev.startMs).toISOString() } } : l;
    }),
  };
}

/**
 * Nombres de equipo que no se reconocen (errores de tipeo): se proponen los equipos que de verdad juegan pronto y
 * se pregunta; lo confirmado se recuerda como alias para la próxima vez. Sin terminal solo se acepta una sugerencia clara.
 */
async function fixTeams(lines: string[], bet: Bet, pool: string[], sport: SportKey, io: ReturnType<typeof lineReader>, tty: boolean, stores: Stores): Promise<{ lines: string[]; changed: boolean; abort?: string }> {
  let cur = lines;
  let changed = false;
  if (!pool.length) return { lines: cur, changed };
  for (const text of teamTexts(bet)) {
    // "santos flamengo" (dos equipos sin "vs"): si se parte en dos equipos conocidos, es ese partido
    const words = text.split(/\s+/);
    const split = words.length >= 2 && !rankTeams(text, pool).some((r) => r.score >= KNOWN_SCORE)
      ? words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')] as const).find(([l, r]) => (rankTeams(l, pool)[0]?.score ?? 0) >= KNOWN_SCORE && (rankTeams(r, pool)[0]?.score ?? 0) >= KNOWN_SCORE)
      : undefined;
    if (split) {
      cur = replaceTeam(cur, text, `${split[0]} vs ${split[1]}`);
      changed = true;
      print(c.dim(`Entendí «${text}» como el partido ${split[0]} vs ${split[1]}.`));
      continue;
    }
    const ranked = rankTeams(text, pool);
    if (ranked[0] && ranked[0].score >= KNOWN_SCORE) continue;
    if (!ranked.length) return { lines: cur, changed, abort: `no encontré ningún equipo parecido a "${text}" entre los partidos próximos: revisa cómo lo escribiste` };
    let pick: TeamGuess | undefined;
    if (tty) {
      print(['', `No encuentro «${text}». ¿Quisiste decir…?`, ...ranked.map((r, i) => `  ${i + 1}) ${r.name}`), '  0) ninguno (cancelar)']);
      const ans = ((await io.next('Elige [Enter = 1]: ')) ?? '0').trim();
      const n = ans === '' ? 1 : Number(ans);
      if (!Number.isInteger(n) || n < 1 || n > ranked.length) return { lines: cur, changed, abort: 'cancelado: ningún equipo elegido' };
      pick = ranked[n - 1];
    } else if (ranked[0]!.score >= 0.8 && (ranked.length === 1 || ranked[0]!.score - ranked[1]!.score >= 0.1)) pick = ranked[0];
    else return { lines: cur, changed, abort: `no reconozco "${text}". ¿Quisiste decir: ${ranked.map((r) => r.name).join(' · ')}?` };
    cur = replaceTeam(cur, text, pick!.name);
    changed = true;
    // lo confirmado se recuerda (alias validado) para que la próxima vez se entienda solo
    try {
      stores.aliases.add('team', sport, normalizeName(text).text, { name: normalizeName(pick!.name).text });
      registerTeamAliases(stores.aliases.validated('team').map((r) => ({ phrase: r.phrase_norm, target: String((r.target as { name?: string }).name ?? '') })).filter((x) => x.target));
    } catch { /* recordar es opcional */ }
    print(c.dim(`Entendí «${text}» como «${pick!.name}» (lo recordaré).`));
  }
  return { lines: cur, changed };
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
  showInterpretation(bet, t, stake);

  // 5) casas
  const casa = typeof o.casa === 'string' ? o.casa.toLowerCase() : undefined;
  const wanted = parseCasas(casa);
  const armNow = casa && !['todas', 'ambas', 'ambos', 'ver', 'ninguna'].includes(casa) ? wanted : casa === 'todas' || casa === 'ambas' || casa === 'ambos' ? wanted : undefined;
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
  const slip = books.includes('ivibet') ? new IvibetSlip({ log: sys.log }) : undefined;
  const bslip = books.includes('betway') ? new BetwaySlip({ log: sys.log }) : undefined;
  let iv: IvibetEngine | undefined;
  let bw: BetwayEngine | undefined;
  let heldPlaydoit = false;
  let armedInService = false;
  let heldBetway = false;
  const ivibetAdded: number[] = [];
  const betwayAdded: Array<{ eventId: number; outcomeId: number }> = [];
  const shutdown = async () => {
    await slip?.close().catch(() => undefined);
    await bslip?.close().catch(() => undefined);
    await iv?.stop().catch(() => undefined);
    await bw?.stop().catch(() => undefined);
    await sys.stop().catch(() => undefined);
  };
  try {
    // nombres mal escritos: proponer los equipos que sí juegan pronto (índice de Playdoit) y confirmar
    const upcoming: EventLike[] = remote ? await remote.events(sport).catch(() => []) : sys.engine ? sys.engine.index.bySport(SPORT_IDS[sport]) : [];
    if (hasPlaydoit) {
      const pool = upcoming.flatMap((e) => [e.home.name, e.away.name]);
      const fix = await fixTeams(lines, bet, pool, sport, io, tty, stores);
      if (fix.abort) { print(['', c.yellow(`✗ ${fix.abort}`)]); process.exitCode = 1; return; }
      if (fix.changed) {
        lines = fix.lines;
        t = buildTicket(type as TicketType, lines, sport, stores.normalizer, { stake });
        if (!t.bet) { print([c.bold('No pude armar la apuesta:'), ...t.errors.map((e) => `✗ ${e}`)]); process.exitCode = 1; return; }
        bet = t.bet;
        print('');
        showInterpretation(bet, t, stake);
      }
    }
    if (hasPlaydoit) {
      const chosen = await chooseEvents(bet, upcoming, io, tty);
      if (chosen !== bet) { bet = chosen; print(''); print(c.dim('Partido fijado: ' + [...new Set(bet.legs.filter((l) => l.event.home && l.event.away).map((l) => `${l.event.home} vs ${l.event.away}${l.event.startTime ? ` · ${FMT_DAY(Date.parse(l.event.startTime))}` : ''}`))].join(' · '))); }
    }
    const pd = remote ? await remote.dryRun(bet).catch(failed) : sys.engine ? await sys.engine.prepareBet(bet, { dryRun: true }).catch(failed) : undefined;
    let ivr: BetResult | undefined;
    let bwr: BetResult | undefined;
    // el índice de las otras casas solo cubre una ventana de horas: ajustarla al partido que halló Playdoit
    // (sin Playdoit, una semana) para que un partido de la próxima semana no salga "no encontrado"
    const starts = (pd?.legs ?? []).map((l) => Date.parse(l.resolved?.event.startTime ?? l.event?.startTime ?? '')).filter(Number.isFinite);
    const hours = starts.length ? Math.min(24 * 14, Math.max(48, Math.ceil((Math.max(...starts) - Date.now()) / 3_600_000) + 6)) : hasPlaydoit ? 48 : 24 * 7;
    if (books.includes('ivibet')) {
      iv = new IvibetEngine({ windowHours: hours, refreshMs: 0 }, sys.log);
      ivr = await iv.prepareBet(withEventsFrom(bet, pd), { dryRun: true }).catch(failed);
    }
    if (books.includes('betway')) {
      // una casa tras otra, sin ráfagas: Betway limita si se le pide mucho de golpe
      bw = new BetwayEngine({ windowHours: hours, warmSports: [], refreshMs: 0 }, sys.log);
      bwr = await bw.prepareBet(withEventsFrom(bet, pd), { dryRun: true }).catch(failed);
    }
    const quotes: Array<{ book: BookId; r: BetResult; conflicts: string[]; ok: boolean }> = [];
    if (pd) quotes.push({ book: 'playdoit', r: pd, conflicts: [], ok: pd.status === 'READY' });
    if (ivr) { const conflicts = sameEventConflicts(bet, ivr); quotes.push({ book: 'ivibet', r: ivr, conflicts, ok: ivr.status === 'READY' && !conflicts.length }); }
    if (bwr) { const conflicts = sameEventConflicts(bet, bwr); quotes.push({ book: 'betway', r: bwr, conflicts, ok: bwr.status === 'READY' && !conflicts.length }); }
    for (const q of quotes) print(['', ...block(q.book, bet, q.r, q.conflicts, stake)]);

    const available = quotes.filter((q) => q.ok).map((q) => q.book);
    if (!available.length) {
      const same = quotes.some((q) => q.conflicts.length || q.r.legs.some((l) => /PARLAY_INCOMPATIBLE/.test(l.error?.code ?? '') || l.status === 'INCOMPATIBLE'));
      // el enlace es el del partido que tiene las selecciones repetidas (no el de otra pierna)
      const byEvent = new Map<number, number[]>();
      bwr?.legs.forEach((l, i) => { const id = l.resolved?.event.id ?? l.event?.id; if (id) byEvent.set(id, [...(byEvent.get(id) ?? []), i]); });
      const dupId = [...byEvent.entries()].find(([, idx]) => idx.length > 1)?.[0];
      const link = dupId ? eventUrl(dupId) : undefined;
      print(['', c.yellow('Nada que armar.'), ...(same ? ['Dos selecciones del mismo partido no se pueden combinar en un parlay normal en ninguna casa (un rango como "1-3 goles" son dos selecciones del mismo partido).', 'Opciones: apuestas sencillas por separado, o combinar selecciones de partidos distintos.', `Los combos del mismo partido existen como «Crea Tu Apuesta» en Betway${link ? `: ${link}` : ''} (todavía no lo armo yo).`] : [])]);
      process.exitCode = 1;
      return;
    }
    const priced = quotes.filter((q) => q.ok).map((q) => ({ book: q.book, p: priceOf(q.book, q.r).price ?? 0 })).filter((x) => x.p > 1).sort((x, y) => y.p - x.p);
    if (priced.length > 1) print(['', priced[0]!.p === priced[1]!.p ? 'Misma cuota en las casas con mejor precio.' : `Conviene ${NAME[priced[0]!.book]}: +${((priced[0]!.p / priced[1]!.p - 1) * 100).toFixed(1)}% sobre ${NAME[priced[1]!.book]}`]);

    // 6) ¿armar el cupón?
    let chosen: BookId[];
    if (casa === 'ver' || casa === 'ninguna') chosen = [];
    else if (casa && armNow) chosen = armNow.filter((b) => available.includes(b));
    else if (!tty) { print(c.dim('\nSolo vista previa (sin terminal interactiva). Usa --casa playdoit|ivibet|betway|todas para armar el cupón.')); chosen = []; }
    else {
      const ans = (await io.next(`\n¿Armar el cupón? [Enter = ${available.map((b) => NAME[b]).join(' + ')} · p Playdoit · i Ivibet · b Betway (se pueden combinar: pb) · n no]: `))?.trim().toLowerCase() ?? 'n';
      const letters = new Set(ans.replace(/[^a-z]/g, ''));
      chosen = ans === '' || ans === 'a' || ans === 's' || ans === 'si' || ans === 'sí' || ans === 'todas' ? available : ans === 'n' || ans === 'no' ? [] : available.filter((b) => letters.has(b[0]!));
    }
    if (!chosen.length) { print(c.dim('Listo: no se tocó ningún cupón.')); return; }

    const out: string[] = [''];
    if (chosen.includes('playdoit') && hasPlaydoit) {
      const r = remote ? await remote.arm(bet).catch(failed) : await sys.engine!.prepareBet(bet).catch(failed);
      const p = priceOf('playdoit', r);
      if (p.price) { if (remote) armedInService = true; else heldPlaydoit = true; out.push(`🟢 Playdoit: cupón listo en la ventana ${remote ? 'del servicio' : 'del motor'}${stake ? ` con $${stake}` : ''} @ ${price(p.price)}`); }
      else out.push(`✗ Playdoit: no se pudo preparar — ${p.reason ?? r.status}`);
      if (/sesión|session|inicia|NOT_LOGGED/i.test(`${p.reason} ${r.error?.code}`)) out.push('⚠ Inicia sesión en la ventana de Playdoit (`qb login`) para poder apostar.');
    }
    if (chosen.includes('ivibet') && ivr && slip) {
      const refs = ivibetRefsOf(ivr);
      if (!slip.configured()) out.push('✗ Ivibet: falta iniciar sesión una vez en el perfil dedicado: `npx tsx tools/ivibet-session.ts`');
      else if (!refs.length) out.push('✗ Ivibet: no obtuve la referencia de la selección para el cupón; métela tú en la app.');
      else {
        try {
          const view = await slip.add(refs);
          ivibetAdded.push(...refs.map((x) => x.eventId));
          out.push(`🟢 Ivibet: ${view.count} selección(es) en tu cupón (se ve en la app)${stake ? ` · monto $${stake}` : ''} @ ${price(priceOf('ivibet', ivr).price)} — confirma tú: https://ivibettnow.com/mx/`);
        } catch (e) {
          out.push(`✗ Ivibet: no se pudo poner en el cupón — ${e instanceof Error ? e.message : e}`);
        }
      }
    }
    if (chosen.includes('betway') && bwr && bslip) {
      const infos = betwayInfoOf(bwr);
      const picks = infos.filter((x) => x.ref).map((x) => ({ eventId: x.ref!.eventId, outcomeId: x.ref!.outcomeId }));
      if (picks.length !== bet.legs.length) out.push('✗ Betway: no obtuve la referencia de todas las selecciones para el cupón; métela tú en la página del partido.');
      else {
        try {
          out.push(c.dim('Abriendo Betway (ventana del navegador)…'));
          const view = await bslip.add(picks);
          betwayAdded.push(...picks);
          heldBetway = true;
          const stakeOk = stake ? await bslip.setStake(stake, bet.type) : undefined;
          bslip.release(); // el clic final de "Apostar" es del usuario: la guarda deja de bloquear
          const slipView = await bslip.view();
          const notLogged = /Conéctate para hacer tu apuesta/i.test(await bslip.panelText());
          out.push(`🟢 Betway: ${view.selected.length} selección(es) en el cupón de la ventana${stake ? (stakeOk ? ` con $${stake}` : ` (escribe tú el monto $${stake}: no pude fijarlo)`) : ''} @ ${price(priceOf('betway', bwr).price)}`);
          if (notLogged) out.push('⚠ Betway: inicia sesión en esa ventana (perfil propio de QuantumBet, una sola vez) para poder apostar.');
          void slipView;
        } catch (e) {
          out.push(`✗ Betway: no se pudo armar el cupón — ${e instanceof Error ? e.message : e}`);
        }
      }
    }
    print([...out, '', c.dim('No se apostó nada: el clic final de "Apostar" lo das tú en cada casa.'), ...(armedInService ? [c.dim('El cupón de Playdoit quedó en la ventana del servicio (`qb next` lo libera).')] : [])]);

    // 7) mantener la ventana de Playdoit viva mientras confirmas
    if (heldPlaydoit || heldBetway) {
      const where = [heldPlaydoit && 'Playdoit', heldBetway && 'Betway'].filter(Boolean).join(' y ');
      print(c.dim(tty ? `Deja esta terminal abierta mientras confirmas en ${where}. Enter = vaciar los cupones y salir · Ctrl+C = salir (Ivibet se queda en tu cupón).` : 'Ctrl+C para salir.'));
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve());
        if (tty) void io.next().then((l) => { if (l !== undefined) { void (async () => { await Promise.resolve(remote ? remote.clear() : sys.engine?.clearSlipFor(bet.requestId)).catch(() => false); if (ivibetAdded.length) await slip?.remove(ivibetAdded).catch(() => undefined); if (betwayAdded.length) await bslip?.remove(betwayAdded).catch(() => undefined); print('Cupones vaciados.'); resolve(); })(); } });
      });
    }
  } finally {
    await shutdown();
  }
}
