/**
 * Picks escritos a mano (o pegados de una tabla) → selecciones del cupón de Novibet, SIN pasar por el catálogo
 * multicasa: el texto se interpreta aquí, el partido se busca en el feed de Novibet (fútbol y básquetbol, incluido lo que se
 * está jugando) y el mercado se toma de las cuotas reales de ese partido. Entiende totales (más/menos) de goles, córners y
 * puntos, del partido o de un equipo; hándicap de básquetbol; y los mercados sin línea: ganador/empate, doble oportunidad,
 * empate no acción y ambos anotan. Todo lo demás se rechaza con la razón; nada se sustituye por algo parecido.
 *
 *   "Rapid–Hartberg   Total goles +1.5   1.11   84%   🟢 Dejar (G seguro)"   → goles del partido, más de 1.5
 *   "Kiel–Hertha      Goles Hertha +0.5 1.17"                                → goles del Hertha, más de 0.5
 *   "Rudeš–Rijeka     Córners −6.5"                                          → córners del partido, menos de 6.5
 *   "Rapid vs Hartberg más de 1.5 goles"                                     → también texto libre
 *   "Birmingham vs QPR - Birmingham más de 0.5 goles"                        → partido y, tras el guion, el equipo del total
 *   "PSV Eindhoven gana" / "PSV vs Willem II gana PSV" / "PSV–Willem II empate" → 1X2 (90 min)
 *   "PSV o empate" / "PSV no pierde" / "PSV–Willem II 1X"                    → doble oportunidad
 *   "PSV sin empate" / "PSV–Willem II ambos anotan no"                       → empate no acción / ambos anotan
 *   "Asvel Lyon-Villeurbanne gana" / "Lakers vs Celtics más de 220.5 puntos" → básquetbol: ganador (incl. prórroga), puntos
 *   "Lyon Villeurbanne hándicap -4.5"                                        → hándicap de básquetbol
 *
 * `+N` = más de N · `−N` = menos de N (el signo unicode − y el guion largo también valen). Las filas marcadas 🔴/«Quitar»
 * se omiten. Las columnas que sobran (número, probabilidad, veredicto) se ignoran; la cuota de la tabla se conserva solo
 * para avisar si se movió.
 */
import { matchUrl } from './engine.js';
import { eventMarkets, listLiveMatches, listMatches, type FeedSession, type MarketFilterAlias, type NovibetFeedSport, type NovibetMarket, type NovibetMatch, type NovibetSelection } from './feed.js';
import { baseSysname, handicapOf, lineOf } from './markets.js';
import type { NovibetPick, NovibetSlipView } from './slip.js';

export type TotalKind = 'goals' | 'corners' | 'points';
/** Se elige un lado, no un más/menos: 1X2, empate no acción, doble oportunidad, ambos anotan y hándicap (con `line`). */
export type OutcomeKind = 'result' | 'dnb' | 'double_chance' | 'btts' | 'handicap';
export type PickKind = TotalKind | OutcomeKind;
/** El `code` de la selección en el feed de Novibet. */
export type OutcomeCode = '1' | 'X' | '2' | '1X' | 'X2' | '12' | 'Y' | 'N';
/** Tiempo de juego del mercado: todo el partido, 1.er tiempo o 2.º tiempo. */
export type Period = 'full' | '1H' | '2H';

interface PickBase {
  /** La fila tal como se escribió (para mostrarla en errores). */
  row: string;
  /** Los equipos tal como se escribieron: "Rapid–Hartberg", "Everton" o "Man City Ipswich" (sin separador). */
  teams: string;
  /** Local y visita, solo cuando venían separados ("Rapid–Hartberg", "Rapid vs Hartberg"). */
  home?: string;
  away?: string;
  period?: Period;
  /** Equipo dueño del total, como se escribió ("Hertha"); sin valor = total del partido (o, con un solo equipo, de ese equipo). */
  team?: string;
  /** Se escribió «partido»: con un solo equipo nombrado, el total es el del partido y no el del equipo. */
  wholeMatch?: boolean;
  /** Cuota que traía la tabla; solo sirve para avisar si cambió. */
  odds?: number;
  /** Cómo se interpretó algo que no estaba escrito literal (p. ej. «gol primer tiempo» = más de 0.5). */
  note?: string;
  /** Se escribió el deporte («NBA», «básquetbol», «fútbol»); sin valor, sale del mercado o se buscan los dos. */
  sport?: NovibetFeedSport;
}

export interface TotalRequest extends PickBase {
  kind: TotalKind;
  side: 'O' | 'U';
  line: number;
}

export interface OutcomeRequest extends PickBase {
  kind: OutcomeKind;
  /** La selección, si el texto ya la fija («empate», «1X», «ambos anotan»); si no, sale del lado del equipo en el partido. */
  code?: OutcomeCode;
  /** Hándicap: la línea con su signo, del equipo elegido («-4.5»). */
  line?: number;
}

export type PickRequest = TotalRequest | OutcomeRequest;

export const isTotal = (r: PickRequest): r is TotalRequest => r.kind === 'goals' || r.kind === 'corners' || r.kind === 'points';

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
const KEYWORD = /\b(?:total(?:es)?|gol(?:es)?|c[oó]rners?|esquinas?|puntos?|pts|points)\b/i;
const NOISE_WORDS = /\b(?:total(?:es)?|gol(?:es)?|c[oó]rners?|esquinas?|puntos?|pts|points|de|del|equipo|partido|en|el|la|los|las|durante|tiempo|mitad)\b/gi;
const P1 = /\b(?:primer[oa]?\s+(?:tiempo|mitad|parte)|1\s*(?:er|ro|[ªº°o])?\s*(?:tiempo|mitad|t)\b|1h\b|1st\s+half|first\s+half)/i;
const P2 = /\b(?:segund[oa]\s+(?:tiempo|mitad|parte)|2\s*(?:do|da|[ªº°o])?\s*(?:tiempo|mitad|t)\b|2h\b|2nd\s+half|second\s+half)/i;
/** Una línea así de alta solo puede ser de puntos: «Lakers vs Celtics over 220.5». */
const POINTS_LINE = 50;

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

/**
 * «Birmingham vs QPR - Birmingham» / «Birmingham–QPR: Birmingham»: el partido y, tras el último separador, el equipo del que
 * habla la jugada (los dos puntos siempre lo marcan; el guion, solo si sobra un tercer nombre).
 */
function splitTail(text: string): { matchText: string; sp?: [string, string]; tailTeam?: string } {
  const matchText = text.replace(/[\s:–—-]+$/, '').trim();
  const colon = /^(.+?)\s*:\s*(.+)$/.exec(matchText);
  let sp = colon ? undefined : splitMatch(matchText);
  const tail = sp ? undefined : colon ?? /^(.+)(?:\s[-–—]\s|\s*[–—]\s*)(.+)$/.exec(matchText);
  const tailSplit = tail ? splitMatch(tail[1]!.trim()) : undefined;
  if (!tailSplit && colon) sp = splitMatch(matchText);
  if (tail && tailSplit) return { matchText: tail[1]!.trim(), sp: tailSplit, tailTeam: tail[2]!.trim() };
  return { matchText, ...(sp ? { sp } : {}) };
}

// \b no sirve con acentos («ganará»): los límites de palabra se miran con \p{L}
const wordRe = (src: string) => new RegExp(`(?<![\\p{L}\\d])(?:${src})(?![\\p{L}\\d])`, 'iu');
const BTTS = wordRe('ambos(?:\\s+equipos)?(?:\\s+no)?\\s+(?:anotan|anotar[aá]n|marcan|marcar[aá]n)|btts');
const DNB = wordRe('empate\\s+no\\s+acci[oó]n|empate\\s+devuelve|sin\\s+empate|dnb|draw\\s+no\\s+bet');
const DC_NAME = wordRe('doble\\s+(?:oportunidad|chance)|double\\s+chance');
const DC_CODE = wordRe('1x|x2');
const DC_TEAM = wordRe('gana\\s+o\\s+empata|empata\\s+o\\s+gana|no\\s+pierde|empate\\s+o|o\\s+(?:el\\s+)?empate');
const DRAW = wordRe('empate|empata|empatan|empatar[aá]n?');
const WIN = wordRe('gana(?:r[aá]?|dor)?|gane|1x2|moneyline');
/** Lo que parece un mercado pero no lo es de los que se leen aquí: mejor decirlo que confundirlo con «gana» a secas. */
const NOT_READ = wordRe('a\\s+cero|por\\s+\\d+|ambas|h[aá]ndicap|hcp|spread|marcador|margen|tarjetas?|goleador|anota|anotar[aá]');
const NO_MARKET = 'no entendí el mercado: escribe la línea (+1.5 / −2.5, «más de 1.5»), «<equipo> gana», «empate», «<equipo> o empate», «<equipo> sin empate», «ambos anotan» o «<equipo> hándicap -4.5»';
const HANDICAP = wordRe('h[aá]ndicap|hcp|spread');
const BASKET_WORD = wordRe('b[aá]squet(?:bol)?|basket(?:ball)?|nba');
const SOCCER_WORD = wordRe('f[uú]tbol|soccer');
const trimNoise = (s: string) => s.replace(/^(?:[\s:–—-]|(?:el|la|los|las|de|del|en|al)\s)+/i, '').replace(/(?:[\s:–—-]|\s(?:el|la|los|las|de|del|en|al))+$/i, '').trim();

/** Una fila sin línea («PSV gana», «PSV–Willem II empate», «ambos anotan»…) → el pick, o la razón de omitirla. */
function parseOutcome(row: string, text: string, period: Period): OutcomeRequest | RowSkip {
  const oddsMatch = /(?:^|\s)@?\s*(\d+[.,]\d+)\s*$/.exec(text);
  const odds = oddsMatch && num(oddsMatch[1]!) > 1 && num(oddsMatch[1]!) < 200 ? num(oddsMatch[1]!) : undefined;
  let t = oddsMatch ? text.slice(0, oddsMatch.index).trim() : text;
  if (NOT_READ.test(t)) return { row, reason: `todavía no leo ese mercado aquí; ${NO_MARKET.replace(/^no entendí el mercado: /, '')}` };

  let kind: OutcomeKind;
  let code: OutcomeCode | undefined;
  let market: RegExp;
  if (BTTS.test(t)) {
    kind = 'btts';
    market = BTTS;
    code = /\bno\b/i.test(BTTS.exec(t)![0]) ? 'N' : 'Y';
  } else if (DNB.test(t)) {
    kind = 'dnb';
    market = DNB;
  } else if (DC_CODE.test(t)) {
    kind = 'double_chance';
    market = DC_CODE;
    code = DC_CODE.exec(t)![0].toUpperCase() as OutcomeCode;
    t = t.replace(DC_NAME, ' ');
  } else if (DC_NAME.test(t)) {
    kind = 'double_chance';
    market = DC_NAME;
    if (wordRe('12').test(t)) { code = '12'; t = t.replace(wordRe('12'), ' '); }
  } else if (DC_TEAM.test(t)) {
    kind = 'double_chance';
    market = DC_TEAM;
  } else if (DRAW.test(t)) {
    kind = 'result';
    market = DRAW;
    code = 'X';
  } else if (WIN.test(t)) {
    kind = 'result';
    market = WIN;
  } else return { row, reason: NO_MARKET };

  const m = market.exec(t)!;
  let before = trimNoise(t.slice(0, m.index));
  let after = trimNoise(t.slice(m.index + m[0].length));
  if (kind === 'btts' && /^(?:s[ií]|yes|no)$/i.test(after)) {
    if (/^no$/i.test(after)) code = 'N';
    after = '';
  }
  if (market === DC_TEAM) { // «Gana PSV o empate»
    before = trimNoise(before.replace(WIN, ' '));
    after = trimNoise(after.replace(WIN, ' '));
  }
  if ([BTTS, DNB, DC_NAME, DC_CODE, DC_TEAM, DRAW, WIN].some((re) => re.test(`${before} ${after}`))) return { row, reason: 'combinadas de varios mercados en una fila no: pon una jugada por línea' };
  if (!before && !after) return { row, reason: 'falta el equipo o el partido' };

  // con la selección ya fijada no hace falta equipo: lo que haya a los dos lados es solo el partido
  const named = code ? undefined : before && after ? after : undefined;
  const { matchText, sp, tailTeam } = splitTail(code && before && after ? `${before} ${after}` : before || after);
  const team = named ?? (code ? undefined : tailTeam);
  // «Saint-Étienne gana»: un guion sin espacios puede ser parte del nombre; el feed dirá si es un equipo o un partido
  const bareHyphen = !!sp && !/\s(?:vs\.?|v\.?|contra)\s|[–—]|\s-\s/i.test(matchText);
  if (sp && !bareHyphen && !team && !code) return { row, reason: `falta qué equipo: escribe «${sp[0]} gana» o «${sp[0]} vs ${sp[1]} gana ${sp[0]}»` };
  return {
    row,
    teams: matchText,
    ...(sp && !bareHyphen ? { home: sp[0], away: sp[1] } : {}),
    kind,
    period,
    ...(code ? { code } : {}),
    ...(team ? { team } : {}),
    ...(odds ? { odds } : {}),
  };
}

/** «Lyon hándicap -4.5» / «Lyon vs Baskonia hándicap Lyon -4.5» → el pick; el signo es de la línea, no «más/menos de». */
function parseHandicap(row: string, text: string, period: Period): OutcomeRequest | RowSkip {
  const signed = /(?<![\w.])([+-])\s*(\d+(?:[.,]\d+)?)\s*(?:@?\s*(\d+[.,]\d+))?/.exec(text);
  if (!signed) return { row, reason: 'al hándicap le falta la línea con signo: «<equipo> hándicap -4.5»' };
  const odds = signed[3] && num(signed[3]) > 1 && num(signed[3]) < 200 ? num(signed[3]) : undefined;
  const m = HANDICAP.exec(text)!;
  const pieces = `${text.slice(0, signed.index)} ${text.slice(signed.index + signed[0].length)}`.trim();
  const at = pieces.search(HANDICAP);
  const left = trimNoise(pieces.slice(0, at));
  const right = trimNoise(pieces.slice(at + m[0].length));
  const { matchText, sp, tailTeam } = splitTail(left || right);
  const team = left && right ? right : tailTeam;
  if (!matchText) return { row, reason: 'falta el equipo o el partido' };
  if (sp && !team && /\s(?:vs\.?|v\.?|contra)\s|[–—]|\s-\s/i.test(matchText)) return { row, reason: `falta qué equipo: escribe «${sp[0]} vs ${sp[1]} hándicap ${sp[0]} ${signed[1]}${signed[2]}»` };
  const paired = sp && (team || /\s(?:vs\.?|v\.?|contra)\s|[–—]|\s-\s/i.test(matchText));
  return {
    row,
    teams: matchText,
    ...(paired ? { home: sp[0], away: sp[1] } : {}),
    kind: 'handicap',
    period,
    line: num(`${signed[1]}${signed[2]}`),
    ...(team ? { team } : {}),
    ...(odds ? { odds } : {}),
  };
}

/** Lo que se entendió de una jugada sin línea, para mostrarlo («PSV Eindhoven gana», «ambos anotan: no»…). */
export function outcomeLabel(r: OutcomeRequest): string {
  const who = r.team ?? r.teams;
  const what =
    r.kind === 'handicap' ? `${who} hándicap ${r.line! > 0 ? '+' : ''}${r.line}`
    : r.kind === 'btts' ? `ambos anotan: ${r.code === 'N' ? 'no' : 'sí'}`
    : r.kind === 'dnb' ? `${who} sin empate (si empatan, se devuelve)`
    : r.kind === 'result' ? (r.code === 'X' ? 'empate' : `${who} gana`)
    : r.code === '12' ? 'gana cualquiera de los dos (doble oportunidad 12)'
    : r.code ? `doble oportunidad ${r.code}`
    : `${who} o empate (doble oportunidad)`;
  return `${what}${PERIOD_ES[r.period ?? 'full']}`;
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

  const sport: NovibetFeedSport | undefined = BASKET_WORD.test(t) ? 'basketball' : SOCCER_WORD.test(t) ? 'soccer' : undefined;
  if (sport) t = t.replace(sport === 'basketball' ? BASKET_WORD : SOCCER_WORD, ' ').replace(/^[\s:–—-]+/, '').replace(/\s+/g, ' ').trim();
  const withSport = <T extends PickRequest | RowSkip>(r: T): T => (sport && !('reason' in r) ? { ...r, sport } : r);

  let note: string | undefined;
  let ln = findLine(t);
  if (ln && HANDICAP.test(t)) return withSport(parseHandicap(row, t, period));
  if (!ln) {
    // «Man City Ipswich gol primer tiempo»: un «gol» en un tiempo, sin número, es más de 0.5 goles de ese tiempo
    if (period !== 'full' && /\bgol(?:es)?\b/i.test(t) && !/c[oó]rners?|esquinas?/i.test(t)) {
      ln = { index: t.length, length: 0, side: 'O', line: 0.5 };
      note = `«gol ${period === '1H' ? 'en el primer tiempo' : 'en el segundo tiempo'}» lo leí como más de 0.5 goles en ese tiempo`;
    } else return withSport(parseOutcome(row, t, period));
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
    if (ka < 0 && ln.line < POINTS_LINE) return { row, reason: 'no encontré el mercado: escribe «Total goles», «Goles <equipo>», «Córners», «Puntos»…' };
    matchText = before;
    marketText = ka < 0 ? '' : after.slice(ka).replace(/[\d.,]+/g, ' '); // sin la cuota que pueda venir detrás
  }
  const kind: TotalKind | undefined = /c[oó]rners?|esquinas?/i.test(marketText) ? 'corners' : /gol(?:es)?/i.test(marketText) ? 'goals' : /puntos?|pts|points/i.test(marketText) || ln.line >= POINTS_LINE ? 'points' : undefined;
  if (!kind) return { row, reason: 'falta «goles», «córners» o «puntos» en el mercado' };
  const wholeMatch = /\bpartido\b/i.test(matchText) || undefined;
  matchText = matchText.replace(/\bpartido\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!matchText) return { row, reason: 'falta el equipo o el partido' };
  let team = marketText.replace(NOISE_WORDS, ' ').replace(/\s+/g, ' ').trim() || undefined;
  const parts = splitTail(matchText);
  const sp = parts.sp;
  team ??= parts.tailTeam;
  return withSport({
    row,
    teams: parts.matchText,
    ...(sp ? { home: sp[0], away: sp[1] } : {}),
    kind,
    period,
    ...(team ? { team } : {}),
    ...(wholeMatch ? { wholeMatch } : {}),
    side: ln.side,
    line: ln.line,
    ...(odds ? { odds } : {}),
    ...(note ? { note } : {}),
  });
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
    const key = [r.home && r.away ? `${r.home}|${r.away}` : r.teams, r.kind, r.period, r.team ?? '', r.sport ?? '', ...(isTotal(r) ? [r.side, r.line] : [r.code ?? '', r.line ?? ''])].map((x) => fold(String(x))).join('|');
    if (seen.has(key)) { skipped.push({ row: r.row, reason: 'repetida' }); continue; }
    seen.add(key);
    picks.push(r);
  }
  return { picks, skipped };
}

// ── partido: nombres escritos → evento del feed ─────────────────────────────────────────────────────────────

const STOP = new Set(['fc', 'sk', 'nk', 'ask', 'tsv', 'sv', 'fk', 'ac', 'as', 'cd', 'ud', 'ca', 'sc', 'cf', 'afc', 'hnk', 'de', 'da', 'do', 'del', 'club']);
/** Abreviaturas que un tipster escribe y el feed no usa. */
const ABBR: Record<string, string> = { utd: 'united', spurs: 'tottenham', wolves: 'wolverhampton', nottm: 'nottingham', gladbach: 'monchengladbach', boro: 'middlesbrough', barca: 'barcelona', atleti: 'atletico', asvel: 'lyon villeurbanne' };
const tokens = (s: string): string[] => {
  const all = [...new Set(fold(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean).flatMap((x) => (ABBR[x] ?? x).split(' ')))];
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

/** La NBA llega como «CLE Cavaliers» o «LA Lakers»: la ciudad escrita completa también vale. */
const NBA_CITY: Record<string, string> = {
  ATL: 'atlanta', BKN: 'brooklyn', BOS: 'boston', CHA: 'charlotte', CHI: 'chicago', CLE: 'cleveland', DAL: 'dallas', DEN: 'denver', DET: 'detroit', GS: 'golden state', HOU: 'houston', IND: 'indiana', LA: 'los angeles', MEM: 'memphis', MIA: 'miami',
  MIL: 'milwaukee', MIN: 'minnesota', NO: 'new orleans', NY: 'new york', OKC: 'oklahoma city', ORL: 'orlando', PHI: 'philadelphia', PHX: 'phoenix', POR: 'portland', SA: 'san antonio', SAC: 'sacramento', TOR: 'toronto', UTA: 'utah', WAS: 'washington',
};
const feedTokens = (name: string): string[] => {
  const city = NBA_CITY[/^([A-Z]{2,3}) /.exec(name)?.[1] ?? ''];
  return city ? [...tokens(name), ...city.split(' ')] : tokens(name);
};

/** 0 = no es ese equipo; hasta 1 = coincide exacto (menos si el feed trae palabras de más: "Rapid" ≈ "SK Rapid Viena"). */
export function teamScore(written: string, feedName: string): number {
  const w = tokens(written);
  const f = feedTokens(feedName);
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
  sport?: NovibetFeedSport;
  /** Se está jugando: la cuota y las líneas son las de en vivo. */
  live?: boolean;
}

/** Femenil, juveniles y filiales: «Everton (F)», «Hertha BSC Sub 19», «Rapid Vienna II». */
const VARIANT = /\((?:f|w|fem)\)|\b(?:femenil|women|reservas?)\b|\b(?:sub|u)[\s-]?\d{2}\b|\s(?:ii|iii|b|w)$/;
const isVariant = (name: string) => VARIANT.test(fold(name).trim());
/** ¿`other` es otro equipo (no una filial/femenil de lo mismo que no se escribió) con el que se puede confundir lo escrito? */
const confusable = (written: string, top: string, other: string, otherSport = false) =>
  (otherSport || fold(other) !== fold(top)) && !(isVariant(other) && !isVariant(top) && !isVariant(written));

const startOf = (m: NovibetMatch) => Date.parse(m.startDateTimeUtc);
/** Se puede apostar: todavía no empieza, o está en el listado en vivo. */
const isOpen = (m: NovibetMatch, now: number) => !!m.live || startOf(m) >= now;
/** Primero lo que se juega ahora, luego lo próximo; al final lo ya empezado que Novibet ya no ofrece. */
const rank = (m: NovibetMatch, now: number) => (m.live ? 0 : startOf(m) >= now ? 1 : 2);
const byStart = (now: number) => (x: NovibetMatch, y: NovibetMatch) => rank(x, now) - rank(y, now) || startOf(x) - startOf(y);

/** Partidos simulados / virtuales / eSports: «Alemania (SRL) vs. Países Bajos (SRL)», «Simulated Reality League», «Italy (Esports)». */
const VIRTUAL = /\((?:srl|esports?|e-sports?|virtual|v|cyber)\)|\bsrl\b|\bsimulated\b|\bsimulad[oa]s?\b|\bsimulation\b|\be-?sports?\b|\bvirtual(?:es)?\b|\bcyber\b|\bebasketball\b|\befootball\b|\b2k\d{2}\b/;
const isVirtual = (s: string) => VIRTUAL.test(fold(s));
/**
 * Lo escrito y el equipo del feed son el mismo club en la misma categoría: «Italia» no es «Italia Sub 21», ni «Everton» es
 * «Everton (F)», salvo que lo escrito también diga Sub-21/femenil/II (Bélgica–Italia emparejaba «Italia Sub 21 vs. Bélgica Sub 21»).
 */
const sameCategory = (written: string, feedTeam: string) => isVariant(written) === isVariant(feedTeam);

/** El partido de Novibet que corresponde a "Local–Visita": ambos equipos deben coincidir (así "Hertha" no es "Hertha Wels"). */
export function findEvent(req: { home?: string; away?: string }, matches: NovibetMatch[], now = Date.now()): { match: NovibetMatch; alternatives: NovibetMatch[]; /** partidos de OTROS equipos que coinciden igual de bien: se pregunta cuál */ ambiguous: NovibetMatch[]; swapped: boolean } | undefined {
  if (!req.home || !req.away) return undefined;
  const { home, away } = req;
  const wantVirtual = isVirtual(`${home} ${away}`);
  const score = (w: string, f: string) => (sameCategory(w, f) ? teamScore(w, f) : 0);
  const cands = matches
    // un simulado/eSports nunca es el partido real que se escribió (Alemania–Países Bajos ≠ «Alemania (SRL) vs. Países Bajos (SRL)»)
    .filter((m) => wantVirtual || !isVirtual(`${m.home} ${m.away} ${m.competition} ${m.path}`))
    .map((m) => {
      const a = score(home, m.home) * score(away, m.away);
      const b = score(home, m.away) * score(away, m.home);
      return { m, s: Math.max(a, b), swapped: b > a };
    })
    .filter((c) => c.s > 0)
    .sort((x, y) => rank(x.m, now) - rank(y.m, now) || y.s - x.s || startOf(x.m) - startOf(y.m));
  const best = cands[0];
  if (!best) return undefined;
  const alternatives = cands.slice(1).filter((c) => c.s >= best.s - 0.15).map((c) => c.m);
  const name = (m: NovibetMatch) => `${m.home} vs ${m.away}`;
  const ambiguous = alternatives.filter((m) => isOpen(m, now) && confusable(`${home} ${away}`, name(best.m), name(m), m.sport !== best.m.sport));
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
  const words = teams.replace(/(\S)-(\S)/g, '$1 $2').split(/\s+/).filter(Boolean); // «Kiel-Hertha» también se prueba como dos equipos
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
  const cands = [...best.values()].sort((x, y) => rank(x.m, now) - rank(y.m, now) || Number(y.mode === 'pair') - Number(x.mode === 'pair') || y.s - x.s || startOf(x.m) - startOf(y.m));
  const top = cands[0];
  if (!top) return undefined;
  const rest = cands.slice(1).filter((c) => c.mode === top.mode && (top.mode === 'team' || c.s >= top.s - 0.15)).sort((x, y) => byStart(now)(x.m, y.m));
  const label = (c: (typeof cands)[number]) => (c.mode === 'team' ? (c.side === 'home' ? c.m.home : c.m.away) : `${c.m.home} vs ${c.m.away}`);
  const who = (c: (typeof cands)[number]) => `${c.m.sport ?? ''}|${fold(label(c))}`;
  const seen = new Set<string>([who(top)]);
  const ambiguous = rest
    .filter((c) => isOpen(c.m, now) && (top.mode === 'pair' || c.s >= top.s * 0.5) && confusable(teams, label(top), label(c), c.m.sport !== top.m.sport))
    .filter((c) => !seen.has(who(c)) && !!seen.add(who(c))) // de cada equipo, solo su próximo partido
    .map((c) => c.m);
  return { match: top.m, alternatives: rest.slice(0, 3).map((c) => c.m), mode: top.mode, ...(top.side ? { side: top.side } : {}), ambiguous: ambiguous.slice(0, 5) };
}

// ── mercado: línea pedida → selección real ──────────────────────────────────────────────────────────────────

type SysSet = { total: string; home: string; away: string };
const SYS: Record<TotalKind, Partial<Record<Period, SysSet>>> = {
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
  points: {
    full: { total: 'BASKETBALL_UNDER_OVER', home: 'BASKETBALL_HOME_UNDER_OVER', away: 'BASKETBALL_AWAY_UNDER_OVER' },
    '1H': { total: 'BASKETBALL_FIRST_HALF_UNDER_OVER', home: 'BASKETBALL_FIRST_HALF_HOME_UNDER_OVER', away: 'BASKETBALL_FIRST_HALF_AWAY_UNDER_OVER' },
  },
};

/**
 * Mercados de elegir un lado, con los sysnames vistos en el feed real (PSV Eindhoven vs Willem II y Lyon Villeurbanne vs Baskonia,
 * 2026-10-30). Sin entrada = Novibet no lo trae. En básquetbol «gana» es el Ganador con prórroga incluida, no el de 3 opciones.
 */
const OUTCOME_SYS: Record<NovibetFeedSport, Partial<Record<OutcomeKind, Partial<Record<Period, string>>>>> = {
  soccer: {
    result: { full: 'SOCCER_MATCH_RESULT', '1H': 'SOCCER_FIRST_HALF_RESULT', '2H': 'SOCCER_SECOND_HALF_RESULT' },
    dnb: { full: 'SOCCER_MATCH_RESULT_NODRAW', '1H': 'SOCCER_FIRST_HALF_RESULT_NODRAW' },
    double_chance: { full: 'SOCCER_DOUBLE_CHANCE', '1H': 'SOCCER_FIRST_HALF_DOUBLE_CHANCE', '2H': 'SOCCER_SECOND_HALF_DOUBLE_CHANCE' },
    btts: { full: 'SOCCER_BOTH_TEAMS_TO_SCORE', '1H': 'SOCCER_FIRST_HALF_BOTH_TEAMS_TO_SCORE', '2H': 'SOCCER_SECOND_HALF_BOTH_TEAMS_TO_SCORE' },
  },
  basketball: {
    result: { full: 'BASKETBALL_MATCH_RESULT_NODRAW', '1H': 'BASKETBALL_FIRST_HALF_RESULT_NODRAW', '2H': 'BASKETBALL_SECOND_HALF_RESULT_NODRAW' },
    handicap: { full: 'BASKETBALL_MATCH_RESULT_HANDICAP', '1H': 'BASKETBALL_FIRST_HALF_RESULT_HANDICAP' },
  },
};
/** En básquetbol las otras líneas viven en «(adicional)», con un marketId propio: son el mismo mercado. */
const sysOf = (mk: NovibetMarket) => baseSysname(mk.sysname).replace(/_ADDITIONAL$/, '');
/** En qué deportes puede estar el partido de una jugada: lo escrito manda; si no, el mercado, y «gana» existe en los dos. */
const sportsOf = (r: PickRequest): NovibetFeedSport[] => (r.sport ? [r.sport] : r.kind === 'points' || r.kind === 'handicap' ? ['basketball'] : r.kind === 'result' && r.code !== 'X' ? ['soccer', 'basketball'] : ['soccer']);

/** Categorías del feed donde vive cada pick (la línea principal sale en MAIN; las demás en GOALS/CORNERS; los tiempos en HALVES). */
export const aliasesFor = (req: Pick<PickRequest, 'kind' | 'period'>, sport: NovibetFeedSport = 'soccer'): MarketFilterAlias[] => {
  const half = (req.period ?? 'full') !== 'full';
  if (req.kind === 'points') return half ? ['MAIN', 'HALVES'] : ['MAIN', 'TEAMS'];
  if (req.kind !== 'goals' && req.kind !== 'corners') return !half ? ['MAIN'] : sport === 'basketball' ? ['MAIN', 'HALVES'] : ['MAIN', 'GOALS', 'HALVES'];
  return req.kind === 'goals' ? (half ? ['MAIN', 'GOALS', 'HALVES'] : ['MAIN', 'GOALS']) : half ? ['CORNERS', 'HALVES'] : ['MAIN', 'CORNERS'];
};

const PERIOD_ES: Record<Period, string> = { full: '', '1H': ' en el 1.er tiempo', '2H': ' en el 2.º tiempo' };
const KIND_ES: Record<TotalKind, string> = { goals: 'goles', corners: 'córners', points: 'puntos' };
const describe = (r: TotalRequest, scopeLabel?: string) =>
  `${KIND_ES[r.kind]}${scopeLabel ? ` de ${scopeLabel}` : r.team ? ` de ${r.team}` : ' del partido'}${PERIOD_ES[r.period ?? 'full']} ${r.side === 'O' ? 'más' : 'menos'} de ${r.line}`;

export type ResolvedPick =
  | { ok: true; req: PickRequest; event: EventInfo; pick: NovibetPick; marketCaption: string; price: number; available: boolean; warnings: string[]; /** cómo se interpretó algo no literal */ notes: string[]; /** de quién es el total: el partido o uno de los dos equipos */ scope: 'match' | 'home' | 'away'; /** la selección, en los mercados sin línea */ outcome?: OutcomeCode }
  | { ok: false; req: PickRequest; error: string; /** lo escrito coincide con varios partidos: la persona elige uno */ options?: MatchOption[] };

/** Un partido posible para una jugada ambigua, con la cuota que tendría ahí (si Novibet ofrece esa línea). */
export interface MatchOption {
  eventId: number;
  name: string;
  competition: string;
  startMs: number;
  price?: number;
  /** Se está jugando: `startMs` no es el saque real. */
  live?: boolean;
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
  const sport = m.sport ?? 'soccer';
  const event: EventInfo = { eventId: m.eventId, name: `${m.home} vs ${m.away}`, competition: competitionOf(m), startMs, minutes: m.live ? 0 : Math.round((startMs - now) / 60000), ...(m.sport ? { sport: m.sport } : {}), ...(m.live ? { live: true } : {}) };
  const fail = (error: string): ResolvedPick => ({ ok: false, req, error });
  if (!m.live && event.minutes < 0) return fail(`${event.name} ya empezó (Novibet lo muestra en vivo; los mercados pre-partido ya no están)`);
  const found = (mk: NovibetMarket, sel: NovibetSelection, scope: 'match' | 'home' | 'away', notes: string[], outcome?: OutcomeCode): ResolvedPick => {
    const warnings: string[] = [];
    if (m.live) warnings.push('está EN VIVO: la cuota se mueve y Novibet puede suspender el mercado en cualquier momento');
    else if (event.minutes < 12) warnings.push(`empieza en ${event.minutes} min: Novibet cierra el pre-partido unos 10 min antes, puede fallar`);
    if (!sel.isAvailable) warnings.push('Novibet la marca como no disponible ahora');
    const price = Number(sel.price.toFixed(2));
    if (req.odds && Math.abs(price - req.odds) > 0.03) warnings.push(`la cuota hoy es ${price.toFixed(2)} (tu tabla decía ${req.odds.toFixed(2)})`);
    return { ok: true, req, event, pick: { eventId: m.eventId, url: matchUrl(m), marketId: mk.marketId, caption: sel.caption, alias: mk.filterAlias, ...(m.live ? { market: mk.groupCaption || mk.caption } : {}) }, marketCaption: mk.caption, price, available: sel.isAvailable, warnings, notes, scope, ...(outcome ? { outcome } : {}) };
  };

  if (!isTotal(req)) {
    let code = req.code;
    if (!code) {
      const side = forcedSide ?? (req.team ? teamSide(req.team, m) : undefined);
      if (!side) return fail(req.kind === 'handicap' ? `falta qué equipo: escribe «${m.home} hándicap ${req.line}»` : `falta qué equipo: escribe «${m.home} gana» o «${m.away} gana»`);
      if (side !== 'home' && side !== 'away') return fail(side);
      code = req.kind === 'double_chance' ? (side === 'home' ? '1X' : 'X2') : side === 'home' ? '1' : '2';
    }
    const target = OUTCOME_SYS[sport][req.kind]?.[req.period ?? 'full'];
    const same = markets.filter((x) => sysOf(x) === target);
    for (const mk of same) {
      const sel = mk.selections.find((s) => s.code === code && (req.line === undefined || handicapOf(s) === req.line));
      if (sel) return found(mk, sel, 'match', req.note ? [req.note] : [], code);
    }
    const offered = req.kind === 'handicap' ? [...new Set(same.flatMap((x) => x.selections.filter((s) => s.code === code).map((s) => handicapOf(s))).filter((x): x is number => x !== undefined))].sort((p, q) => p - q) : [];
    return fail(offered.length ? `Novibet no tiene ${outcomeLabel(req)} en ${event.name}; líneas que sí ofrece: ${offered.map((x) => `${x > 0 ? '+' : ''}${x}`).join(', ')}` : `Novibet no ofrece ese mercado (${outcomeLabel(req)}) en ${event.name}`);
  }

  const set = SYS[req.kind][req.period ?? 'full'];
  if (!set) return fail(`Novibet no ofrece ese mercado (${describe(req)}) en ${event.name}`);
  let target = set.total;
  let scope: 'match' | 'home' | 'away' = 'match';
  const notes: string[] = req.note ? [req.note] : [];
  let scopeLabel: string | undefined;
  if (forcedSide) {
    scope = forcedSide;
    target = set[forcedSide];
    scopeLabel = forcedSide === 'home' ? m.home : m.away;
    notes.push(`«${req.teams}» es un solo equipo: tomé los ${KIND_ES[req.kind]} de ${scopeLabel} (si querías el total del partido, escribe Local–Visita o añade «partido»)`);
  } else if (req.team) {
    const side = teamSide(req.team, m);
    if (side !== 'home' && side !== 'away') return fail(side);
    target = set[side];
    scope = side;
  }
  const same = markets.filter((x) => sysOf(x) === target);
  for (const mk of same) {
    const sel = mk.selections.find((s) => s.code === req.side && Number(lineOf(s)) === req.line);
    if (sel) return found(mk, sel, scope, notes);
  }
  const lines = [...new Set(same.flatMap((x) => x.selections.filter((s) => s.code === req.side).map((s) => lineOf(s))).filter((x): x is string => !!x))].sort((p, q) => Number(p) - Number(q));
  return fail(lines.length ? `Novibet no tiene ${describe(req, scopeLabel)} en ${event.name}; líneas ${req.side === 'O' ? 'más' : 'menos'} que sí ofrece: ${lines.join(', ')}` : `Novibet no ofrece ese mercado (${describe(req, scopeLabel)}) en ${event.name}`);
}

/**
 * El par escrito no existe, pero sus equipos quizá sí juegan, contra otros («Waalwijk vs Volendam»: RKC Waalwijk–Almere City y
 * Volendam–De Graafschap). Da el próximo partido de cada uno, para que la persona confirme por la hora; nunca se elige solo.
 */
function pairMiss(home: string, away: string, matches: NovibetMatch[], now: number, when: (m: NovibetMatch) => string): { hint: string; options: NovibetMatch[] } {
  const look = (name: string) => {
    const f = findEventByText(name, matches, now);
    return f?.mode === 'team' ? f : undefined;
  };
  const h = look(home);
  const a = look(away);
  if (!h && !a) return { hint: '', options: [] };
  const says = (name: string, f: ReturnType<typeof look>) => (f ? `${f.side === 'home' ? f.match.home : f.match.away} juega contra ${f.side === 'home' ? f.match.away : f.match.home} (${when(f.match)})` : `«${name}» no aparece`);
  const byId = new Map<number, NovibetMatch>();
  for (const f of [h, a]) if (f) for (const m of [f.match, ...f.ambiguous]) if (isOpen(m, now)) byId.set(m.eventId, m);
  const options = [...byId.values()].sort(byStart(now));
  return { hint: `: ese partido no está en el listado. ${says(home, h)}; ${says(away, a)}.${options.length ? ' Si es uno de esos, confírmalo por la hora en la lista' : ''}`, options };
}

/** Palabras que se repiten entre equipos sin relación: no bastan para decir que dos nombres se parecen. */
const COMMON_WORD = new Set(['real', 'city', 'united', 'sporting', 'athletic', 'atletico', 'deportivo', 'basket', 'baskets', 'basketball', 'saint', 'santa', 'town', 'rovers', 'union']);
const sharedWords = (written: string, feedName: string) => {
  const f = feedTokens(feedName);
  return tokens(written).filter((w) => w.length >= 4 && !COMMON_WORD.has(w) && f.some((x) => near(w, x))).length;
};

/**
 * Un nombre que no coincide completo, pero comparte palabras con equipos reales («Asvel Lyon» si «Asvel» no se conociera): los
 * partidos más parecidos, para que la persona confirme por la hora. Nunca se elige solo.
 */
function lookalikes(written: string, matches: NovibetMatch[], now: number): NovibetMatch[] {
  const scored = matches.filter((m) => isOpen(m, now)).map((m) => ({ m, s: Math.max(sharedWords(written, m.home), sharedWords(written, m.away)) })).filter((c) => c.s > 0);
  const top = Math.max(0, ...scored.map((c) => c.s));
  return scored.filter((c) => c.s === top).map((c) => c.m).sort(byStart(now)).slice(0, 5);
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
const competitionOf = (m: NovibetMatch) => `${m.sport === 'basketball' ? 'Básquetbol · ' : ''}${m.region} - ${m.competition}`;

/** Busca el partido y la selección de cada pick en el feed (solo lectura). El resultado va en el mismo orden que `reqs`. */
export async function resolvePicks(feed: FeedSession, reqs: PickRequest[], opts: ResolveOptions = {}): Promise<ResolvedPick[]> {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 4;
  const byId = new Map<number, NovibetMatch>();
  const dayErrors: string[] = [];
  // un día que falla no tumba a los demás, PERO si fallan todos el error se dice tal cual: antes se tragaba y salía el falso
  // «no encontré el partido» cuando en realidad no se pudo ni abrir Novibet (perfil ocupado, Cloudflare…)
  const read = async (list: Promise<NovibetMatch[]>) => {
    for (const m of await list.catch((e: unknown) => { dayErrors.push(e instanceof Error ? e.message : String(e)); return [] as NovibetMatch[]; })) if (!byId.has(m.eventId)) byId.set(m.eventId, m);
  };
  await read(listLiveMatches(feed)); // primero: si un partido sale en los dos listados, ya se está jugando
  for (const sport of new Set(reqs.flatMap(sportsOf))) for (let d = 0; d < days; d++) await read(listMatches(feed, d, sport));
  if (!byId.size && dayErrors.length) throw new Error(`No pude leer los partidos de Novibet: ${dayErrors[0]}`);
  const matches = [...byId.values()];
  const cache = new Map<string, NovibetMarket[]>();
  const marketsOf = async (eventId: number, alias: MarketFilterAlias) => {
    const key = `${eventId}:${alias}`;
    if (!cache.has(key)) cache.set(key, (await eventMarkets(feed, eventId, alias).catch((e: unknown) => { throw new Error(`No pude leer los mercados «${alias}» del partido ${eventId}: ${e instanceof Error ? e.message : String(e)}`); })).markets);
    return cache.get(key)!;
  };
  const out: ResolvedPick[] = [];
  const when = (m: NovibetMatch) => (m.live ? 'en vivo' : new Date(startOf(m)).toLocaleString('es-MX', { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
  for (const req of reqs) {
    let match: NovibetMatch | undefined;
    let alternatives: NovibetMatch[] = [];
    let ambiguous: NovibetMatch[] = [];
    let teamMode = false;
    const sports = sportsOf(req);
    const pool = matches.filter((m) => sports.includes(m.sport ?? 'soccer'));
    if (req.home && req.away) {
      const f = findEvent(req, pool, now);
      if (f) ({ match, alternatives, ambiguous } = f);
    } else {
      const f = findEventByText(req.teams, pool, now);
      if (f) ({ match, alternatives, ambiguous } = f);
      // un solo equipo sin «Goles <equipo>»: el total es de ese equipo, salvo que escribas «partido»
      teamMode = (f ? f.mode === 'team' : true) && !req.team && !req.wholeMatch;
    }
    const resolveAt = async (m: NovibetMatch) => {
      const markets = (await Promise.all(aliasesFor(req, m.sport).map((a) => marketsOf(m.eventId, a)))).flat();
      const fit = (name: string) => teamScore(req.teams, name) || sharedWords(req.teams, name) / 100;
      const side = teamMode ? (fit(m.home) >= fit(m.away) ? 'home' : 'away') : undefined;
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

    const optionOf = (m: NovibetMatch, t: ResolvedPick): MatchOption => ({ eventId: m.eventId, name: `${m.home} vs ${m.away}`, competition: competitionOf(m), startMs: startOf(m), ...(t.ok ? { price: t.price } : {}), ...(m.live ? { live: true } : {}) });
    if (!match) {
      const written = req.home && req.away ? `«${req.home}» vs «${req.away}»` : `«${req.teams}»`;
      const alike = req.home && req.away ? [] : lookalikes(req.teams, pool, now);
      const miss = req.home && req.away ? pairMiss(req.home, req.away, pool, now, when) : { hint: alike.length ? ': no coincide el nombre completo, pero hay equipos parecidos. Si es uno de esos, confírmalo por la hora en la lista' : '', options: alike };
      const tries = await Promise.all(miss.options.map(resolveAt));
      out.push({ ok: false, req, error: `no encontré ${written} en Novibet (hoy ni en los próximos ${days - 1} días)${miss.hint}`, ...(miss.options.length ? { options: miss.options.map((m, i) => optionOf(m, tries[i]!)) } : {}) });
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
        options: options.map((m, i) => optionOf(m, tries[i]!)),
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
type TotalPick = OkPick & { req: TotalRequest };
const isTotalPick = (r: OkPick): r is TotalPick => isTotal(r.req);
const legLabel = (r: OkPick) => (isTotal(r.req) ? `${r.pick.caption} ${KIND_ES[r.req.kind]}${r.req.team ? ` de ${r.req.team}` : ''}${PERIOD_ES[r.req.period ?? 'full']}` : outcomeLabel(r.req));

export interface LegCheck {
  /** Piernas que otra del mismo partido ya incluye (más de 9.5 incluye más de 7.5): Novibet las quita del Bet Builder y no suman cuota. */
  redundant: { leg: string; because: string }[];
  /** Combinaciones que no pueden cumplirse nunca a la vez (más de 9.5 y menos de 7.5). */
  impossible: string[];
}

/** Revisa las piernas del mismo partido, mercado y equipo: solo la línea más exigente cuenta; un «más de» sobre un «menos de» es imposible. */
export function checkLegs(picks: OkPick[]): LegCheck {
  const out: LegCheck = { redundant: [], impossible: [] };
  const groups = new Map<string, TotalPick[]>();
  const results = new Map<string, OkPick>();
  for (const r of picks) {
    if (!isTotalPick(r)) {
      // dos resultados distintos del mismo partido y tiempo (PSV gana + empate): solo uno puede salir
      if (r.req.kind !== 'result' && r.req.kind !== 'btts') continue;
      const k = `${r.event.eventId}|${r.req.kind}|${r.req.period ?? 'full'}`;
      const prev = results.get(k);
      if (prev && prev.outcome !== r.outcome) out.impossible.push(`${legLabel(prev)} y ${legLabel(r)} (${r.event.name}) no pueden cumplirse a la vez`);
      results.set(k, prev ?? r);
      continue;
    }
    const k = `${r.event.eventId}|${r.req.kind}|${r.req.period ?? 'full'}|${r.scope}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const pickBy = (xs: TotalPick[], better: (a: number, b: number) => boolean) => xs.reduce((a, b) => (better(b.req.line, a.req.line) ? b : a), xs[0]!);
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
const OUTCOME_LEG: Record<OutcomeKind, string> = { result: 'match_result', dnb: 'draw_no_bet', double_chance: 'double_chance', btts: 'btts', handicap: 'handicap' };
const OUTCOME_SIDE: Record<OutcomeCode, string> = { '1': 'home', X: 'draw', '2': 'away', '1X': 'home_or_draw', X2: 'draw_or_away', '12': 'home_or_away', Y: 'yes', N: 'no' };

/** Las jugadas ya resueltas en Novibet como apuesta v2 del motor: el partido con los nombres de la casa, sin adivinar nada. */
export function picksToBetLegs(ok: Array<Extract<ResolvedPick, { ok: true }>>): unknown[] {
  return ok.map((r) => {
    const [home, away] = r.event.name.split(' vs ');
    const sport = r.event.sport ?? 'soccer';
    if (!isTotal(r.req)) {
      const named = r.outcome === '1' ? home : r.outcome === '2' ? away : undefined;
      // en básquetbol «gana» es el Ganador a 2 opciones (moneyline); el 1X2 es de fútbol
      const kind = sport === 'basketball' && r.req.kind === 'result' ? 'moneyline' : OUTCOME_LEG[r.req.kind];
      return { sport, event: { home, away }, market: { kind, period: PERIOD[r.req.period ?? 'full'] }, selection: { side: OUTCOME_SIDE[r.outcome!], ...(named ? { team: named } : {}), ...(r.req.line !== undefined ? { line: r.req.line } : {}) } };
    }
    const team = r.scope === 'match' ? undefined : r.scope;
    const kind = r.req.kind === 'corners' ? (team ? 'team_corners' : 'corners_total') : team ? 'team_total' : 'total';
    return { sport, event: { home, away }, market: { kind, period: PERIOD[r.req.period ?? 'full'], ...(team ? { team } : {}) }, selection: { side: r.req.side === 'O' ? 'over' : 'under', line: r.req.line, ...(team ? { team: team === 'home' ? home : away } : {}) } };
  });
}

