/**
 * Texto libre del usuario → Bet v2, SIN modelo de lenguaje (sin costo, sin API key, determinista).
 *
 *   "Palmeiras más de 4.5 córners"          → un equipo + frase de mercado (el partido se busca solo)
 *   "Palmeiras vs Flamengo más de 2.5 goles" → partido explícito
 *
 * El equipo es lo que va antes de la primera palabra de mercado (más/menos/over/gana/total/…); toda la
 * línea se pasa al normalizador determinista de siempre (src/markets), así que "qué mercado es" se decide
 * igual que con los picks de Telegram. Lo que el catálogo no tiene NO se sustituye por algo parecido: se
 * rechaza con la razón (p. ej. córners por equipo).
 */
import { BetSchema, type Bet, type Leg } from '../model/bet.js';
import type { SportKey } from '../model/market.js';
import type { NormalizeResult, RawLeg } from '../markets/normalizer.js';

export type TicketType = 'single' | 'parlay';

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const TYPE_WORDS: Record<string, TicketType> = {
  apuesta: 'single', simple: 'single', sencilla: 'single', single: 'single',
  parlay: 'parlay', parley: 'parlay', combinada: 'parlay', multiple: 'parlay',
};

/** "apuesta" / "simple" / "sencilla" → single · "parlay" / "combinada" → parlay · otra cosa → undefined. */
export function parseTicketType(word: string | undefined): TicketType | undefined {
  return word ? TYPE_WORDS[strip(word.trim())] : undefined;
}

/** Palabras que abren la parte de mercado/selección (el equipo termina justo antes). */
const MARKET_WORD = /^(mas|menos|over|under|ml|gana|ganar|ganador|gane|empate|empata|ambos|btts|handicap|hcp|total|totales|goles?|corners?|esquinas?|tarjetas?|doble|dnb|par|impar|rango|entre|range)$/;
const NUMBERISH = /^[+-]\d|^\d+[.,]\d+$/;

/** Quita viñetas ("- ", "• ", "1) ") del inicio de la línea. */
export const cleanLine = (l: string) => l.replace(/^\s*(?:[-•*·–—]+|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim();

export interface SplitLine {
  /** Parte del equipo/partido, tal como se escribió. */
  eventText: string;
  home?: string;
  away?: string;
  /** Un solo equipo nombrado (el partido se busca por él). */
  single?: string;
}

/** Separa "equipo(s)" de "mercado": el primer token de mercado, o un número con signo/decimal, abre el mercado. */
export function splitLine(clean: string): SplitLine | undefined {
  const tokens = clean.split(' ');
  let cut = -1;
  for (let i = 0; i < tokens.length; i++) {
    const t = strip(tokens[i]!).replace(/[,.;:]+$/, '');
    if (MARKET_WORD.test(t) || (i > 0 && NUMBERISH.test(t))) { cut = i; break; }
  }
  if (cut <= 0) return undefined;
  const eventText = tokens.slice(0, cut).join(' ').replace(/\s*[-–]\s*$/, '').trim();
  if (!eventText) return undefined;
  const pair = eventText.split(/\s+(?:vs\.?|v\.?|contra|[-–])\s+/i);
  if (pair.length === 2 && pair[0] && pair[1]) return { eventText, home: pair[0].trim(), away: pair[1].trim() };
  return { eventText, single: eventText };
}

// ── una línea escrita a mano → una o varias piernas ─────────────────────────────────────────────────────────

const NOUN = /\b(goles?|c[oó]rners?|esquinas?|tarjetas?)\b/i;
const OVER = /^(?:m[aá]s(?:\s+de)?|over|o)\s*(\d+(?:[.,]\d+)?)\b/i;
const UNDER = /^(?:menos(?:\s+de)?|under|u)\s*(\d+(?:[.,]\d+)?)\b/i;
const ALT_SPLIT = /\s+(?:o bien|o sea|osea|es decir|equivale a|equivalente a)\s+|\s+=\s+/i;
const num = (x: string) => Number(x.replace(',', '.'));

/** Clave canónica de una pierna ya expandida ("equipo|lado|línea|concepto") para comparar dos formas de decir lo mismo. */
function legKey(prefix: string, clause: string, noun: string): string | undefined {
  const o = clause.match(OVER);
  const u = clause.match(UNDER);
  const side = o ? 'over' : u ? 'under' : undefined;
  const n = o?.[1] ?? u?.[1];
  if (!side || n === undefined) return undefined;
  return `${strip(prefix)}|${side}|${num(n)}|${strip(noun).replace(/s$/, '').replace('esquina', 'corner')}`;
}

interface Alt {
  prefix?: string;
  lines: string[];
  keys: string[];
  note?: string;
}

/** Una forma de decirlo: rango ("rango 1-3 goles", "entre 1 y 3 goles") o cláusulas ("over 0.5 y under 3.5 goles"). */
function expandAlt(part: string, inherit?: { prefix?: string; noun?: string }): Alt | { error: string } {
  const sp = splitLine(part);
  const prefix = sp?.eventText ?? inherit?.prefix;
  const rest = sp ? part.slice(sp.eventText.length).trim() : part;
  if (!prefix) return { error: `no encontré el equipo en "${part}"` };
  const noun = rest.match(NOUN)?.[1] ?? inherit?.noun;
  // rango: "rango 1-3 goles" · "entre 1 y 3 goles" · "de 1 a 3 goles" · "1-3 goles" (enteros: "1-3" = al menos 1 y como máximo 3)
  const range = rest.match(/^(?:rango|range|entre|de)?\s*(\d+)\s*(?:-|–|a|y|and|to)\s*(\d+)\b/i);
  if (range && !OVER.test(rest) && !UNDER.test(rest)) {
    const [lo, hi] = [Number(range[1]), Number(range[2])];
    if (lo > hi) return { error: `rango al revés ("${range[1]}-${range[2]}"): escribe de menor a mayor` };
    if (!noun) return { error: `¿rango de qué? Falta la palabra "goles", "córners" o "tarjetas" en "${part}"` };
    const clauses = [...(lo > 0 ? [`más de ${lo - 0.5}`] : []), `menos de ${hi + 0.5}`];
    return { prefix, lines: clauses.map((c) => `${prefix} ${c} ${noun}`), keys: clauses.map((c) => legKey(prefix, c, noun) ?? ''), note: `rango ${lo}-${hi} ${noun} = ${clauses.join(' y ')}` };
  }
  // cláusulas unidas por "y" / "," / "&": solo si TODAS son "más/menos/over/under N" (no rompe "gana y ambos marcan")
  const segs = rest.split(/\s+y\s+|\s+and\s+|\s*,\s*|\s*&\s*/i).map((x) => x.trim()).filter(Boolean);
  if (segs.length > 1 && segs.every((x) => OVER.test(x) || UNDER.test(x))) {
    if (!noun) return { error: `¿de qué? Falta la palabra "goles", "córners" o "tarjetas" en "${part}"` };
    const clauses = segs.map((x) => x.replace(NOUN, '').replace(/\s+/g, ' ').trim());
    return { prefix, lines: clauses.map((c) => `${prefix} ${c} ${noun}`), keys: clauses.map((c) => legKey(prefix, c, noun) ?? ''), note: clauses.length > 1 ? `${clauses.join(' y ')} ${noun}` : undefined };
  }
  const clean = `${prefix} ${rest}`.replace(/\s+/g, ' ').trim();
  return { prefix, lines: [clean], keys: [legKey(prefix, rest.replace(NOUN, '').trim(), noun ?? '') ?? clean] };
}

export type Expansion = { ok: true; lines: string[]; notes: string[] } | { ok: false; error: string };

/**
 * Una línea del usuario → las piernas que contiene. Entiende varias formas de escribir lo mismo:
 *   "Fluminense rango 1-3 goles"                       → más de 0.5 y menos de 3.5 goles de Fluminense
 *   "Fluminense over 0.5 y under 3.5 goles"            → dos piernas
 *   "… rango 1-3 goles o bien over 0.5 y under 3.5"    → la misma apuesta dicha dos veces: se comprueba que coincidan
 */
export function expandLine(raw: string): Expansion {
  const text = cleanLine(raw);
  const parts = text.split(ALT_SPLIT).map((x) => x.trim()).filter(Boolean);
  const first = expandAlt(parts[0]!);
  if ('error' in first) return { ok: false, error: first.error };
  const notes: string[] = first.note ? [first.note] : [];
  for (const other of parts.slice(1)) {
    const alt = expandAlt(other, { prefix: first.prefix, noun: first.lines[0]?.match(NOUN)?.[1] });
    if ('error' in alt) return { ok: false, error: alt.error };
    const a = [...first.keys].sort().join(' + ');
    const b = [...alt.keys].sort().join(' + ');
    if (a !== b) return { ok: false, error: `las dos formas de la apuesta no coinciden ("${parts[0]}" ≠ "${other}"): escribe solo una, o corrige la que esté mal` };
    notes.push('las dos formas que escribiste coinciden');
  }
  return { ok: true, lines: first.lines, notes };
}

/** Avisos del normalizador en español; los que solo dicen "sin confirmar" no aportan y se omiten. */
function esNote(n: string): string | undefined {
  const team = n.match(/^total read as team total of "(.+)"$/);
  if (team) return `leído como total del equipo "${team[1]}" (sus goles), no del partido`;
  if (/without confirmation|^side taken from the named team$/.test(n)) return undefined;
  return n;
}

export interface ParsedLeg {
  text: string;
  leg: Leg;
  /** Lo que escribió el usuario, cuando de una línea salieron varias piernas ("rango 1-3 goles"). */
  from?: string;
  /** Lo que se entendió, para mostrarlo antes de tocar nada. */
  notes: string[];
}

export type LegParse = { ok: true; value: ParsedLeg } | { ok: false; text: string; error: string };

interface Normalizer {
  normalize(raw: RawLeg, ctx?: { betId?: string }): NormalizeResult;
}

/** Una línea → una pierna normalizada, o la razón por la que no se pudo. */
export function interpretLine(line: string, sport: SportKey, normalizer: Normalizer): LegParse {
  const text = cleanLine(line);
  const fail = (error: string): LegParse => ({ ok: false, text, error });
  const sp = splitLine(text);
  if (!sp) return fail('no encontré el equipo: escribe el equipo primero, ej. "Palmeiras más de 4.5 córners" o "Palmeiras vs Flamengo más de 2.5 goles"');
  const raw: RawLeg = {
    sport,
    event: sp.home && sp.away ? { home: sp.home, away: sp.away } : { participants: [sp.single!] },
    eventText: sp.eventText,
    selectionText: text,
  };
  const r = normalizer.normalize(raw);
  if (!r.leg) return fail(r.notes.join('; ') || 'no entendí el mercado');
  // El catálogo solo tiene córners/tarjetas del PARTIDO. Con un solo equipo nombrado sería una lectura
  // distinta de la que escribió el usuario (córners del equipo): se rechaza en vez de sustituirla.
  if ((r.leg.market.kind === 'corners_total' || r.leg.market.kind === 'cards_total') && sp.single && !/\b(partido|match|encuentro)\b/.test(strip(text))) {
    const what = r.leg.market.kind === 'corners_total' ? 'córners' : 'tarjetas';
    return fail(`no hay ${what} por equipo en el catálogo, solo ${what} del partido: escribe "${sp.single} vs <rival> más de N ${what}" (o añade la palabra "partido" si te refieres al total del partido)`);
  }
  return { ok: true, value: { text, leg: r.leg, notes: [...new Set([...r.notes, ...r.warnings].map(esNote).filter((n): n is string => !!n))] } };
}

export interface TicketBuild {
  bet?: Bet;
  legs: ParsedLeg[];
  errors: string[];
}

/** Líneas → Bet v2 (single = 1 línea, parlay = 2 o más). Reúne TODOS los errores, no solo el primero. */
export function buildTicket(type: TicketType, lines: string[], sport: SportKey, normalizer: Normalizer, opts: { stake?: number; requestId?: string } = {}): TicketBuild {
  const input = lines.map(cleanLine).filter(Boolean);
  const errors: string[] = [];
  if (!input.length) return { legs: [], errors: ['no escribiste ninguna selección'] };
  // una línea puede traer varias piernas (rango, "over 0.5 y under 3.5")
  const expanded: Array<{ text: string; n: number; from?: string; note?: string }> = [];
  input.forEach((l, i) => {
    const e = expandLine(l);
    if (!e.ok) { errors.push(`${input.length > 1 ? `selección ${i + 1} ("${l}"): ` : ''}${e.error}`); return; }
    e.lines.forEach((x, j) => expanded.push({ text: x, n: i + 1, ...(e.lines.length > 1 || e.notes.length ? { from: l } : {}), ...(j === 0 && e.notes.length ? { note: e.notes.join(' · ') } : {}) }));
  });
  // un error de una línea no oculta los de las demás: se siguen interpretando las que sí se expandieron
  if (!errors.length && type === 'single' && expanded.length > 1) return { legs: [], errors: [`una apuesta sencilla lleva 1 selección y eso son ${expanded.length}${input.length === 1 ? ` (${expanded.map((x) => x.text).join(' / ')})` : ''}: usa "parlay" para combinarlas`] };
  if (!errors.length && type === 'parlay' && expanded.length < 2) return { legs: [], errors: ['un parlay necesita al menos 2 selecciones'] };
  const legs: ParsedLeg[] = [];
  expanded.forEach((x) => {
    const r = interpretLine(x.text, sport, normalizer);
    if (r.ok) legs.push({ ...r.value, ...(x.from ? { from: x.from } : {}), notes: [...(x.note ? [x.note] : []), ...r.value.notes] });
    else errors.push(`${input.length > 1 ? `selección ${x.n} ("${r.text}"): ` : ''}${r.error}`);
  });
  if (errors.length) return { legs, errors };
  const parsed = BetSchema.safeParse({
    version: 2,
    requestId: opts.requestId ?? `cli-${Date.now()}`,
    receivedAt: new Date().toISOString(),
    type,
    legs: legs.map((l) => l.leg),
    stake: opts.stake ? { amount: opts.stake } : undefined,
    source: { channel: 'terminal', rawText: input.join('\n') },
  });
  if (!parsed.success) return { legs, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  return { bet: parsed.data, legs, errors: [] };
}
