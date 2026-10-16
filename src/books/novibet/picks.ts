/**
 * Picks escritos a mano (o pegados de una tabla) → selecciones del cupón de Novibet, SIN pasar por el catálogo
 * multicasa: el texto se interpreta aquí, el partido se busca en el feed de Novibet y el mercado se toma de las cuotas
 * reales de ese partido. Solo totales (más/menos) de goles y córners, del partido o de un equipo — lo que trae una
 * tabla de picks típica. Todo lo demás se rechaza con la razón; nada se sustituye por algo parecido.
 *
 *   "Rapid–Hartberg   Total goles +1.5   1.11   84%   🟢 Dejar (G seguro)"   → goles del partido, más de 1.5
 *   "Kiel–Hertha      Goles Hertha +0.5 1.17"                                → goles del Hertha, más de 0.5
 *   "Rudeš–Rijeka     Córners −6.5"                                          → córners del partido, menos de 6.5
 *   "Rapid vs Hartberg más de 1.5 goles"                                     → también texto libre
 *
 * `+N` = más de N · `−N` = menos de N (el signo unicode − y el guion largo también valen). Las filas marcadas 🔴/«Quitar»
 * se omiten. Las columnas que sobran (número, probabilidad, veredicto) se ignoran; la cuota de la tabla se conserva solo
 * para avisar si se movió.
 */
import { matchUrl } from './engine.js';
import { eventMarkets, listMatches, type FeedSession, type MarketFilterAlias, type NovibetMarket, type NovibetMatch } from './feed.js';
import { baseSysname, lineOf } from './markets.js';
import type { NovibetPick, NovibetSlipView } from './slip.js';

export type PickKind = 'goals' | 'corners';

export interface PickRequest {
  /** La fila tal como se escribió (para mostrarla en errores). */
  row: string;
  home: string;
  away: string;
  kind: PickKind;
  /** Equipo dueño del total, como se escribió ("Hertha"); sin valor = total del partido. */
  team?: string;
  side: 'O' | 'U';
  line: number;
  /** Cuota que traía la tabla; solo sirve para avisar si cambió. */
  odds?: number;
}

export interface RowSkip {
  row: string;
  reason: string;
}

export interface Extraction {
  picks: PickRequest[];
  skipped: RowSkip[];
}

const FOLD: Record<string, string> = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' };
/** Minúsculas y sin acentos ("Rudeš" → "rudes", "Nürnberg" → "nurnberg", "Oțelul" → "otelul"). */
export const fold = (s: string): string =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[łđøßæœı]/g, (c) => FOLD[c] ?? c);

const num = (x: string) => Number(x.replace(',', '.'));
const KEYWORD = /\b(?:total(?:es)?|goles?|c[oó]rners?|esquinas?)\b/i;
const NOISE_WORDS = /\b(?:total(?:es)?|goles?|c[oó]rners?|esquinas?|de|del|equipo|partido)\b/gi;

/** La línea de la apuesta: `+1.5` / `-4.5` (más / menos de) o "más de 1.5" / "menos de 4.5" / "over" / "under". */
function findLine(t: string): { index: number; length: number; side: 'O' | 'U'; line: number } | undefined {
  const re = /(?<![\w.])([+-])\s*(\d+(?:[.,]\d+)?)|\b(m[aá]s|menos|over|under)\b\s*(?:de\s+)?(\d+(?:[.,]\d+)?)/i;
  const m = re.exec(t);
  if (!m) return undefined;
  if (m[1]) return { index: m.index, length: m[0].length, side: m[1] === '+' ? 'O' : 'U', line: num(m[2]!) };
  return { index: m.index, length: m[0].length, side: /^(m[aá]s|over)$/i.test(m[3]!) ? 'O' : 'U', line: num(m[4]!) };
}

/** "Rapid–Hartberg" / "Rapid vs Hartberg" / "Rapid - Hartberg" → [local, visita]. */
function splitMatch(text: string): [string, string] | undefined {
  let parts = text.split(/\s+(?:vs\.?|v\.?|contra)\s+|\s*[–—]\s*|\s+-\s+/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 1 && (text.match(/-/g) ?? []).length === 1) parts = text.split('-').map((p) => p.trim()).filter(Boolean);
  return parts.length === 2 ? [parts[0]!, parts[1]!] : undefined;
}

/** Una fila → un pick, o la razón de omitirla; `null` si es un encabezado/vacía. */
export function parseRow(raw: string): PickRequest | RowSkip | null {
  const row = raw.replace(/\u00a0/g, ' ').trim();
  if (!row) return null;
  if (/partido/i.test(row) && /pick|cuota|veredicto/i.test(row)) return null; // encabezado de la tabla
  if (/🔴|❌|\bquitar\b/iu.test(row)) return { row, reason: 'marcada «Quitar» en tu tabla' };

  let t = row
    .replace(/\u2212/g, '-')
    .replace(/(^|\s)[–—](?=\d)/g, '$1-') // " –4.5" (guion largo usado como menos)
    .replace(/\|/g, '\t')
    .replace(/\s*(?:🟢|✅|🟡).*$/u, '')
    .replace(/\s+dejar\b.*$/i, '')
    .replace(/\b\d{1,3}(?:[.,]\d+)?\s*%/g, ' ') // probabilidad
    .replace(/^\s*\d{1,3}(?:\t+|\s{2,}|\)|\.(?=\s)(?!\s*(?:FC|FSV|SC|FK|HNK)\b))\s*/u, '') // número de fila
    .replace(/[\t ]+/g, ' ')
    .trim();

  const ln = findLine(t);
  if (!ln) return { row, reason: 'no encontré la línea: escribe +1.5 / −2.5 (o «más de 1.5» / «menos de 2.5»)' };
  const before = t.slice(0, ln.index).trim();
  const after = t.slice(ln.index + ln.length).trim();
  const oddsMatch = after.match(/(\d+[.,]\d+)/);
  const odds = oddsMatch && num(oddsMatch[1]!) > 1 && num(oddsMatch[1]!) < 200 ? num(oddsMatch[1]!) : undefined;

  // la palabra del mercado va antes de la línea en una tabla ("Total goles +1.5") y después en texto libre ("más de 1.5 goles")
  let matchText: string;
  let marketText: string;
  const k = before.search(KEYWORD);
  if (k >= 0) {
    if (k === 0) return { row, reason: 'falta el partido (escribe Local–Visita antes del mercado)' };
    matchText = before.slice(0, k).trim();
    marketText = before.slice(k);
  } else {
    const ka = after.search(KEYWORD);
    if (ka < 0) return { row, reason: 'no encontré el mercado: escribe «Total goles», «Goles <equipo>», «Córners»…' };
    matchText = before;
    marketText = after.slice(ka).replace(/[\d.,]+/g, ' '); // sin la cuota que pueda venir detrás
  }
  if (!/goles?|c[oó]rners?|esquinas?/i.test(marketText)) return { row, reason: 'falta «goles» o «córners» en el mercado' };
  const sp = splitMatch(matchText);
  if (!sp) return { row, reason: 'no entendí el partido: escríbelo como Local–Visita' };
  const kind: PickKind = /c[oó]rners?|esquinas?/i.test(marketText) ? 'corners' : 'goals';
  const team = marketText.replace(NOISE_WORDS, ' ').replace(/\s+/g, ' ').trim() || undefined;
  return { row, home: sp[0], away: sp[1], kind, ...(team ? { team } : {}), side: ln.side, line: ln.line, ...(odds ? { odds } : {}) };
}

/** Texto pegado (una fila por línea) → picks + filas omitidas con su razón. Sin duplicados. */
export function extractPicks(text: string): Extraction {
  const picks: PickRequest[] = [];
  const skipped: RowSkip[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const r = parseRow(line);
    if (!r) continue;
    if ('reason' in r) { skipped.push(r); continue; }
    const key = [r.home, r.away, r.kind, r.team ?? '', r.side, r.line].map((x) => fold(String(x))).join('|');
    if (seen.has(key)) { skipped.push({ row: r.row, reason: 'repetida' }); continue; }
    seen.add(key);
    picks.push(r);
  }
  return { picks, skipped };
}

// ── partido: nombres escritos → evento del feed ─────────────────────────────────────────────────────────────

const STOP = new Set(['fc', 'sk', 'nk', 'ask', 'tsv', 'sv', 'fk', 'ac', 'as', 'cd', 'ud', 'ca', 'sc', 'cf', 'afc', 'hnk', 'de', 'da', 'do', 'del', 'club']);
const tokens = (s: string): string[] => {
  const all = fold(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const kept = all.filter((x) => !STOP.has(x));
  return kept.length ? kept : all;
};
const lev1 = (a: string, b: string): boolean => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
const near = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && lev1(a, b));

/** 0 = no es ese equipo; hasta 1 = coincide exacto (menos si el feed trae palabras de más: "Rapid" ≈ "SK Rapid Viena"). */
export function teamScore(written: string, feedName: string): number {
  const w = tokens(written);
  const f = tokens(feedName);
  if (!w.length || !f.length) return 0;
  if (!w.every((x) => f.some((y) => near(x, y)))) return 0;
  return w.length / f.length;
}

export interface EventInfo {
  eventId: number;
  name: string;
  competition: string;
  startMs: number;
  /** Minutos que faltan para el saque (negativo = ya empezó). */
  minutes: number;
}

const startOf = (m: NovibetMatch) => Date.parse(m.startDateTimeUtc);

/** El partido de Novibet que corresponde a "Local–Visita": ambos equipos deben coincidir (así "Hertha" no es "Hertha Wels"). */
export function findEvent(req: Pick<PickRequest, 'home' | 'away'>, matches: NovibetMatch[], now = Date.now()): { match: NovibetMatch; alternatives: NovibetMatch[]; swapped: boolean } | undefined {
  const cands = matches
    .map((m) => {
      const a = teamScore(req.home, m.home) * teamScore(req.away, m.away);
      const b = teamScore(req.home, m.away) * teamScore(req.away, m.home);
      return { m, s: Math.max(a, b), swapped: b > a };
    })
    .filter((c) => c.s > 0)
    .sort((x, y) => Number(startOf(x.m) < now) - Number(startOf(y.m) < now) || y.s - x.s || startOf(x.m) - startOf(y.m));
  const best = cands[0];
  if (!best) return undefined;
  return { match: best.m, alternatives: cands.slice(1).filter((c) => c.s >= best.s - 0.15).map((c) => c.m), swapped: best.swapped };
}

// ── mercado: línea pedida → selección real ──────────────────────────────────────────────────────────────────

const SYS: Record<PickKind, { total: string; home: string; away: string }> = {
  goals: { total: 'SOCCER_UNDER_OVER', home: 'SOCCER_HOME_UNDER_OVER', away: 'SOCCER_AWAY_UNDER_OVER' },
  corners: { total: 'SOCCER_CORNERS_UNDER_OVER', home: 'SOCCER_CORNERS_HOME_UNDER_OVER', away: 'SOCCER_CORNERS_AWAY_UNDER_OVER' },
};

/** Categorías del feed donde vive cada pick (la línea principal sale en MAIN y las demás en GOALS/CORNERS). */
export const aliasesFor = (req: Pick<PickRequest, 'kind' | 'team'>): MarketFilterAlias[] =>
  req.kind === 'goals' ? (req.team ? ['GOALS'] : ['MAIN', 'GOALS']) : req.team ? ['CORNERS'] : ['MAIN', 'CORNERS'];

const describe = (r: PickRequest) => `${r.kind === 'goals' ? 'goles' : 'córners'}${r.team ? ` de ${r.team}` : ' del partido'} ${r.side === 'O' ? 'más' : 'menos'} de ${r.line}`;

export type ResolvedPick =
  | { ok: true; req: PickRequest; event: EventInfo; pick: NovibetPick; marketCaption: string; price: number; available: boolean; warnings: string[]; /** de quién es el total: el partido o uno de los dos equipos */ scope: 'match' | 'home' | 'away' }
  | { ok: false; req: PickRequest; error: string };

/** De qué equipo del partido habla el pick ("Hertha" → visita de Holstein Kiel–Hertha Berlin). */
function teamSide(team: string, m: NovibetMatch): 'home' | 'away' | string {
  const h = teamScore(team, m.home);
  const a = teamScore(team, m.away);
  if (h > 0 && a === 0) return 'home';
  if (a > 0 && h === 0) return 'away';
  return h === 0 ? `«${team}» no es ninguno de los dos equipos (${m.home} / ${m.away})` : `«${team}» podría ser cualquiera de los dos equipos (${m.home} / ${m.away})`;
}

export function resolveInMarkets(req: PickRequest, m: NovibetMatch, markets: NovibetMarket[], now = Date.now()): ResolvedPick {
  const startMs = startOf(m);
  const event: EventInfo = { eventId: m.eventId, name: `${m.home} vs ${m.away}`, competition: `${m.region} - ${m.competition}`, startMs, minutes: Math.round((startMs - now) / 60000) };
  const fail = (error: string): ResolvedPick => ({ ok: false, req, error });
  if (event.minutes < 0) return fail(`${event.name} ya empezó (Novibet lo muestra en vivo; los mercados pre-partido ya no están)`);

  let target = SYS[req.kind].total;
  let scope: 'match' | 'home' | 'away' = 'match';
  if (req.team) {
    const side = teamSide(req.team, m);
    if (side !== 'home' && side !== 'away') return fail(side);
    target = SYS[req.kind][side];
    scope = side;
  }
  const same = markets.filter((x) => baseSysname(x.sysname) === target);
  const code = req.side;
  for (const mk of same) {
    const sel = mk.selections.find((s) => s.code === code && Number(lineOf(s)) === req.line);
    if (!sel) continue;
    const warnings: string[] = [];
    if (event.minutes < 12) warnings.push(`empieza en ${event.minutes} min: Novibet cierra el pre-partido unos 10 min antes, puede fallar`);
    if (!sel.isAvailable) warnings.push('Novibet la marca como no disponible ahora');
    const price = Number(sel.price.toFixed(2));
    if (req.odds && Math.abs(price - req.odds) > 0.03) warnings.push(`la cuota hoy es ${price.toFixed(2)} (tu tabla decía ${req.odds.toFixed(2)})`);
    return { ok: true, req, event, pick: { eventId: m.eventId, url: matchUrl(m), marketId: mk.marketId, caption: sel.caption, alias: mk.filterAlias }, marketCaption: mk.caption, price, available: sel.isAvailable, warnings, scope };
  }
  const lines = [...new Set(same.flatMap((x) => x.selections.filter((s) => s.code === code).map((s) => lineOf(s))).filter((x): x is string => !!x))].sort((p, q) => Number(p) - Number(q));
  return fail(lines.length ? `Novibet no tiene ${describe(req)} en ${event.name}; líneas ${req.side === 'O' ? 'más' : 'menos'} que sí ofrece: ${lines.join(', ')}` : `Novibet no ofrece ese mercado (${describe(req)}) en ${event.name}`);
}

export interface ResolveOptions {
  now?: number;
  /** Cuántos días del feed leer (0 = hoy, 1 = mañana…). */
  days?: number;
}

/** Busca el partido y la selección de cada pick en el feed (solo lectura). El resultado va en el mismo orden que `reqs`. */
export async function resolvePicks(feed: FeedSession, reqs: PickRequest[], opts: ResolveOptions = {}): Promise<ResolvedPick[]> {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 4;
  const byId = new Map<number, NovibetMatch>();
  const dayErrors: string[] = [];
  for (let d = 0; d < days; d++) {
    // un día que falla no tumba a los demás, PERO si fallan todos el error se dice tal cual: antes se tragaba y salía el falso
    // «no encontré el partido» cuando en realidad no se pudo ni abrir Novibet (perfil ocupado, Cloudflare…)
    const list = await listMatches(feed, d).catch((e: unknown) => { dayErrors.push(e instanceof Error ? e.message : String(e)); return [] as NovibetMatch[]; });
    for (const m of list) if (!byId.has(m.eventId)) byId.set(m.eventId, m);
  }
  if (!byId.size && dayErrors.length) throw new Error(`No pude leer los partidos de Novibet: ${dayErrors[0]}`);
  const matches = [...byId.values()];
  const cache = new Map<string, NovibetMarket[]>();
  const marketsOf = async (eventId: number, alias: MarketFilterAlias) => {
    const key = `${eventId}:${alias}`;
    if (!cache.has(key)) cache.set(key, (await eventMarkets(feed, eventId, alias).catch((e: unknown) => { throw new Error(`No pude leer los mercados «${alias}» del partido ${eventId}: ${e instanceof Error ? e.message : String(e)}`); })).markets);
    return cache.get(key)!;
  };
  const out: ResolvedPick[] = [];
  for (const req of reqs) {
    const found = findEvent(req, matches, now);
    if (!found) { out.push({ ok: false, req, error: `no encontré «${req.home}» vs «${req.away}» en Novibet (hoy ni en los próximos ${days - 1} días)` }); continue; }
    const markets = (await Promise.all(aliasesFor(req).map((a) => marketsOf(found.match.eventId, a)))).flat();
    const r = resolveInMarkets(req, found.match, markets, now);
    if (r.ok && found.alternatives.length) r.warnings.push(`también coincide: ${found.alternatives.map((a) => `${a.home} vs ${a.away}`).join(', ')} (se usó el más próximo)`);
    out.push(r);
  }
  return out;
}

// ── piernas que se pisan entre sí ────────────────────────────────────────────────────────────────────────────

type OkPick = Extract<ResolvedPick, { ok: true }>;
const legLabel = (r: OkPick) => `${r.pick.caption} ${r.req.kind === 'goals' ? 'goles' : 'córners'}${r.req.team ? ` de ${r.req.team}` : ''}`;

export interface LegCheck {
  /** Piernas que otra del mismo partido ya incluye (más de 9.5 incluye más de 7.5): Novibet las quita del Bet Builder y no suman cuota. */
  redundant: { leg: string; because: string }[];
  /** Combinaciones que no pueden cumplirse nunca a la vez (más de 9.5 y menos de 7.5). */
  impossible: string[];
}

/** Revisa las piernas del mismo partido, mercado y equipo: solo la línea más exigente cuenta; un «más de» sobre un «menos de» es imposible. */
export function checkLegs(picks: OkPick[]): LegCheck {
  const out: LegCheck = { redundant: [], impossible: [] };
  const groups = new Map<string, OkPick[]>();
  for (const r of picks) {
    const k = `${r.event.eventId}|${r.req.kind}|${r.scope}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const pickBy = (xs: OkPick[], better: (a: number, b: number) => boolean) => xs.reduce((a, b) => (better(b.req.line, a.req.line) ? b : a), xs[0]!);
  for (const g of groups.values()) {
    const over = g.filter((x) => x.req.side === 'O');
    const under = g.filter((x) => x.req.side === 'U');
    const hiOver = over.length ? pickBy(over, (b, a) => b > a) : undefined; // más de 9.5 ⊃ más de 7.5
    const loUnder = under.length ? pickBy(under, (b, a) => b < a) : undefined; // menos de 2.5 ⊃ menos de 4.5
    for (const o of over) if (o !== hiOver) out.redundant.push({ leg: legLabel(o), because: legLabel(hiOver!) });
    for (const u of under) if (u !== loUnder) out.redundant.push({ leg: legLabel(u), because: legLabel(loUnder!) });
    if (hiOver && loUnder && hiOver.req.line >= loUnder.req.line) out.impossible.push(`${legLabel(hiOver)} y ${legLabel(loUnder)} (${hiOver.event.name}) no pueden cumplirse a la vez`);
  }
  return out;
}

// ── armar el cupón ──────────────────────────────────────────────────────────────────────────────────────────

/** Lo que se necesita del cupón (NovibetSlip lo cumple; en pruebas se simula). */
export interface SlipLike {
  clear(): Promise<void>;
  add(picks: NovibetPick[]): Promise<NovibetSlipView>;
  createBetBuilders(): Promise<NovibetSlipView>;
  setStake(amount: number, mode: 'single' | 'parlay'): Promise<boolean>;
  release(): void;
}

export interface BuildResult {
  view: NovibetSlipView;
  mode: 'single' | 'parlay';
  /** Se pulsó «Crear Bet Builder» (≥2 piernas del mismo partido). */
  betBuilder: boolean;
  stake?: number;
  /** El monto quedó escrito en la caja del cupón. */
  stakeOk?: boolean;
}

/**
 * Vacía el cupón, mete las selecciones, crea el Bet Builder de cada partido con ≥2 piernas y escribe el monto. Nunca
 * pulsa «Apostar»: al final levanta la guarda de red solo para que el clic de la PERSONA no sea bloqueado.
 * `auto`: 1 selección = sencilla, 2 o más = parlay.
 */
export async function buildSlip(slip: SlipLike, picks: NovibetPick[], opts: { stake?: number; mode?: 'auto' | 'single' | 'parlay' } = {}): Promise<BuildResult> {
  const mode = !opts.mode || opts.mode === 'auto' ? (picks.length === 1 ? 'single' : 'parlay') : opts.mode;
  if (!picks.length) throw new Error('no hay selecciones que meter');
  if (mode === 'single' && picks.length !== 1) throw new Error(`una apuesta sencilla lleva 1 selección y hay ${picks.length}: usa «Parlay» o «Auto»`);
  if (mode === 'parlay' && picks.length < 2) throw new Error('un parlay necesita al menos 2 selecciones');
  const perEvent = new Map<number, number>();
  for (const p of picks) perEvent.set(p.eventId, (perEvent.get(p.eventId) ?? 0) + 1);
  const wantBB = [...perEvent.values()].some((n) => n >= 2);
  await slip.clear();
  let view = await slip.add(picks);
  if (wantBB) view = await slip.createBetBuilders();
  const stakeOk = opts.stake ? await slip.setStake(opts.stake, view.parleyAmerican ? 'parlay' : 'single') : undefined;
  slip.release();
  return { view, mode, betBuilder: wantBB, ...(opts.stake ? { stake: opts.stake, stakeOk } : {}) };
}
