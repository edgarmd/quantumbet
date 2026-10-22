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
 *   "Birmingham vs QPR - Birmingham más de 0.5 goles"                        → partido y, tras el guion, el equipo del total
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
/** Tiempo de juego del mercado: todo el partido, 1.er tiempo o 2.º tiempo. */
export type Period = 'full' | '1H' | '2H';

export interface PickRequest {
  /** La fila tal como se escribió (para mostrarla en errores). */
  row: string;
  /** Los equipos tal como se escribieron: "Rapid–Hartberg", "Everton" o "Man City Ipswich" (sin separador). */
  teams: string;
  /** Local y visita, solo cuando venían separados ("Rapid–Hartberg", "Rapid vs Hartberg"). */
  home?: string;
  away?: string;
  kind: PickKind;
  period?: Period;
  /** Equipo dueño del total, como se escribió ("Hertha"); sin valor = total del partido (o, con un solo equipo, de ese equipo). */
  team?: string;
  /** Se escribió «partido»: con un solo equipo nombrado, el total es el del partido y no el del equipo. */
  wholeMatch?: boolean;
  side: 'O' | 'U';
  line: number;
  /** Cuota que traía la tabla; solo sirve para avisar si cambió. */
  odds?: number;
  /** Cómo se interpretó algo que no estaba escrito literal (p. ej. «gol primer tiempo» = más de 0.5). */
  note?: string;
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
const KEYWORD = /\b(?:total(?:es)?|gol(?:es)?|c[oó]rners?|esquinas?)\b/i;
const NOISE_WORDS = /\b(?:total(?:es)?|gol(?:es)?|c[oó]rners?|esquinas?|de|del|equipo|partido|en|el|la|los|las|durante|tiempo|mitad)\b/gi;
const P1 = /\b(?:primer[oa]?\s+(?:tiempo|mitad|parte)|1\s*(?:er|ro|[º°o])?\s*(?:tiempo|mitad|t)\b|1h\b|1st\s+half|first\s+half)/i;
const P2 = /\b(?:segund[oa]\s+(?:tiempo|mitad|parte)|2\s*(?:do|da|[º°o])?\s*(?:tiempo|mitad|t)\b|2h\b|2nd\s+half|second\s+half)/i;

/** La línea de la apuesta: `+1.5` / `-4.5` (más / menos de) o "más de 1.5" / "menos de 4.5" / "over" / "under". */
function findLine(t: string): { index: number; length: number; side: 'O' | 'U'; line: number } | undefined {
  const re = /(?<![\w.])([+-])\s*(\d+(?:[.,]\d+)?)|\b(m[aá]s|menos|over|under)\b\s*(?:de\s+)?(\d+(?:[.,]\d+)?)/i;
  const m = re.exec(t);
  if (!m) return undefined;
  if (m[1]) return { index: m.index, length: m[0].length, side: m[1] === '+' ? 'O' : 'U', line: num(m[2]!) };
  return { index: m.index, length: m[0].length, side: /^(m[aá]s|over)$/i.test(m[3]!) ? 'O' : 'U', line: num(m[4]!) };
}

/** "Rapid–Hartberg" / "Rapid vs Hartberg" / "Rapid - Hartberg" → [local, visita]; sin separador → undefined. */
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

  // tiempo de juego: «primer tiempo» / «1T» / «segunda mitad»…
  let period: Period = 'full';
  if (P1.test(t)) { period = '1H'; t = t.replace(P1, ' ').replace(/\s+/g, ' ').trim(); }
  else if (P2.test(t)) { period = '2H'; t = t.replace(P2, ' ').replace(/\s+/g, ' ').trim(); }

  let note: string | undefined;
  let ln = findLine(t);
  if (!ln) {
    // «Man City Ipswich gol primer tiempo»: un «gol» en un tiempo, sin número, es más de 0.5 goles de ese tiempo
    if (period !== 'full' && /\bgol(?:es)?\b/i.test(t) && !/c[oó]rners?|esquinas?/i.test(t)) {
      ln = { index: t.length, length: 0, side: 'O', line: 0.5 };
      note = `«gol ${period === '1H' ? 'en el primer tiempo' : 'en el segundo tiempo'}» lo leí como más de 0.5 goles en ese tiempo`;
    } else return { row, reason: 'no encontré la línea: escribe +1.5 / −2.5 (o «más de 1.5» / «menos de 2.5»)' };
  }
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
  if (!/gol(?:es)?|c[oó]rners?|esquinas?/i.test(marketText)) return { row, reason: 'falta «goles» o «córners» en el mercado' };
  const wholeMatch = /\bpartido\b/i.test(matchText) || undefined;
  matchText = matchText.replace(/\bpartido\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!matchText) return { row, reason: 'falta el equipo o el partido' };
  const kind: PickKind = /c[oó]rners?|esquinas?/i.test(marketText) ? 'corners' : 'goals';
  let team = marketText.replace(NOISE_WORDS, ' ').replace(/\s+/g, ' ').trim() || undefined;
  matchText = matchText.replace(/[\s:–—-]+$/, '').trim();
  // «Birmingham vs QPR - Birmingham más de 0.5 goles» / «Birmingham–QPR: Birmingham»: el partido y, tras el último
  // separador, el equipo dueño del total (los dos puntos siempre lo marcan; el guion, solo si sobra un tercer nombre)
  const colon = /^(.+?)\s*:\s*(.+)$/.exec(matchText);
  let sp = colon ? undefined : splitMatch(matchText);
  const tail = sp ? undefined : colon ?? /^(.+)(?:\s[-–—]\s|\s*[–—]\s*)(.+)$/.exec(matchText);
  const tailSplit = tail ? splitMatch(tail[1]!.trim()) : undefined;
  if (!tailSplit && colon) sp = splitMatch(matchText);
  if (tail && tailSplit) {
    sp = tailSplit;
    matchText = tail[1]!.trim();
    team ??= tail[2]!.trim();
  }
  return {
    row,
    teams: matchText,
    ...(sp ? { home: sp[0], away: sp[1] } : {}),
    kind,
    period,
    ...(team ? { team } : {}),
    ...(wholeMatch ? { wholeMatch } : {}),
    side: ln.side,
    line: ln.line,
    ...(odds ? { odds } : {}),
    ...(note ? { note } : {}),
  };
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
    const key = [r.home && r.away ? `${r.home}|${r.away}` : r.teams, r.kind, r.period, r.team ?? '', r.side, r.line].map((x) => fold(String(x))).join('|');
    if (seen.has(key)) { skipped.push({ row: r.row, reason: 'repetida' }); continue; }
    seen.add(key);
    picks.push(r);
  }
  return { picks, skipped };
}

// ── partido: nombres escritos → evento del feed ─────────────────────────────────────────────────────────────

const STOP = new Set(['fc', 'sk', 'nk', 'ask', 'tsv', 'sv', 'fk', 'ac', 'as', 'cd', 'ud', 'ca', 'sc', 'cf', 'afc', 'hnk', 'de', 'da', 'do', 'del', 'club']);
/** Abreviaturas que un tipster escribe y el feed no usa. */
const ABBR: Record<string, string> = { utd: 'united', spurs: 'tottenham', wolves: 'wolverhampton', nottm: 'nottingham', gladbach: 'monchengladbach', boro: 'middlesbrough', barca: 'barcelona', atleti: 'atletico' };
const tokens = (s: string): string[] => {
  const all = fold(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean).map((x) => ABBR[x] ?? x);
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
/** `w` (lo escrito) es la misma palabra que `f` (el feed): igual, abreviatura ("man" → "manchester") o una letra de diferencia. */
const near = (w: string, f: string) => w === f || (w.length >= 3 && f.startsWith(w)) || (w.length >= 5 && f.length >= 5 && lev1(w, f));

/** "qpr" son las iniciales de "Queens Park Rangers" (también "psg", "wba"). */
const isAcronym = (w: string, feedName: string) => {
  const all = fold(feedName).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const kept = all.filter((x) => !STOP.has(x));
  return [all, kept].some((f) => f.length >= 2 && f.map((x) => x[0]).join('') === w);
};

/** 0 = no es ese equipo; hasta 1 = coincide exacto (menos si el feed trae palabras de más: "Rapid" ≈ "SK Rapid Viena"). */
export function teamScore(written: string, feedName: string): number {
  const w = tokens(written);
  const f = tokens(feedName);
  if (!w.length || !f.length) return 0;
  if (w.length === 1 && /^[a-z]{2,4}$/.test(w[0]!) && isAcronym(w[0]!, feedName)) return 1;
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

/** Femenil, juveniles y filiales: «Everton (F)», «Hertha BSC Sub 19», «Rapid Vienna II». */
const VARIANT = /\((?:f|w|fem)\)|\b(?:femenil|women|reservas?)\b|\b(?:sub|u)[\s-]?\d{2}\b|\s(?:ii|iii|b|w)$/;
const isVariant = (name: string) => VARIANT.test(fold(name).trim());
/** ¿`other` es otro equipo (no una filial/femenil de lo mismo que no se escribió) con el que se puede confundir lo escrito? */
const confusable = (written: string, top: string, other: string) =>
  fold(other) !== fold(top) && !(isVariant(other) && !isVariant(top) && !isVariant(written));

const startOf = (m: NovibetMatch) => Date.parse(m.startDateTimeUtc);
const byStart = (now: number) => (x: NovibetMatch, y: NovibetMatch) => Number(startOf(x) < now) - Number(startOf(y) < now) || startOf(x) - startOf(y);

/** El partido de Novibet que corresponde a "Local–Visita": ambos equipos deben coincidir (así "Hertha" no es "Hertha Wels"). */
export function findEvent(req: { home?: string; away?: string }, matches: NovibetMatch[], now = Date.now()): { match: NovibetMatch; alternatives: NovibetMatch[]; /** partidos de OTROS equipos que coinciden igual de bien: se pregunta cuál */ ambiguous: NovibetMatch[]; swapped: boolean } | undefined {
  if (!req.home || !req.away) return undefined;
  const { home, away } = req;
  const cands = matches
    .map((m) => {
      const a = teamScore(home, m.home) * teamScore(away, m.away);
      const b = teamScore(home, m.away) * teamScore(away, m.home);
      return { m, s: Math.max(a, b), swapped: b > a };
    })
    .filter((c) => c.s > 0)
    .sort((x, y) => Number(startOf(x.m) < now) - Number(startOf(y.m) < now) || y.s - x.s || startOf(x.m) - startOf(y.m));
  const best = cands[0];
  if (!best) return undefined;
  const alternatives = cands.slice(1).filter((c) => c.s >= best.s - 0.15).map((c) => c.m);
  const name = (m: NovibetMatch) => `${m.home} vs ${m.away}`;
  const ambiguous = alternatives.filter((m) => startOf(m) >= now && confusable(`${home} ${away}`, name(best.m), name(m)));
  return { match: best.m, alternatives, ambiguous, swapped: best.swapped };
}

export interface TextEvent {
  match: NovibetMatch;
  alternatives: NovibetMatch[];
  /** `pair`: el texto nombra los dos equipos del partido · `team`: nombra uno solo (se toma su próximo partido). */
  mode: 'pair' | 'team';
  /** Con `team`: de qué lado juega ese equipo en el partido elegido. */
  side?: 'home' | 'away';
  /** Partidos de OTROS equipos que coinciden con lo escrito («Birmingham» → Birmingham City y Birmingham Legion): se pregunta cuál. */
  ambiguous: NovibetMatch[];
}

/**
 * Partido a partir de nombres SIN separador: «Everton» (un equipo → su próximo partido) o «Man City Ipswich» (dos equipos
 * pegados → se prueban todas las formas de partir el texto y gana la que coincide con un partido real).
 */
export function findEventByText(teams: string, matches: NovibetMatch[], now = Date.now()): TextEvent | undefined {
  const words = teams.split(/\s+/).filter(Boolean);
  const best = new Map<number, { m: NovibetMatch; s: number; mode: 'pair' | 'team'; side?: 'home' | 'away' }>();
  const offer = (c: { m: NovibetMatch; s: number; mode: 'pair' | 'team'; side?: 'home' | 'away' }) => {
    const prev = best.get(c.m.eventId);
    if (!prev || (c.mode === 'pair' && prev.mode === 'team') || (c.mode === prev.mode && c.s > prev.s)) best.set(c.m.eventId, c);
  };
  for (const m of matches) {
    const sh = teamScore(teams, m.home);
    const sa = teamScore(teams, m.away);
    if (sh > 0 || sa > 0) offer({ m, s: Math.max(sh, sa), mode: 'team', side: sh >= sa ? 'home' : 'away' });
    for (let k = 1; k < words.length; k++) {
      const A = words.slice(0, k).join(' ');
      const B = words.slice(k).join(' ');
      const s = Math.max(teamScore(A, m.home) * teamScore(B, m.away), teamScore(A, m.away) * teamScore(B, m.home));
      if (s > 0) offer({ m, s, mode: 'pair' });
    }
  }
  const cands = [...best.values()].sort((x, y) => Number(startOf(x.m) < now) - Number(startOf(y.m) < now) || Number(y.mode === 'pair') - Number(x.mode === 'pair') || y.s - x.s || startOf(x.m) - startOf(y.m));
  const top = cands[0];
  if (!top) return undefined;
  const rest = cands.slice(1).filter((c) => c.mode === top.mode && (top.mode === 'team' || c.s >= top.s - 0.15)).sort((x, y) => byStart(now)(x.m, y.m));
  const label = (c: (typeof cands)[number]) => (c.mode === 'team' ? (c.side === 'home' ? c.m.home : c.m.away) : `${c.m.home} vs ${c.m.away}`);
  const seen = new Set<string>([fold(label(top))]);
  const ambiguous = rest
    .filter((c) => startOf(c.m) >= now && (top.mode === 'pair' || c.s >= top.s * 0.5) && confusable(teams, label(top), label(c)))
    .filter((c) => !seen.has(fold(label(c))) && !!seen.add(fold(label(c)))) // de cada equipo, solo su próximo partido
    .map((c) => c.m);
  return { match: top.m, alternatives: rest.slice(0, 3).map((c) => c.m), mode: top.mode, ...(top.side ? { side: top.side } : {}), ambiguous: ambiguous.slice(0, 5) };
}

// ── mercado: línea pedida → selección real ──────────────────────────────────────────────────────────────────

type SysSet = { total: string; home: string; away: string };
const SYS: Record<PickKind, Record<Period, SysSet>> = {
  goals: {
    full: { total: 'SOCCER_UNDER_OVER', home: 'SOCCER_HOME_UNDER_OVER', away: 'SOCCER_AWAY_UNDER_OVER' },
    '1H': { total: 'SOCCER_FIRST_HALF_UNDER_OVER', home: 'SOCCER_FIRST_HALF_HOME_UNDER_OVER', away: 'SOCCER_FIRST_HALF_AWAY_UNDER_OVER' },
    '2H': { total: 'SOCCER_SECOND_HALF_UNDER_OVER', home: 'SOCCER_SECOND_HALF_HOME_UNDER_OVER', away: 'SOCCER_SECOND_HALF_AWAY_UNDER_OVER' },
  },
  corners: {
    full: { total: 'SOCCER_CORNERS_UNDER_OVER', home: 'SOCCER_CORNERS_HOME_UNDER_OVER', away: 'SOCCER_CORNERS_AWAY_UNDER_OVER' },
    '1H': { total: 'SOCCER_CORNERS_FIRST_HALF_UNDER_OVER', home: 'SOCCER_CORNERS_FIRST_HALF_HOME_UNDER_OVER', away: 'SOCCER_CORNERS_FIRST_HALF_AWAY_UNDER_OVER' },
    '2H': { total: 'SOCCER_CORNERS_SECOND_HALF_UNDER_OVER', home: 'SOCCER_CORNERS_SECOND_HALF_HOME_UNDER_OVER', away: 'SOCCER_CORNERS_SECOND_HALF_AWAY_UNDER_OVER' },
  },
};

/** Categorías del feed donde vive cada pick (la línea principal sale en MAIN; las demás en GOALS/CORNERS; los tiempos en HALVES). */
export const aliasesFor = (req: Pick<PickRequest, 'kind' | 'period'>): MarketFilterAlias[] => {
  const half = (req.period ?? 'full') !== 'full';
  return req.kind === 'goals' ? (half ? ['MAIN', 'GOALS', 'HALVES'] : ['MAIN', 'GOALS']) : half ? ['CORNERS', 'HALVES'] : ['MAIN', 'CORNERS'];
};

const PERIOD_ES: Record<Period, string> = { full: '', '1H': ' en el 1.er tiempo', '2H': ' en el 2.º tiempo' };
const describe = (r: PickRequest, scopeLabel?: string) =>
  `${r.kind === 'goals' ? 'goles' : 'córners'}${scopeLabel ? ` de ${scopeLabel}` : r.team ? ` de ${r.team}` : ' del partido'}${PERIOD_ES[r.period ?? 'full']} ${r.side === 'O' ? 'más' : 'menos'} de ${r.line}`;

export type ResolvedPick =
  | { ok: true; req: PickRequest; event: EventInfo; pick: NovibetPick; marketCaption: string; price: number; available: boolean; warnings: string[]; /** cómo se interpretó algo no literal */ notes: string[]; /** de quién es el total: el partido o uno de los dos equipos */ scope: 'match' | 'home' | 'away' }
  | { ok: false; req: PickRequest; error: string; /** lo escrito coincide con varios partidos: la persona elige uno */ options?: MatchOption[] };

/** Un partido posible para una jugada ambigua, con la cuota que tendría ahí (si Novibet ofrece esa línea). */
export interface MatchOption {
  eventId: number;
  name: string;
  competition: string;
  startMs: number;
  price?: number;
}

/** De qué equipo del partido habla el pick ("Hertha" → visita de Holstein Kiel–Hertha Berlin). */
function teamSide(team: string, m: NovibetMatch): 'home' | 'away' | string {
  const h = teamScore(team, m.home);
  const a = teamScore(team, m.away);
  if (h > 0 && a === 0) return 'home';
  if (a > 0 && h === 0) return 'away';
  return h === 0 ? `«${team}» no es ninguno de los dos equipos (${m.home} / ${m.away})` : `«${team}» podría ser cualquiera de los dos equipos (${m.home} / ${m.away})`;
}

/**
 * `forcedSide`: el pick nombraba UN solo equipo («Everton más de 0.5 goles»): el total es de ese equipo y `req.team` no
 * existe; el lado lo da el partido que se encontró.
 */
export function resolveInMarkets(req: PickRequest, m: NovibetMatch, markets: NovibetMarket[], now = Date.now(), forcedSide?: 'home' | 'away'): ResolvedPick {
  const startMs = startOf(m);
  const event: EventInfo = { eventId: m.eventId, name: `${m.home} vs ${m.away}`, competition: `${m.region} - ${m.competition}`, startMs, minutes: Math.round((startMs - now) / 60000) };
  const fail = (error: string): ResolvedPick => ({ ok: false, req, error });
  if (event.minutes < 0) return fail(`${event.name} ya empezó (Novibet lo muestra en vivo; los mercados pre-partido ya no están)`);

  const set = SYS[req.kind][req.period ?? 'full'];
  let target = set.total;
  let scope: 'match' | 'home' | 'away' = 'match';
  const notes: string[] = req.note ? [req.note] : [];
  let scopeLabel: string | undefined;
  if (forcedSide) {
    scope = forcedSide;
    target = set[forcedSide];
    scopeLabel = forcedSide === 'home' ? m.home : m.away;
    notes.push(`«${req.teams}» es un solo equipo: tomé ${req.kind === 'goals' ? 'los goles' : 'los córners'} de ${scopeLabel} (si querías el total del partido, escribe Local–Visita o añade «partido»)`);
  } else if (req.team) {
    const side = teamSide(req.team, m);
    if (side !== 'home' && side !== 'away') return fail(side);
    target = set[side];
    scope = side;
  }
  const same = markets.filter((x) => baseSysname(x.sysname) === target);
  for (const mk of same) {
    const sel = mk.selections.find((s) => s.code === req.side && Number(lineOf(s)) === req.line);
    if (!sel) continue;
    const warnings: string[] = [];
    if (event.minutes < 12) warnings.push(`empieza en ${event.minutes} min: Novibet cierra el pre-partido unos 10 min antes, puede fallar`);
    if (!sel.isAvailable) warnings.push('Novibet la marca como no disponible ahora');
    const price = Number(sel.price.toFixed(2));
    if (req.odds && Math.abs(price - req.odds) > 0.03) warnings.push(`la cuota hoy es ${price.toFixed(2)} (tu tabla decía ${req.odds.toFixed(2)})`);
    return { ok: true, req, event, pick: { eventId: m.eventId, url: matchUrl(m), marketId: mk.marketId, caption: sel.caption, alias: mk.filterAlias }, marketCaption: mk.caption, price, available: sel.isAvailable, warnings, notes, scope };
  }
  const lines = [...new Set(same.flatMap((x) => x.selections.filter((s) => s.code === req.side).map((s) => lineOf(s))).filter((x): x is string => !!x))].sort((p, q) => Number(p) - Number(q));
  return fail(lines.length ? `Novibet no tiene ${describe(req, scopeLabel)} en ${event.name}; líneas ${req.side === 'O' ? 'más' : 'menos'} que sí ofrece: ${lines.join(', ')}` : `Novibet no ofrece ese mercado (${describe(req, scopeLabel)}) en ${event.name}`);
}

export interface ResolveOptions {
  now?: number;
  /** Cuántos días del feed leer (0 = hoy, 1 = mañana…). */
  days?: number;
  /** Partido que la persona eligió para una jugada ambigua: fila escrita → eventId. */
  choices?: Record<string, number>;
}

/** Cuota de la tabla «parecida» a la de Novibet: ±0.05 o ±5 %. */
const closeOdds = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.05, b * 0.05);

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
  const when = (m: NovibetMatch) => new Date(startOf(m)).toLocaleString('es-MX', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  for (const req of reqs) {
    let match: NovibetMatch;
    let alternatives: NovibetMatch[];
    let ambiguous: NovibetMatch[];
    let teamMode = false;
    if (req.home && req.away) {
      const f = findEvent(req, matches, now);
      if (!f) { out.push({ ok: false, req, error: `no encontré «${req.home}» vs «${req.away}» en Novibet (hoy ni en los próximos ${days - 1} días)` }); continue; }
      ({ match, alternatives, ambiguous } = f);
    } else {
      const f = findEventByText(req.teams, matches, now);
      if (!f) { out.push({ ok: false, req, error: `no encontré «${req.teams}» en Novibet (hoy ni en los próximos ${days - 1} días)` }); continue; }
      ({ match, alternatives, ambiguous } = f);
      // un solo equipo sin «Goles <equipo>»: el total es de ese equipo, salvo que escribas «partido»
      teamMode = f.mode === 'team' && !req.team && !req.wholeMatch;
    }
    const resolveAt = async (m: NovibetMatch) => {
      const markets = (await Promise.all(aliasesFor(req).map((a) => marketsOf(m.eventId, a)))).flat();
      const side = teamMode ? (teamScore(req.teams, m.home) >= teamScore(req.teams, m.away) ? 'home' : 'away') : undefined;
      return resolveInMarkets(req, m, markets, now, side);
    };

    const chosenId = opts.choices?.[req.row];
    if (chosenId !== undefined) {
      const chosen = byId.get(chosenId);
      if (!chosen) { out.push({ ok: false, req, error: 'el partido que elegiste ya no está en el listado de Novibet' }); continue; }
      const r = await resolveAt(chosen);
      if (r.ok) r.notes.push(`partido elegido por ti: ${r.event.name}`);
      out.push(r);
      continue;
    }

    if (ambiguous.length) {
      const options = [match, ...ambiguous];
      const tries = await Promise.all(options.map(resolveAt));
      const okTries = tries.filter((t): t is Extract<ResolvedPick, { ok: true }> => t.ok);
      // con la cuota de la tabla se desempata sola si solo un partido la tiene parecida
      const byOdds = req.odds ? okTries.filter((t) => closeOdds(t.price, req.odds!)) : [];
      if (byOdds.length === 1) {
        const r = byOdds[0]!;
        r.notes.push(`«${req.teams}» coincide con ${options.length} partidos; elegí ${r.event.name} porque su cuota (${r.price.toFixed(2)}) se parece a la tuya (${req.odds!.toFixed(2)})`);
        out.push(r);
        continue;
      }
      out.push({
        ok: false,
        req,
        error: `«${req.home && req.away ? `${req.home} vs ${req.away}` : req.teams}» coincide con ${options.length} partidos de Novibet: elige cuál en la lista`,
        options: options.map((m, i) => {
          const t = tries[i]!;
          return { eventId: m.eventId, name: `${m.home} vs ${m.away}`, competition: `${m.region} - ${m.competition}`, startMs: startOf(m), ...(t.ok ? { price: t.price } : {}) };
        }),
      });
      continue;
    }

    const r = await resolveAt(match);
    if (r.ok && alternatives.length) r.warnings.push(`también coincide: ${alternatives.map((a) => `${a.home} vs ${a.away} (${when(a)})`).join(', ')} — se usó el más próximo`);
    out.push(r);
  }
  return out;
}

// ── piernas que se pisan entre sí ────────────────────────────────────────────────────────────────────────────

type OkPick = Extract<ResolvedPick, { ok: true }>;
const legLabel = (r: OkPick) => `${r.pick.caption} ${r.req.kind === 'goals' ? 'goles' : 'córners'}${r.req.team ? ` de ${r.req.team}` : ''}${PERIOD_ES[r.req.period ?? 'full']}`;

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
    const k = `${r.event.eventId}|${r.req.kind}|${r.req.period ?? 'full'}|${r.scope}`;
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

// ── a otras casas ───────────────────────────────────────────────────────────────────────────────────────────

const PERIOD: Record<string, 'full_game' | 'first_half' | 'second_half'> = { full: 'full_game', '1H': 'first_half', '2H': 'second_half' };

/** Las jugadas ya resueltas en Novibet como apuesta v2 del motor: el partido con los nombres de la casa, sin adivinar nada. */
export function picksToBetLegs(ok: Array<Extract<ResolvedPick, { ok: true }>>): unknown[] {
  return ok.map((r) => {
    const [home, away] = r.event.name.split(' vs ');
    const team = r.scope === 'match' ? undefined : r.scope;
    const kind = r.req.kind === 'goals' ? (team ? 'team_total' : 'total') : team ? 'team_corners' : 'corners_total';
    return { sport: 'soccer', event: { home, away }, market: { kind, period: PERIOD[r.req.period ?? 'full'], ...(team ? { team } : {}) }, selection: { side: r.req.side === 'O' ? 'over' : 'under', line: r.req.line, ...(team ? { team: team === 'home' ? home : away } : {}) } };
  });
}

