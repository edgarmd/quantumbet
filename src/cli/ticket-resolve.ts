/**
 * El núcleo reutilizable de "texto → apuesta resuelta/armada" detrás de `qb apostar`/`bet` (src/cli/apostar.ts)
 * y del endpoint HTTP `POST /v2/ticket/prepare` (src/service/http-server.ts, wireado en src/app/system.ts).
 * Deliberadamente SIN red/navegador propios: recibe "manijas" (PlaydoitHandle, cupones de Ivibet/Betway ya
 * construidos) para no decidir aquí cómo se consigue cada uno — eso varía entre un proceso `bet` suelto
 * (abre su propio motor o usa el servicio ya corriendo) y el servicio 24/7 (usa su propio motor en vivo).
 *
 * Qué hace, en orden: interpreta el texto (ya hecho por el llamador para el primer intento; aquí solo si
 * hay que rehacerlo tras corregir un nombre de equipo) → corrige nombres de equipo que no se reconocen
 * (`fixTeams`) → si un equipo solo tiene varios partidos próximos, fija cuál (`chooseEvents`) → consulta
 * cada casa pedida (solo lectura) → decide qué armar (por `casa`/`--casa`, o interactivo en terminal) →
 * arma el cupón en las casas elegidas. Nunca confirma ni gasta: ver `src/browser/safety.ts`.
 *
 * Sin terminal (`tty=false`, el caso de HTTP y de `bet` sin TTY): un equipo ambiguo solo se resuelve solo
 * si el parecido es muy alto y claramente el mejor candidato; si no, se aborta con una razón clara en vez
 * de adivinar. Igual con varios partidos próximos: se usa el más próximo y se avisa.
 */
import { americanToDecimal } from '../altenar/odds.js';
import { priceOf } from '../app/compare.js';
import { eventUrl } from '../books/betway/client.js';
import { BetwayEngine, betwayInfoOf } from '../books/betway/engine.js';
import { BetwaySlip } from '../books/betway/slip.js';
import { IvibetEngine, ivibetRefsOf } from '../books/ivibet/engine.js';
import { IvibetSlip } from '../books/ivibet/slip.js';
import { NovibetEngine, novibetInfoOf } from '../books/novibet/engine.js';
import { NovibetSlip, type NovibetPick } from '../books/novibet/slip.js';
import type { BookId } from '../books/types.js';
import { registerTeamAliases } from '../catalog/aliases.js';
import { normalizeName, teamSimilarity } from '../catalog/normalize.js';
import { parlayConflicts } from '../engine/parlay.js';
import type { Bet } from '../model/bet.js';
import { KIND_LABEL, type SportKey } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import type { MarketNormalizer } from '../markets/normalizer.js';
import type { Logger } from '../observability/logger.js';
import { availabilityLines, legLabel, price } from '../present/describe.js';
import type { AliasStore } from '../store/aliases.js';
import { localDay, localTime } from '../store/db.js';
import { KNOWN_SCORE, rankTeams, replaceTeam, teamTexts, type TeamGuess } from './team-fix.js';
import { buildTicket, type TicketBuild, type TicketType } from './ticket-text.js';
import { c } from './format.js';

export const NAME: Record<BookId, string> = { playdoit: 'Playdoit', ivibet: 'Ivibet', onexbet: '1xBet', betway: 'Betway', novibet: 'Novibet' };
export const ALL_BOOKS: BookId[] = ['playdoit', 'ivibet', 'betway'];
/** Casas que NO entran con "todas": hay que pedirlas por nombre (Novibet, hasta que el usuario pruebe un armado real — docs/novibet.md §8.3.9). */
export const OPT_IN_BOOKS: BookId[] = ['novibet'];

/** --casa playdoit | ivibet,betway | todas (por omisión) | ver (solo mirar, en todas) → casas donde buscar. */
export function parseCasas(casa: string | undefined): BookId[] {
  if (!casa || ['todas', 'ambas', 'ambos', 'ver', 'ninguna'].includes(casa)) return ALL_BOOKS;
  const list = casa.split(/[,+\s]+/).filter(Boolean);
  const bad = list.filter((b) => ![...ALL_BOOKS, ...OPT_IN_BOOKS].includes(b as BookId));
  if (bad.length) throw new Error(`--casa: ${[...ALL_BOOKS, ...OPT_IN_BOOKS].join(' | ')} | todas | ver (solo mirar). No reconozco: ${bad.join(', ')}`);
  return list as BookId[];
}

export const failed = (e: unknown) => ({ status: 'FAILED', type: 'single', legs: [], failedLegs: [], warnings: [], error: { code: 'ERROR', message: e instanceof Error ? e.message : String(e), stage: 'cli', retryable: false } }) as unknown as BetResult;

/** Lo mínimo de un partido que hace falta del índice de Playdoit (el motor local o el servicio lo entregan igual). */
export interface EventLike {
  startMs: number;
  champName: string;
  isLive: boolean;
  flags: { women: boolean; youth: boolean; reserve: boolean };
  home: { name: string };
  away: { name: string };
}

/** Lo mínimo de "preguntar y leer una línea" que `fixTeams`/`chooseEvents` necesitan (solo se usa si `tty`). */
export interface TicketIo {
  next(prompt?: string): Promise<string | undefined>;
}

/** Lo mínimo de las tiendas (SQLite) que este módulo necesita: normalizador de mercados y alias de equipo. */
export interface TicketStores {
  normalizer: MarketNormalizer;
  aliases: AliasStore;
}

/**
 * El partido se resuelve una vez (Playdoit, que entiende "Palmeiras" a secas) y a Ivibet/Betway se les pide
 * ESE partido con ambos equipos y la hora: un nombre suelto casa peor ("Palmeiras" ≈ "Palmeira", "Las Palmas")
 * que el par.
 */
export function withEventsFrom(bet: Bet, r: BetResult | undefined): Bet {
  if (!r) return bet;
  return {
    ...bet,
    legs: bet.legs.map((leg, i) => {
      const ev = r.legs[i]?.resolved?.event ?? r.legs[i]?.event;
      if (!ev?.home || !ev.away) return leg;
      const named = leg.selection.team;
      const team = named ? (teamSimilarity(named, ev.home) >= teamSimilarity(named, ev.away) ? ev.home : ev.away) : undefined;
      return { ...leg, event: { ...leg.event, home: ev.home, away: ev.away, participants: undefined, ...(ev.startTime ? { startTime: ev.startTime } : {}) }, selection: { ...leg.selection, ...(team ? { team } : {}) } };
    }),
  };
}

/** Una pierna por evento: dos selecciones del mismo partido no se combinan (regla de src/engine/parlay.ts). */
export function sameEventConflicts(bet: Bet, r: BetResult): string[] {
  if (bet.type !== 'parlay') return [];
  const legs = r.legs.filter((l) => l.status === 'RESOLVED' && l.resolved).map((l) => ({ index: l.index, eventId: l.resolved!.event.id, eventName: l.resolved!.event.name, oddId: l.resolved!.selection.oddId }));
  const groups = new Map<number, number[]>();
  for (const l of legs) groups.set(l.eventId, [...(groups.get(l.eventId) ?? []), l.index + 1]);
  const msgs = [...groups.entries()].filter(([, idx]) => idx.length > 1).map(([id, idx]) => `las selecciones ${idx.join(', ')} son del mismo partido ("${legs.find((l) => l.eventId === id)!.eventName}"): no se pueden combinar en un parlay`);
  return msgs.length ? msgs : [...new Set(parlayConflicts(legs).map((e) => e.message))];
}

/** Mensajes del motor de Playdoit, en español. */
const esEngine = (m: string) => m.replace(/^legs? ([\d, ]+) (?:is|are) on the same event \("(.+?)"\): Playdoit cannot combine them in a parlay$/, (_x, idx: string, name: string) => `las selecciones ${idx} son del mismo partido ("${name}"): no se pueden combinar en un parlay`);

const STATUS_ES: Record<string, string> = { UNAVAILABLE: 'no disponible', NOT_FOUND: 'evento no encontrado', AMBIGUOUS: 'ambiguo', SUSPENDED: 'suspendida', INCOMPATIBLE: 'no combinable', REJECTED: 'cuota rechazada', ERROR: 'error' };

/** Piernas de un resultado: partido, mercado (con respaldo si la casa no devolvió el nombre) y cuota. Texto plano (sin ANSI). */
export function legLines(bet: Bet, r: BetResult): string[] {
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

/** Bloque de una casa (encabezado, partido, piernas, pago con el monto). Con color si la terminal lo soporta. */
export function block(book: BookId, bet: Bet, r: BetResult, conflicts: string[], stake?: number, notes: string[] = []): string[] {
  const ok = r.status === 'READY' && !conflicts.length;
  const out = [c.bold(`── ${NAME[book]} · ${ok ? c.green('disponible') : c.red('NO disponible')}`)];
  const seen = new Set<number>();
  for (const l of r.legs) {
    const ev = l.resolved?.event ?? l.event;
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    if (ev.startTime) out.push(c.dim(`Partido: ${ev.name} · ${localDay(ev.startTime)} ${localTime(ev.startTime)}`));
  }
  out.push(...legLines(bet, r));
  for (const msg of conflicts) out.push(`✗ ${msg}`);
  for (const n of notes) out.push(c.dim(n));
  const p = priceOf(book, r).price;
  if (ok && p && stake) out.push(c.dim(`Con $${stake}: pagaría $${(stake * p).toFixed(2)} (ganancia $${(stake * (p - 1)).toFixed(2)}) @ ${price(p)}`));
  return out;
}

/** Quita códigos ANSI (color) de un texto — para mandar el mismo texto que ve la terminal a JSON sin basura. */
export const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

const INFO_NOTE = /^(rango|las dos formas|más de|menos de)/;

/** Qué entendió el programa, línea por línea (y de qué línea escrita salió cada pierna). */
export function interpretationLines(bet: Bet, t: TicketBuild, stake?: number): string[] {
  const out = [c.bold(`${bet.type === 'parlay' ? `PARLAY de ${bet.legs.length}` : 'APUESTA sencilla'}${stake ? ` · $${stake}` : ''}`)];
  let lastFrom: string | undefined;
  t.legs.forEach((l, i) => {
    if (l.from && l.from !== lastFrom) out.push(c.dim(`  «${l.from}»`));
    lastFrom = l.from;
    out.push(`${bet.legs.length > 1 ? `${i + 1}. ` : '• '}${l.text}  ${c.dim(`→ ${legLabel(l.leg)}`)}`);
    for (const n of l.notes) out.push(INFO_NOTE.test(n) ? c.dim(`     ↳ ${n}`) : c.yellow(`     ⚠ ${n}`));
  });
  return out;
}

const FMT_DAY = (ms: number) => `${localDay(ms)} ${localTime(ms)}`;

/**
 * Un equipo sin rival ("Fluminense …") puede tener varios partidos próximos: se pregunta cuál (por omisión el más
 * próximo, solo si hay terminal) y se fija el partido en las piernas (equipos + hora) SIN cambiar lo que se apuesta.
 */
export async function chooseEvents(bet: Bet, events: EventLike[], io: TicketIo, tty: boolean, emit: (lines: string[]) => void): Promise<Bet> {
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
      emit(['', `«${text}» juega varios partidos próximos. ¿Cuál?`, ...shown.map((e, i) => `  ${i + 1}) ${rival(e)} · ${FMT_DAY(e.startMs)} · ${e.champName}`)]);
      const ans = ((await io.next('Elige [Enter = 1, el más próximo]: ')) ?? '').trim();
      const n = ans === '' ? 1 : Number(ans);
      chosen = Number.isInteger(n) && n >= 1 && n <= shown.length ? shown[n - 1]! : cands[0]!;
    } else emit([c.dim(`«${text}» juega ${cands.length} partidos próximos: se usa el más próximo (${rival(chosen)} · ${FMT_DAY(chosen.startMs)}).`)]);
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
 * Nombres de equipo que no se reconocen (errores de tipeo): se proponen los equipos que de verdad juegan pronto
 * y se pregunta (con terminal); lo confirmado se recuerda como alias para la próxima vez. Sin terminal solo se
 * acepta una sugerencia clara (parecido alto y sin ambigüedad); si no, se aborta con la razón.
 */
export async function fixTeams(lines: string[], bet: Bet, pool: string[], sport: SportKey, io: TicketIo, tty: boolean, aliases: AliasStore, emit: (lines: string[]) => void): Promise<{ lines: string[]; changed: boolean; abort?: string }> {
  let cur = lines;
  let changed = false;
  if (!pool.length) return { lines: cur, changed };
  for (const text of teamTexts(bet)) {
    const words = text.split(/\s+/);
    const split = words.length >= 2 && !rankTeams(text, pool).some((r) => r.score >= KNOWN_SCORE)
      ? words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')] as const).find(([l, r]) => (rankTeams(l, pool)[0]?.score ?? 0) >= KNOWN_SCORE && (rankTeams(r, pool)[0]?.score ?? 0) >= KNOWN_SCORE)
      : undefined;
    if (split) {
      cur = replaceTeam(cur, text, `${split[0]} vs ${split[1]}`);
      changed = true;
      emit([c.dim(`Entendí «${text}» como el partido ${split[0]} vs ${split[1]}.`)]);
      continue;
    }
    const ranked = rankTeams(text, pool);
    if (ranked[0] && ranked[0].score >= KNOWN_SCORE) continue;
    if (!ranked.length) return { lines: cur, changed, abort: `no encontré ningún equipo parecido a "${text}" entre los partidos próximos: revisa cómo lo escribiste` };
    let pick: TeamGuess | undefined;
    if (tty) {
      emit(['', `No encuentro «${text}». ¿Quisiste decir…?`, ...ranked.map((r, i) => `  ${i + 1}) ${r.name}`), '  0) ninguno (cancelar)']);
      const ans = ((await io.next('Elige [Enter = 1]: ')) ?? '0').trim();
      const n = ans === '' ? 1 : Number(ans);
      if (!Number.isInteger(n) || n < 1 || n > ranked.length) return { lines: cur, changed, abort: 'cancelado: ningún equipo elegido' };
      pick = ranked[n - 1];
    } else if (ranked[0]!.score >= 0.8 && (ranked.length === 1 || ranked[0]!.score - ranked[1]!.score >= 0.1)) pick = ranked[0];
    else return { lines: cur, changed, abort: `no reconozco "${text}". ¿Quisiste decir: ${ranked.map((r) => r.name).join(' · ')}?` };
    cur = replaceTeam(cur, text, pick!.name);
    changed = true;
    try {
      aliases.add('team', sport, normalizeName(text).text, { name: normalizeName(pick!.name).text });
      registerTeamAliases(aliases.validated('team').map((r) => ({ phrase: r.phrase_norm, target: String((r.target as { name?: string }).name ?? '') })).filter((x) => x.target));
    } catch { /* recordar es opcional */ }
    emit([c.dim(`Entendí «${text}» como «${pick!.name}» (lo recordaré).`)]);
  }
  return { lines: cur, changed };
}

/** Piernas resueltas agrupadas por partido (índices 1-based): Novibet junta las de un mismo partido con «Crear Bet Builder». */
export function sameEventGroups(r: BetResult): Array<{ eventId: number; name: string; legs: number[] }> {
  const by = new Map<number, { eventId: number; name: string; legs: number[] }>();
  for (const l of r.legs) {
    const ev = l.resolved?.event ?? l.event;
    if (!ev) continue;
    const g = by.get(ev.id) ?? { eventId: ev.id, name: ev.name, legs: [] };
    g.legs.push(l.index + 1);
    by.set(ev.id, g);
  }
  return [...by.values()];
}

/** Bet Builder de Novibet: 2–12 piernas de UN partido (límite del servidor). Más de 12 en un partido no se puede armar. */
export const NOVIBET_BB_MAX = 12;

/**
 * Piernas del mismo partido y MISMO mercado (mismo tipo: goles del partido, de un equipo, córners…) que se pisan: de los
 * «más de» solo cuenta la línea más alta (más de 9.5 ya incluye más de 7.5) y de los «menos de» la más baja; Novibet quita
 * la sobrante del Bet Builder y no suma cuota. Un «más de» igual o por encima de un «menos de» no puede cumplirse nunca.
 * Misma regla que `checkLegs` de src/books/novibet/picks.ts (el camino de la UI directa), pero sobre piernas ya cotizadas.
 */
export function legOverlaps(r: BetResult): { redundant: Array<{ leg: string; because: string }>; impossible: string[] } {
  const out = { redundant: [] as Array<{ leg: string; because: string }>, impossible: [] as string[] };
  const groups = new Map<string, Array<{ side: 'over' | 'under'; line: number; label: string; event: string }>>();
  for (const l of r.legs) {
    const m = l.resolved?.market;
    const side = l.resolved?.selection.side;
    if (l.status !== 'RESOLVED' || !m || m.line === undefined || (side !== 'over' && side !== 'under')) continue;
    const line = Number(m.line);
    if (!Number.isFinite(line)) continue;
    const k = `${l.resolved!.event.id}|${m.typeId}`;
    groups.set(k, [...(groups.get(k) ?? []), { side, line, label: `${l.resolved!.selection.name} ${m.name}`.replace(/\s+/g, ' ').trim(), event: l.resolved!.event.name }]);
  }
  for (const g of groups.values()) {
    const over = g.filter((x) => x.side === 'over');
    const under = g.filter((x) => x.side === 'under');
    const hi = over.reduce<(typeof over)[number] | undefined>((a, b) => (!a || b.line > a.line ? b : a), undefined);
    const lo = under.reduce<(typeof under)[number] | undefined>((a, b) => (!a || b.line < a.line ? b : a), undefined);
    for (const o of over) if (o !== hi) out.redundant.push({ leg: o.label, because: hi!.label });
    for (const u of under) if (u !== lo) out.redundant.push({ leg: u.label, because: lo!.label });
    if (hi && lo && hi.line >= lo.line) out.impossible.push(`${hi.label} y ${lo.label} (${hi.event}) no pueden cumplirse a la vez`);
  }
  return out;
}

export function novibetConflicts(r: BetResult): string[] {
  return [
    ...sameEventGroups(r).filter((g) => g.legs.length > NOVIBET_BB_MAX).map((g) => `«${g.name}» tiene ${g.legs.length} piernas: Novibet solo combina hasta ${NOVIBET_BB_MAX} del mismo partido`),
    ...legOverlaps(r).impossible,
  ];
}
export function novibetNotes(bet: Bet, r: BetResult): string[] {
  if (bet.type !== 'parlay') return [];
  return [
    ...sameEventGroups(r).filter((g) => g.legs.length >= 2).map((g) => `Piernas ${g.legs.join(', ')} son de «${g.name}»: se arman con «Crear Bet Builder» y la cuota combinada la fija la casa (el momio de arriba es solo el producto de las piernas).`),
    ...legOverlaps(r).redundant.map((x) => `⚠ «${x.leg}» ya está incluida en «${x.because}»: Novibet la quita del Bet Builder y no suma cuota.`),
  ];
}

const LETTER: Record<BookId, string> = { playdoit: 'p', ivibet: 'i', betway: 'b', onexbet: 'x', novibet: 'v' };

// ── el núcleo: resolver y armar, con la misma lógica que uno u otro llamador usan ──────────────────────────

/** Cómo hablar con Playdoit: ya sea el motor local de un `bet` suelto, o el motor en vivo del servicio 24/7. */
export interface PlaydoitHandle {
  /** Para los mensajes: "la ventana del motor" (bet suelto) vs "la ventana del servicio" (qb run/serve). */
  label: 'motor' | 'servicio';
  events(sport: SportKey): Promise<EventLike[]>;
  dryRun(bet: Bet): Promise<BetResult>;
  arm(bet: Bet): Promise<BetResult>;
}

/** Lo mínimo de un motor de cuotas (Ivibet/Betway) para cotizar en dryRun — inyectable para pruebas sin red. */
export interface QuoteEngine {
  prepareBet(bet: Bet, opts: { dryRun: boolean }): Promise<BetResult>;
  stop(): Promise<void>;
}

export interface TicketEngineHandles {
  /** Ausente = Playdoit no se busca (no se pidió) o no está disponible (servicio de versión vieja). */
  playdoit?: PlaydoitHandle;
  /** Cupón de Ivibet para ARMAR (REST de cotización se crea aparte, aquí dentro, por pierna). */
  ivibetSlip?: IvibetSlip;
  /** Cupón de Betway para ARMAR (ventana del navegador; nada se abre hasta el primer `.add()`). */
  betwaySlip?: BetwaySlip;
  /**
   * Cupón de Novibet: UNA ventana del navegador (perfil propio) que sirve el feed y arma el cupón. Ausente = Novibet
   * no está disponible en este proceso. Nada se abre hasta la primera lectura.
   */
  novibetSlip?: NovibetSlip;
  /** Fábricas inyectables para pruebas (por defecto: los motores REST reales, sin navegador). */
  makeIvibet?: (windowHours: number) => QuoteEngine;
  makeBetway?: (windowHours: number) => QuoteEngine;
  makeNovibet?: (windowHours: number, slip: NovibetSlip) => QuoteEngine;
}

export interface TicketCoreInput {
  /** La apuesta ya interpretada (el llamador ya hizo el primer `buildTicket` y mostró la interpretación). */
  bet: Bet;
  ticket: TicketBuild;
  /** Las mismas líneas que produjeron `ticket` (se reinterpretan si `fixTeams` corrige un nombre). */
  lines: string[];
  type: TicketType;
  sport: SportKey;
  stake?: number;
  /** Casas donde BUSCAR (ya resueltas con `parseCasas`). */
  wanted: BookId[];
  /** El valor crudo de --casa/casa (en minúsculas), solo para decidir qué ARMAR. */
  casaRaw?: string;
  tty: boolean;
  io: TicketIo;
  stores: TicketStores;
  engines: TicketEngineHandles;
  log: Logger;
  /** Mensajes de progreso en el mismo formato que ya imprime la CLI (vacío = no emitir nada). */
  emit?: (lines: string[]) => void;
  requestId?: string;
}

export interface BookQuote {
  book: BookId;
  /** Lista para armar (READY y sin conflictos de parlay). */
  ok: boolean;
  /** Mismo texto que ve la terminal (block()), sin códigos de color. */
  lines: string[];
}

export interface TicketCoreResult {
  /** La interpretación final (tras corregir nombres de equipo, si hizo falta). */
  ticket: TicketBuild;
  bet?: Bet;
  quotes: BookQuote[];
  /** Casas con cotización lista para armar. */
  available: BookId[];
  /** Casas que se intentaron armar (por --casa/casa, o la respuesta interactiva). */
  chosen: BookId[];
  /** Subconjunto de `chosen` donde armar realmente funcionó. */
  armed: BookId[];
  /** Los mismos avisos 🟢/✗/⚠ que ve la terminal al armar, en orden. */
  armMessages: string[];
  /** Playdoit armado en un motor EFÍMERO (bet suelto): hay que mantener el proceso vivo para que la ventana no se cierre. */
  heldPlaydoit: boolean;
  /** Betway armado: su ventana del navegador debe seguir abierta hasta que el humano confirme o la libere alguien. */
  heldBetway: boolean;
  /** Playdoit armado en la ventana del SERVICIO (persistente): `qb next` la libera, no hace falta mantener nada vivo. */
  armedInService: boolean;
  ivibetAdded: number[];
  betwayAdded: Array<{ eventId: number; outcomeId: number }>;
  /** Novibet armado: su ventana debe seguir abierta hasta que el humano confirme o la libere alguien. */
  heldNovibet: boolean;
  novibetAdded: NovibetPick[];
  /** Por qué no se llegó a armar nada (texto para mostrar tal cual). Ausente = se llegó hasta el final (armado o "no se tocó nada" a propósito). */
  abort?: string;
}

/**
 * El resolver+armar que usan tanto `qb apostar`/`bet` (interactivo o no) como `POST /v2/ticket/prepare`.
 * Recibe la apuesta YA interpretada (`bet`/`ticket`): solo la reinterpreta si `fixTeams` corrige un nombre.
 */
export async function prepareTicketCore(input: TicketCoreInput): Promise<TicketCoreResult> {
  const { type, sport, stake, wanted, tty, io, stores, engines, log, requestId } = input;
  const emit = input.emit ?? (() => {});
  let lines = input.lines;
  let t = input.ticket;
  let bet = input.bet;
  const casa = input.casaRaw?.toLowerCase();
  const none = (): TicketCoreResult => ({ ticket: t, bet, quotes: [], available: [], chosen: [], armed: [], armMessages: [], heldPlaydoit: false, heldBetway: false, armedInService: false, ivibetAdded: [], betwayAdded: [], heldNovibet: false, novibetAdded: [] });

  const hasPlaydoit = !!engines.playdoit;
  const books = wanted.filter((b) => (b !== 'playdoit' || hasPlaydoit) && (b !== 'novibet' || !!engines.novibetSlip));
  if (!books.length) {
    const msg = wanted.length === 1 && wanted[0] === 'playdoit'
      ? 'Solo pediste Playdoit y no está disponible ahora (servicio en marcha de una versión anterior).'
      : 'Ninguna de las casas pedidas está disponible ahora.';
    emit([c.red(`✗ ${msg}`)]);
    return { ...none(), abort: msg };
  }

  // nombres mal escritos: proponer los equipos que sí juegan pronto (índice de Playdoit) y confirmar
  const upcoming: EventLike[] = hasPlaydoit ? await engines.playdoit!.events(sport).catch(() => []) : [];
  if (hasPlaydoit) {
    const pool = upcoming.flatMap((e) => [e.home.name, e.away.name]);
    const fix = await fixTeams(lines, bet, pool, sport, io, tty, stores.aliases, emit);
    if (fix.abort) {
      emit(['', c.yellow(`✗ ${fix.abort}`)]);
      return { ...none(), abort: fix.abort };
    }
    if (fix.changed) {
      lines = fix.lines;
      t = buildTicket(type, lines, sport, stores.normalizer, { stake, requestId });
      if (!t.bet) {
        emit([c.bold('No pude armar la apuesta:'), ...t.errors.map((e) => `✗ ${e}`)]);
        return { ...none(), abort: t.errors.join(' · ') || 'no se pudo interpretar la apuesta' };
      }
      bet = t.bet;
      emit(['']);
      emit(interpretationLines(bet, t, stake));
    }
  }
  if (hasPlaydoit) {
    const chosenEvent = await chooseEvents(bet, upcoming, io, tty, emit);
    if (chosenEvent !== bet) {
      bet = chosenEvent;
      emit(['', c.dim('Partido fijado: ' + [...new Set(bet.legs.filter((l) => l.event.home && l.event.away).map((l) => `${l.event.home} vs ${l.event.away}${l.event.startTime ? ` · ${FMT_DAY(Date.parse(l.event.startTime))}` : ''}`))].join(' · '))]);
    }
  }

  const pd = hasPlaydoit ? await engines.playdoit!.dryRun(bet).catch(failed) : undefined;
  let ivr: BetResult | undefined;
  let bwr: BetResult | undefined;
  // el índice de las otras casas solo cubre una ventana de horas: ajustarla al partido que halló Playdoit
  const starts = (pd?.legs ?? []).map((l) => Date.parse(l.resolved?.event.startTime ?? l.event?.startTime ?? '')).filter(Number.isFinite);
  const hours = starts.length ? Math.min(24 * 14, Math.max(48, Math.ceil((Math.max(...starts) - Date.now()) / 3_600_000) + 6)) : hasPlaydoit ? 48 : 24 * 7;
  if (books.includes('ivibet')) {
    const iv = (engines.makeIvibet ?? ((h: number) => new IvibetEngine({ windowHours: h, refreshMs: 0 }, log)))(hours);
    ivr = await iv.prepareBet(withEventsFrom(bet, pd), { dryRun: true }).catch(failed);
    await iv.stop().catch(() => undefined);
  }
  if (books.includes('betway')) {
    const bw = (engines.makeBetway ?? ((h: number) => new BetwayEngine({ windowHours: h, warmSports: [], refreshMs: 0 }, log)))(hours);
    bwr = await bw.prepareBet(withEventsFrom(bet, pd), { dryRun: true }).catch(failed);
    await bw.stop().catch(() => undefined);
  }
  let nvr: BetResult | undefined;
  if (books.includes('novibet')) {
    // el feed se lee por la MISMA ventana donde luego se arma el cupón (Cloudflare solo confía en un navegador real)
    const nv = (engines.makeNovibet ?? ((h: number, slip: NovibetSlip) => new NovibetEngine({ session: slip, windowHours: h, warmSports: [], refreshMs: 0 }, log)))(hours, engines.novibetSlip!);
    nvr = await nv.prepareBet(withEventsFrom(bet, pd), { dryRun: true }).catch(failed);
    await nv.stop().catch(() => undefined);
  }

  const quotesRaw: Array<{ book: BookId; r: BetResult; conflicts: string[]; ok: boolean; notes?: string[] }> = [];
  if (pd) quotesRaw.push({ book: 'playdoit', r: pd, conflicts: [], ok: pd.status === 'READY' });
  if (ivr) { const conflicts = sameEventConflicts(bet, ivr); quotesRaw.push({ book: 'ivibet', r: ivr, conflicts, ok: ivr.status === 'READY' && !conflicts.length }); }
  if (bwr) { const conflicts = sameEventConflicts(bet, bwr); quotesRaw.push({ book: 'betway', r: bwr, conflicts, ok: bwr.status === 'READY' && !conflicts.length }); }
  // Novibet SÍ combina piernas del mismo partido (Bet Builder): no aplica la regla "una pierna por partido"
  if (nvr) { const conflicts = novibetConflicts(nvr); quotesRaw.push({ book: 'novibet', r: nvr, conflicts, ok: nvr.status === 'READY' && !conflicts.length, notes: novibetNotes(bet, nvr) }); }
  for (const q of quotesRaw) emit(['', ...block(q.book, bet, q.r, q.conflicts, stake, q.notes)]);
  const quotes: BookQuote[] = quotesRaw.map((q) => ({ book: q.book, ok: q.ok, lines: block(q.book, bet, q.r, q.conflicts, stake, q.notes).map(stripAnsi) }));

  const available = quotesRaw.filter((q) => q.ok).map((q) => q.book);
  if (!available.length) {
    const same = quotesRaw.some((q) => q.conflicts.length || q.r.legs.some((l) => /PARLAY_INCOMPATIBLE/.test(l.error?.code ?? '') || l.status === 'INCOMPATIBLE'));
    const byEvent = new Map<number, number[]>();
    bwr?.legs.forEach((l, i) => { const id = l.resolved?.event.id ?? l.event?.id; if (id) byEvent.set(id, [...(byEvent.get(id) ?? []), i]); });
    const dupId = [...byEvent.entries()].find(([, idx]) => idx.length > 1)?.[0];
    const link = dupId ? eventUrl(dupId) : undefined;
    emit(['', c.yellow('Nada que armar.'), ...(same ? ['Dos selecciones del mismo partido no se pueden combinar en un parlay normal en ninguna casa (un rango como "1-3 goles" son dos selecciones del mismo partido).', 'Opciones: apuestas sencillas por separado, o combinar selecciones de partidos distintos.', `Los combos del mismo partido existen como «Crea Tu Apuesta» en Betway${link ? `: ${link}` : ''} (todavía no lo armo yo).`] : [])]);
    return { ticket: t, bet, quotes, available: [], chosen: [], armed: [], armMessages: [], heldPlaydoit: false, heldBetway: false, armedInService: false, ivibetAdded: [], betwayAdded: [], heldNovibet: false, novibetAdded: [], abort: 'nada que armar' };
  }
  const priced = quotesRaw.filter((q) => q.ok).map((q) => ({ book: q.book, p: priceOf(q.book, q.r).price ?? 0 })).filter((x) => x.p > 1).sort((x, y) => y.p - x.p);
  if (priced.length > 1) emit(['', priced[0]!.p === priced[1]!.p ? 'Misma cuota en las casas con mejor precio.' : `Conviene ${NAME[priced[0]!.book]}: +${((priced[0]!.p / priced[1]!.p - 1) * 100).toFixed(1)}% sobre ${NAME[priced[1]!.book]}`]);

  // ¿armar el cupón?
  let chosen: BookId[];
  if (casa === 'ver' || casa === 'ninguna') chosen = [];
  else {
    const armNow = casa && !['todas', 'ambas', 'ambos', 'ver', 'ninguna'].includes(casa) ? wanted : casa === 'todas' || casa === 'ambas' || casa === 'ambos' ? wanted : undefined;
    if (casa && armNow) chosen = armNow.filter((b) => available.includes(b));
    else if (!tty) { emit([c.dim('\nSolo vista previa (sin terminal interactiva). Usa --casa playdoit|ivibet|betway|todas para armar el cupón.')]); chosen = []; }
    else {
      const ans = (await io.next(`\n¿Armar el cupón? [Enter = ${available.map((b) => NAME[b]).join(' + ')} · ${available.map((b) => `${LETTER[b]} ${NAME[b]}`).join(' · ')} (se pueden combinar: ${available.slice(0, 2).map((b) => LETTER[b]).join('')}) · n no]: `))?.trim().toLowerCase() ?? 'n';
      const letters = new Set(ans.replace(/[^a-z]/g, ''));
      chosen = ans === '' || ans === 'a' || ans === 's' || ans === 'si' || ans === 'sí' || ans === 'todas' ? available : ans === 'n' || ans === 'no' ? [] : available.filter((b) => letters.has(LETTER[b]));
    }
  }
  if (!chosen.length) {
    emit([c.dim('Listo: no se tocó ningún cupón.')]);
    return { ticket: t, bet, quotes, available, chosen: [], armed: [], armMessages: [], heldPlaydoit: false, heldBetway: false, armedInService: false, ivibetAdded: [], betwayAdded: [], heldNovibet: false, novibetAdded: [] };
  }

  const out: string[] = [''];
  let heldPlaydoit = false;
  let armedInService = false;
  let heldBetway = false;
  let heldNovibet = false;
  const novibetAdded: NovibetPick[] = [];
  const armed: BookId[] = [];
  const ivibetAdded: number[] = [];
  const betwayAdded: Array<{ eventId: number; outcomeId: number }> = [];
  if (chosen.includes('playdoit') && hasPlaydoit) {
    const r = await engines.playdoit!.arm(bet).catch(failed);
    const p = priceOf('playdoit', r);
    if (p.price) {
      if (engines.playdoit!.label === 'servicio') armedInService = true; else heldPlaydoit = true;
      armed.push('playdoit');
      out.push(`🟢 Playdoit: cupón listo en la ventana ${engines.playdoit!.label === 'servicio' ? 'del servicio' : 'del motor'}${stake ? ` con $${stake}` : ''} @ ${price(p.price)}`);
    } else out.push(`✗ Playdoit: no se pudo preparar — ${p.reason ?? r.status}`);
    if (/sesión|session|inicia|NOT_LOGGED/i.test(`${p.reason} ${r.error?.code}`)) out.push('⚠ Inicia sesión en la ventana de Playdoit (`qb login`) para poder apostar.');
  }
  if (chosen.includes('ivibet') && ivr && engines.ivibetSlip) {
    const slip = engines.ivibetSlip;
    const refs = ivibetRefsOf(ivr);
    if (!slip.configured()) out.push('✗ Ivibet: falta iniciar sesión una vez en el perfil dedicado: `npx tsx tools/ivibet-session.ts`');
    else if (!refs.length) out.push('✗ Ivibet: no obtuve la referencia de la selección para el cupón; métela tú en la app.');
    else {
      try {
        const view = await slip.add(refs);
        ivibetAdded.push(...refs.map((x) => x.eventId));
        armed.push('ivibet');
        out.push(`🟢 Ivibet: ${view.count} selección(es) en tu cupón (se ve en la app)${stake ? ` · monto $${stake}` : ''} @ ${price(priceOf('ivibet', ivr).price)} — confirma tú: https://ivibettnow.com/mx/`);
      } catch (e) {
        out.push(`✗ Ivibet: no se pudo poner en el cupón — ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  if (chosen.includes('betway') && bwr && engines.betwaySlip) {
    const bslip = engines.betwaySlip;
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
        armed.push('betway');
        out.push(`🟢 Betway: ${view.selected.length} selección(es) en el cupón de la ventana${stake ? (stakeOk ? ` con $${stake}` : ` (escribe tú el monto $${stake}: no pude fijarlo)`) : ''} @ ${price(priceOf('betway', bwr).price)}`);
        if (notLogged) out.push('⚠ Betway: inicia sesión en esa ventana (perfil propio de QuantumBet, una sola vez) para poder apostar.');
        void slipView;
      } catch (e) {
        out.push(`✗ Betway: no se pudo armar el cupón — ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  if (chosen.includes('novibet') && nvr && engines.novibetSlip) {
    const nslip = engines.novibetSlip;
    const picks: NovibetPick[] = novibetInfoOf(nvr).filter((x) => x.ref).map((x) => ({ eventId: x.ref!.eventId, url: x.url, marketId: x.ref!.marketId, caption: x.ref!.caption, alias: x.ref!.alias }));
    if (picks.length !== bet.legs.length) out.push('✗ Novibet: no obtuve la referencia de todas las selecciones para el cupón; métela tú en la página del partido.');
    else {
      try {
        out.push(c.dim('Armando el cupón de Novibet (ventana del navegador)…'));
        await nslip.clear(); // la ventana es solo de QuantumBet y su cupón persiste entre corridas: se empieza limpio
        let view = await nslip.add(picks);
        novibetAdded.push(...picks);
        heldNovibet = true;
        const perEvent = new Map<number, number>();
        for (const p of picks) perEvent.set(p.eventId, (perEvent.get(p.eventId) ?? 0) + 1);
        const wantBB = [...perEvent.values()].filter((n) => n >= 2).length;
        if (wantBB) view = await nslip.createBetBuilders();
        // sin "Parley" (una sola selección, o todo un Bet Builder) el monto va en la caja única; con varias, en la del Parley
        const stakeOk = stake ? await nslip.setStake(stake, view.parleyAmerican ? 'parlay' : 'single') : undefined;
        nslip.release(); // el clic final de "Apostar" es del usuario: la guarda deja de bloquear
        view = await nslip.view();
        const notLogged = /Iniciar sesi[oó]n/i.test(await nslip.panelText());
        armed.push('novibet');
        const quoted = priceOf('novibet', nvr).price;
        const house = view.parleyAmerican ? view.parleyDecimal ?? americanToDecimal(Number(view.parleyAmerican)) : view.betBuilders.length === 1 ? view.betBuilders[0]!.decimal ?? americanToDecimal(Number(view.betBuilders[0]!.american)) : undefined;
        out.push(`🟢 Novibet: ${view.selected.length} selección(es) en el cupón de la ventana${stake ? (stakeOk ? ` con $${stake}` : ` (escribe tú el monto $${stake}: no pude fijarlo)`) : ''} @ ${price(house ?? quoted ?? 0)}`);
        if (wantBB) out.push(view.betBuilders.length >= wantBB ? `   Bet Builder${view.betBuilders.length > 1 ? 's' : ''}: ${view.betBuilders.map((b) => `${b.legs} piernas ${b.american}`).join(' · ')} (cuota fijada por la casa)` : '⚠ Novibet: no vi todos los «Creador de apuestas» en el cupón; revísalo en la ventana.');
        else if (house && quoted && Math.abs(house / quoted - 1) > 0.04) out.push(`⚠ Novibet: el cupón muestra ${price(house)} y se cotizó ${price(quoted)}: la casa movió la cuota; revisa antes de apostar.`);
        if (view.redundant) out.push('⚠ Novibet: la casa quitó una pierna redundante del Bet Builder (no aumenta el momio: p. ej. más de 9.5 córners ya incluye más de 7.5); la cuota del cupón es la de las demás piernas. Revísalo en la ventana.');
        if (notLogged) out.push('⚠ Novibet: inicia sesión en esa ventana (perfil propio de QuantumBet, una sola vez) para poder apostar.');
      } catch (e) {
        out.push(`✗ Novibet: no se pudo armar el cupón — ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  emit([...out, '', c.dim('No se apostó nada: el clic final de "Apostar" lo das tú en cada casa.'), ...(armedInService ? [c.dim('El cupón de Playdoit quedó en la ventana del servicio (`qb next` lo libera).')] : [])]);

  return { ticket: t, bet, quotes, available, chosen, armed, armMessages: out.filter(Boolean).map(stripAnsi), heldPlaydoit, heldBetway, armedInService, ivibetAdded, betwayAdded, heldNovibet, novibetAdded };
}
