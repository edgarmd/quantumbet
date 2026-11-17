/**
 * Deterministic market grammar (es/en) — levels 3 and 4 of the normalization ladder.
 *
 * Turns tipster wording ("Más de 2.5", "O2.5", "ML", "Ambos anotan: Sí", "1T Under 1.5",
 * "LeBron +25.5 pts", "Hándicap asiático Atlas +0.5") into a canonical (kind, period, side, line,
 * team, player, value). Only explicit patterns are recognized; anything else is left undefined so the
 * caller asks for review instead of guessing. See docs/market-normalization.md.
 */
import { GENERIC_CLUB_WORDS, normalizeName, teamSimilarity } from '../catalog/normalize.js';
import type { MarketKind, Period, Side, SportKey } from '../model/market.js';
import { norm } from './text.js';

export interface RuleContext {
  sport: SportKey;
  home?: string;
  away?: string;
  /** Unordered participants (or the single team a tip names). */
  participants?: string[];
}

export interface RuleResult {
  period?: Period;
  /** A period-like phrase the system does not support ("2do periodo", "F5", "4 entradas"): must not become full game. */
  unsupportedPeriod?: string;
  /** The wording names a market that does not exist in the catalog («ambos equipos anotarán 90 puntos» en básquet): never read as a look-alike. */
  unsupportedMarket?: string;
  kind?: MarketKind;
  /** Name of the rule that decided the kind (traceability). */
  rule?: string;
  /** 1 = explicit keyword; lower = inferred from context (e.g. team name only → moneyline). */
  confidence: number;
  side?: Side;
  line?: number;
  team?: string;
  teamSlot?: 'home' | 'away';
  marketTeam?: 'home' | 'away';
  player?: string;
  value?: string;
  notes: string[];
}

const N = '(\\d+(?:\\.\\d+)?)';

const PERIOD_RULES: Array<[RegExp, Period]> = [
  [/\b(1t|1h|ht|1st half|first half|primer tiempo|1er tiempo|primera mitad|1a mitad|1ra mitad|1era mitad|mitad 1|medio tiempo|descanso)\b/, 'first_half'],
  [/\b(2t|2h|2nd half|second half|segundo tiempo|2do tiempo|segunda mitad|2a mitad|2da mitad|mitad 2)\b/, 'second_half'],
  [/\b(q1|1q|1c|1er cuarto|primer cuarto|1st quarter|first quarter|cuarto 1)\b/, 'q1'],
  [/\b(q2|2q|2c|2do cuarto|segundo cuarto|2nd quarter|second quarter|cuarto 2)\b/, 'q2'],
  [/\b(q3|3q|3c|3er cuarto|tercer cuarto|3rd quarter|third quarter|cuarto 3)\b/, 'q3'],
  [/\b(q4|4q|4c|4to cuarto|cuarto cuarto|4th quarter|fourth quarter|cuarto 4)\b/, 'q4'],
  [/\b(1er periodo|primer periodo|1st period|first period|p1)\b/, 'first_period'],
  [/\b(1er set|primer set|1st set|first set|set 1|s1)\b/, 'set_1'],
  [/\b(2do set|segundo set|2nd set|second set|set 2|s2)\b/, 'set_2'],
  [/\b(3er set|tercer set|3rd set|third set|set 3|s3)\b/, 'set_3'],
  [/\b(4to set|cuarto set|4th set|fourth set|set 4)\b/, 'set_4'],
  [/\b(5to set|quinto set|5th set|fifth set|set 5)\b/, 'set_5'],
  [/\b1\s+(tiempo|mitad)\b/, 'first_half'],
  [/\b2\s+(tiempo|mitad)\b/, 'second_half'],
  [/\b1\s+cuarto\b/, 'q1'],
  [/\b2\s+cuarto\b/, 'q2'],
  [/\b3\s+cuarto\b/, 'q3'],
  [/\b4\s+cuarto\b/, 'q4'],
  [/\b1\s+set\b/, 'set_1'],
  [/\b2\s+set\b/, 'set_2'],
  [/\b3\s+set\b/, 'set_3'],
  [/\b(tiempo regular|tiempo reglamentario|90 minutos|90 min|regulation|reg time|60 min)\b/, 'regulation'],
];

const OVER_RE = new RegExp(`\\b(?:over|mas de|mas|altas?|alta|o|arriba de|arriba|encima de)\\s*\\+?\\s*${N}`);
const UNDER_RE = new RegExp(`\\b(?:under|menos de|menos|bajas?|baja|u|abajo de|abajo|debajo de)\\s*\\+?\\s*${N}`);
/** "+2.5 goles" / "-3.5 goles" (Latin-American slang for totals): sign + number + unit. */
const SIGNED_TOTAL_RE = new RegExp(`(?:^|\\s)([+-])\\s*${N}\\s*(goles|goals|gol|puntos|points|pts|juegos|games|carreras|runs|corners|tiros de esquina|tarjetas|cards|remates|tiros|disparos)\\b`);
const SIGNED_RE = /(?:^|[\s(])([+-]\s?\d+(?:\.\d+)?)(?=$|[\s)]|,)/;
/** «7+ goles» / «20+ puntos» (also «7 o más» / «al menos 7», rewritten as «7+» before parsing): over N−0.5. */
const PLUS_TOTAL_RE = /(?<![\d.])(\d{1,3})\s*\+(?!\s*\d)\s*(goles|goals|gol|puntos|points|pts|juegos|games|carreras|runs|corners|tiros de esquina|tarjetas|cards)\b/;
/** Asian quarter line written as its two halves: «+1.0,+1.5» / «+1/+1.5» / «-0.5/-1» → ±1.25 / ±0.75. */
const QUARTER_HCP_RE = /(?:^|[\s(])([+-]?\d+(?:\.\d+)?)\s*(\/|,)\s*([+-]?\d+(?:\.\d+)?)(?=$|[\s)])/;
/** A player/team statistic: with one of these words a bare name is never «ganador» (Wemby «7 o más asistencias», PENDIENTE §10.1). */
const STAT_WORD = /\b(puntos|pts|points|rebotes|reb|rebounds|asistencias|ast|assists|triples|3pts|threes|pra|aces?|robos?|tapones?|bloqueos?|dobles faltas|juegos|games|goles|goals|tarjetas|cards|corners?|remates|tiros|disparos)\b/;
const SCORE_RE = /\b(\d{1,2})\s*[-:]\s*(\d{1,2})\b/;
const MILESTONE_RE = /\b(\d{1,3})\s*\+\s*(puntos|pts|points|rebotes|reb|rebounds|asistencias|ast|assists|triples|3pts|threes|pra)?/;

const W = {
  corners: /\b(corners?|c[o]rners?|tiros de esquina|esquinas|saques de esquina)\b/,
  cards: /\b(tarjetas|cards|bookings|amonestaciones)\b/,
  // «tiros al arco» = «remates a puerta» = «disparos a puerta» (shots on target); «remates» / «tiros totales» = all shots
  shotsOnTarget: /\b(?:remates?|tiros?|disparos?)\s+(?:a|al|en)\s+(?:puerta|arco|porteria|marco)\b|\bshots? on (?:target|goal)\b|\bsot\b/,
  shots: /\b(?:remates|disparos|tiros totales|total de tiros|tiros|shots)\b/,
  scorer: /\b(goleador|anotador|anota|anotara|marca gol|marcara|to score|scorer|goalscorer|anytime)\b/,
  scorerFirst: /\b(primer goleador|primer anotador|first goalscorer|first scorer|anota primero|marca primero)\b/,
  scorerLast: /\b(ultimo goleador|ultimo anotador|last goalscorer|last scorer)\b/,
  points: /\b(puntos|pts|points)\b/,
  rebounds: /\b(rebotes|reb|rebounds)\b/,
  assists: /\b(asistencias|ast|assists)\b/,
  threes: /\b(triples|3pts|3 pts|threes|3pm|tiros de 3|tiros de tres)\b/,
  pra: /\b(pra|pts\s*\+\s*reb\s*\+\s*ast|puntos rebotes asistencias|puntos \+ rebotes \+ asistencias)\b/,
  btts: /\b(ambos (equipos )?(marcan|anotan|anotaran|marcaran)|btts|both teams to score|gg|ng|ambos anotan)\b/,
  dc: /\b(doble oportunidad|double chance|dc|1x|x2)\b/,
  dnb: /\b(empate no accion|apuesta sin empate|sin empate|dnb|draw no bet|empate anula)\b/,
  euroHcp: /\b(handicap europeo|european handicap|handicap 1x2|3-way handicap|3 way handicap|handicap 3 vias)\b/,
  hcp: /\b(handicap|hcp|hdp|ah|spread|linea de carreras|run ?line|puck ?line|asiatico|asian)\b/,
  sets: /\b(sets?)\b/,
  oddEven: /\b(par|impar|odd|even)\b/,
  correctScore: /\b(marcador exacto|resultado exacto|correct score|exact score|marcador correcto)\b/,
  // «Doble resultado» (Codere/Bet365 ES) = descanso/final (68805 «Doble resultado · Partizan - Partizan»: no es ganador)
  htft: /\b(ht\/ft|ht ft|medio tiempo\/final|medio tiempo final|descanso\/final|descanso final|primera mitad\/final|mt\/ft|doble resultado)\b/,
  cleanSheet: /\b(porteria a cero|porteria en cero|valla invicta|clean sheet|arco en cero)\b/,
  winToNil: /\b(gana a cero|win to nil|gana sin recibir)\b/,
  // «gana algún set», «Ganará 1 set · Sí» (Playdoit «Jugador - Ganará 1 set»), «Un set Pegula», «al menos un set»: gana AL MENOS un set
  winsSet: /\b(gana(?:r|ra)? (?:al menos |por lo menos |algun |algún )?(?:un|1) set|gana(?:r|ra)? algun set|(?:al|por lo) menos (?:un|1) set|algun set|to win a set|win a set|gana set|un set)\b/,
  total: /\b(total|totales|o\/u|ou|over\/under|altas y bajas)\b/,
  teamTotal: /\b(team total|total del equipo|total de equipo|tt)\b/,
  result: /\b(1x2|resultado final|resultado|tiempo regular 1x2|3 vias|three way|match result|full time result)\b/,
  win: /\b(ml|moneyline|money line|ganador|gana|ganar|victoria|vence|to win|winner|win|straight|directo|ganador del partido|match winner)\b/,
  draw: /\b(empate|draw|x)\b/,
  yes: /\b(si|yes|gg)\b/,
  no: /\b(no|ng)\b/,
  match: /\b(partido|match|juego total|total del partido)\b/,
};

const STOP = new Set(['primer', 'primero', 'ultimo', 'cualquier', 'momento', 'goleador', 'anotador', 'anytime', 'de', 'del', 'la', 'el', 'los', 'las', 'en', 'a', 'al', 'y', 'o', 'vs', 'v', 'to', 'the', 'por', 'para', 'con', 'que', 'mas', 'menos', 'total', 'over', 'under', 'jugador', 'player', 'goles', 'gol', 'goals', 'puntos', 'pts', 'points', 'juegos', 'games', 'linea', 'line', 'encuentro']);

/** Betting vocabulary that must never fuzzy-match a team name ("Altas" ≈ "Atlas", "Over" ≈ "Rover"). */
const MARKET_WORDS = new Set(['altas', 'alta', 'bajas', 'baja', 'over', 'under', 'mas', 'menos', 'total', 'totales', 'gana', 'ganador', 'ganar', 'empate', 'empata',
  'goles', 'gol', 'puntos', 'juegos', 'sets', 'set', 'handicap', 'linea', 'cuota', 'momio', 'ambos', 'marcan', 'anotan', 'corners', 'tarjetas', 'primer', 'segundo',
  'tiempo', 'mitad', 'cuarto', 'partido', 'parlay', 'stake', 'pick', 'directo', 'apuesta', 'local', 'visita', 'visitante', 'rebotes', 'asistencias', 'triples']);

/** Does `text` (normalized) mention `name`? Every significant token of the name (or of an alias) present. */
export function mentions(text: string, name: string | undefined): boolean {
  if (!name) return false;
  const toks = new Set(text.replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean));
  const n = normalizeName(name);
  const sig = n.tokens.filter((t) => t.length >= 3 && !n.city[n.tokens.indexOf(t)]);
  if (sig.length && sig.every((t) => toks.has(t))) return true;
  // nickname / single-token alias ("rayados" → "monterrey"): compare the text's n-grams
  const words = [...toks];
  for (let i = 0; i < words.length; i++) {
    for (let k = 1; k <= 3 && i + k <= words.length; k++) {
      const parts = words.slice(i, i + k);
      if (parts.some((w) => MARKET_WORDS.has(w) || /^\d/.test(w))) continue;
      const gram = parts.join(' ');
      if (gram.length >= 4 && teamSimilarity(gram, n) >= 0.9) return true;
    }
  }
  return false;
}

interface TeamHit { name: string; slot?: 'home' | 'away' }

function findTeams(t: string, ctx: RuleContext): TeamHit[] {
  const out: TeamHit[] = [];
  const cands: TeamHit[] = [
    ...(ctx.home ? [{ name: ctx.home, slot: 'home' as const }] : []),
    ...(ctx.away ? [{ name: ctx.away, slot: 'away' as const }] : []),
    ...(ctx.participants ?? []).map((p) => ({ name: p })),
  ];
  for (const c of cands) if (mentions(t, c.name) && !out.some((o) => o.name === c.name)) out.push(c);
  if (out.length) return out;
  // players and many clubs are named by one word only: the last («Sinner», «Alcaraz») or a distinctive first one («Estudiantes» de
  // La Plata, «Flamengo» RJ); never a generic one («Real», «Sporting») nor one the other side also has
  const toks = new Set(t.replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean));
  for (const c of cands) {
    const mine = normalizeName(c.name).tokens;
    if (mine.length < 2) continue;
    const others = cands.filter((o) => o !== c).flatMap((o) => normalizeName(o.name).tokens);
    const last = mine[mine.length - 1]!;
    const first = mine[0]!;
    const hit = (w: string, min: number) => w.length >= min && toks.has(w) && !others.includes(w);
    if (hit(last, 4) || (hit(first, 5) && !GENERIC_CLUB_WORDS.has(first))) out.push(c);
  }
  return out;
}

/** Words left after removing market vocabulary, numbers and known team names (player or team candidate). */
function leftover(original: string, t: string, removeTeams: string[]): string | undefined {
  let x = t;
  for (const re of [OVER_RE, UNDER_RE, SIGNED_TOTAL_RE, MILESTONE_RE, ...PERIOD_RULES.map((p) => p[0]), ...Object.values(W)]) x = x.replace(new RegExp(re.source, 'g'), ' ');
  x = x.replace(/[+-]?\d+(?:\.\d+)?/g, ' ').replace(/[^a-z .'-]+/g, ' ');
  for (const team of removeTeams) for (const tok of normalizeName(team).tokens) x = x.replace(new RegExp(`\\b${tok}\\b`, 'g'), ' ');
  const keep = new Set(x.split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, '')).filter(Boolean));
  if (!keep.size) return undefined;
  // rebuild from the original text to keep casing ("LeBron James")
  const words = original.replace(/[()[\]{}:;,|]/g, ' ').split(/\s+/).filter((w) => keep.has(norm(w).replace(/[^a-z.'-]/g, '').replace(/^[.'-]+|[.'-]+$/g, '')));
  const name = words.join(' ').trim();
  return name || undefined;
}

function yesNo(t: string, dflt: Side = 'yes'): Side {
  if (/\bng\b/.test(t) || /\b(no)\b/.test(t)) return 'no';
  if (/\b(si|yes|gg)\b/.test(t)) return 'yes';
  return dflt;
}

function ou(t: string): { side?: 'over' | 'under'; line?: number; signed?: boolean; plus?: boolean } {
  // «Total de goles - Más/menos de 1,5 · Más 1,5 Goles» (2026-11-09): el encabezado «más/menos de N» no dice el lado; se borra
  t = t.replace(/\b(mas|over)\s*\/\s*(menos|under)(\s+de)?(\s+\d+(\.\d+)?)?/g, ' ').replace(/\b(menos|under)\s*\/\s*(mas|over)(\s+de)?(\s+\d+(\.\d+)?)?/g, ' ');
  const o = t.match(OVER_RE);
  const u = t.match(UNDER_RE);
  // «Más de 2.5/3» = 2.75 (línea asiática de cuarto escrita en dos mitades); solo con «/» (tras una coma suele ir la cuota)
  const quarter = (m: RegExpMatchArray) => {
    const a = Number(m[1]);
    const b = t.slice(m.index! + m[0].length).match(/^\s*\/\s*(\d+(?:\.\d+)?)/);
    return b && Math.abs(Number(b[1]) - a) === 0.5 && (a * 2) % 1 === 0 ? (a + Number(b[1])) / 2 : a;
  };
  if (o && (!u || o.index! <= u.index!)) return { side: 'over', line: quarter(o) };
  if (u) return { side: 'under', line: quarter(u) };
  const s = t.match(SIGNED_TOTAL_RE);
  if (s) return { side: s[1] === '+' ? 'over' : 'under', line: Number(s[2]), signed: true };
  const p = t.match(PLUS_TOTAL_RE);
  if (p) return { side: 'over', line: Number(p[1]) - 0.5, plus: true };
  return {};
}

/** «+1.0,+1.5» / «+1/+1.5» → 1.25: the two halves of an Asian quarter line (the second inherits the first's sign). */
function quarterLine(t: string): number | undefined {
  const m = t.match(QUARTER_HCP_RE);
  if (!m) return undefined;
  const [sa, sep, sb] = [m[1]!, m[2]!, m[3]!];
  // con coma, solo si las dos mitades llevan signo («+1.0,+1.5»): «-3.5, 1.90» es línea y cuota
  if (sep === ',' && !(/^[+-]/.test(sa) && /^[+-]/.test(sb))) return undefined;
  const a = Number(sa);
  const b = /^[+-]/.test(sb) || !/^-/.test(sa) ? Number(sb) : -Number(sb);
  if (![a, b].every((x) => Number.isFinite(x) && (x * 2) % 1 === 0) || Math.abs(a - b) !== 0.5 || (a > 0 && b < 0) || (a < 0 && b > 0)) return undefined;
  return (a + b) / 2;
}

/** Parse one leg's market + selection wording. `original` keeps casing for player names. */
export function parseMarketText(original: string, ctx: RuleContext): RuleResult {
  // «Hándicap - Otras opciones - 2 opciones · ATL Falcons +9.5»: el «- 2» de «2 opciones» se leía como la línea (2026-11-09)
  let t = ` ${norm(original).replace(/[·•|]/g, ' ').replace(/(?:-\s*)?\b\d+\s+opciones\b/g, ' ').replace(/\botras opciones\b/g, ' ')} `;
  // «7 o más asistencias» / «al menos 7 asistencias» / «10 or more» = «7+» (sin esto «al menos 7» se leía «menos de 7» y
  // «7 o más asistencias (Wemby)» acababa en «Wemby ganador», 51972 / PENDIENTE §10.1). «al menos un set» no es un N+.
  t = t
    .replace(/\b(?:al|por lo) menos (\d{1,3})(?![\d.])(?!\s*sets?\b)/g, ' $1+ ')
    .replace(/(?<![\d.])(\d{1,3}) (?:o|or) (?:mas|more)\b(?!\s+de\b)/g, ' $1+ ')
    .replace(/\bminimo (\d{1,3})(?![\d.])(?!\s*sets?\b)/g, ' $1+ ');
  const r: RuleResult = { confidence: 1, notes: [] };

  // HT/FT first: its keywords ("ht", "medio tiempo") would otherwise be read as a period
  const htftPair = /(?:^|\s)([a-z0-9.]+(?: [a-z0-9.]+)?)\s*\/\s*([a-z0-9.]+(?: [a-z0-9.]+)?)(?=\s|$)/;
  if (W.htft.test(t) || /\b(local|empate|visita|1|x|2)\s*\/\s*(local|empate|visita|1|x|2)\b/.test(t)) {
    r.kind = 'ht_ft';
    r.rule = 'ht_ft';
    const rest = t.replace(W.htft, ' ');
    // con la palabra explícita («Doble resultado · Partizan - Partizan») el par también puede ir separado por guion
    const m = rest.match(htftPair) ?? (W.htft.test(t) ? rest.match(/(?:^|\s)([a-z0-9.]+(?: [a-z0-9.]+)?)\s+-\s+([a-z0-9.]+(?: [a-z0-9.]+)?)(?=\s|$)/) : null);
    if (m) {
      const slot = (s: string) => {
        const x = s.trim().split(' ').pop()!;
        if (/^(1|local|home)$/.test(x)) return 'home';
        if (/^(2|visita|visitante|away)$/.test(x)) return 'away';
        if (/^(x|empate|draw)$/.test(x)) return 'draw';
        return findTeams(` ${s} `, ctx)[0]?.slot;
      };
      const a = slot(m[1]!);
      const b = slot(m[2]!);
      if (a && b) r.value = `${a}/${b}`;
    }
    if (!r.value) r.notes.push('HT/FT without a readable pair');
    return r;
  }

  // tenis «gana algún set» / «Ganará 1 set · Sí» / «Un set Pegula» = gana AL MENOS un set (tipos 192/193), antes de que «1 set» se
  // lea como «1er set» (51874 acabó en ganador del set 1, 51886/49133 en ganador del partido). «Gana 1° set» sí es el primer set.
  if (ctx.sport === 'tennis' && W.winsSet.test(t) && !/\d\s*[°º]|\b\d(?:st|er|ro)\b/i.test(original) && !W.hcp.test(t)) {
    const teamsWs = findTeams(t, ctx);
    if (ou(t).side) {
      // «gana un set y más de 20.5 juegos»: combinado que no existe en el catálogo
      r.notes.push('wins a set combined with a total is not supported');
      r.unsupportedMarket = 'wins_a_set + total';
      return r;
    }
    r.kind = 'wins_a_set';
    r.rule = 'wins_a_set';
    if (teamsWs[0]) { r.team = teamsWs[0].name; r.teamSlot = teamsWs[0].slot; r.marketTeam = teamsWs[0].slot; }
    if (teamsWs.length !== 1) r.notes.push(teamsWs.length ? 'wins a set: two players named' : 'wins a set without player');
    r.side = yesNo(t.replace(W.winsSet, ' '));
    return r;
  }

  for (const [re, p] of PERIOD_RULES) {
    if (re.test(t)) {
      r.period = p;
      t = t.replace(re, ' ');
      break;
    }
  }
  const unsupported = t.match(/\b((?:2do|segundo|3er|tercer|2nd|3rd|second|third)\s+(?:periodo|period|tiempo extra)|periodo\s*[23]|p[23]|f5|first\s+5|primeras?\s+\d+\s+entradas|\d+(?:er|do|ro|ta|to|st|nd|rd|th)?\s*(?:inning|entrada)s?|innings?|entradas?|(?:[4-9]|\d{2})\s*(?:set|cuarto)|mitad\s*[3-9]|\d+\s*min(?:utos)?)\b/);
  if (unsupported && !r.period) {
    r.unsupportedPeriod = unsupported[1];
    r.notes.push(`period "${unsupported[1]}" not supported`);
  }
  if (ctx.sport === 'tennis' && !r.period && /\bset\b/.test(t) && /\bganador|gana\b/.test(t) && !W.winsSet.test(t)) r.notes.push('set winner without set number');

  const teams = findTeams(t, ctx);
  const team = teams[0];
  const setTeam = (h: TeamHit | undefined) => {
    if (!h) return;
    r.team = h.name;
    r.teamSlot = h.slot;
  };
  const oux = ou(t);
  const kind = (k: MarketKind, rule: string, confidence = 1) => {
    r.kind = k;
    r.rule = rule;
    r.confidence = Math.min(r.confidence, confidence);
  };

  // ── combined / value markets first (they contain the words of simpler markets) ──
  if (W.correctScore.test(t) || (/^\s*\d{1,2}\s*[-:]\s*\d{1,2}\s*$/.test(t) && !oux.side)) {
    const m = t.match(SCORE_RE);
    kind('correct_score', 'correct_score');
    if (m) r.value = `${m[1]}:${m[2]}`;
    return r;
  }
  const bttsHit = W.btts.test(t);
  // «Ambos equipos anotarán 90/100 puntos» (básquet) no es el «ambos marcan» del fútbol: ese mercado no está en el catálogo
  if (bttsHit && (!['soccer', 'ice_hockey'].includes(ctx.sport) || /\b(?:marcan|anotan|anotaran|marcaran)\s+(?:x|\d+)\b|\bpuntos\b/.test(t))) {
    r.notes.push('«ambos equipos anotan N puntos» is not supported (not soccer «ambos marcan»)');
    r.unsupportedMarket = 'btts_points';
    return r;
  }
  if (bttsHit && oux.side && /\by\b|&|\+/.test(t)) {
    kind('total_btts', 'total_btts');
    r.value = `${oux.side}&${yesNo(t.replace(OVER_RE, ' ').replace(UNDER_RE, ' '))}`;
    r.line = oux.line;
    return r;
  }
  if (bttsHit && (team || W.draw.test(t.replace(W.btts, ' '))) && /\by\b|&|\+/.test(t) && !W.dc.test(t)) {
    kind('result_btts', 'result_btts');
    const who = team?.slot ?? (W.draw.test(t.replace(W.btts, ' ')) ? 'draw' : undefined);
    if (who) r.value = `${who}&${yesNo(t.replace(W.btts, ' '))}`;
    setTeam(team);
    return r;
  }
  // córners / tarjetas: de un equipo si nombra a uno solo y no dice «del partido»
  const oneTeam = !!team && teams.length === 1 && !W.match.test(t);
  if (W.corners.test(t)) {
    kind(oneTeam ? 'team_corners' : 'corners_total', 'corners');
    Object.assign(r, { side: oux.side, line: oux.line });
    if (oneTeam) { setTeam(team); r.marketTeam = team!.slot; }
    return r;
  }
  if (W.cards.test(t)) {
    kind(oneTeam ? 'team_cards' : 'cards_total', 'cards');
    Object.assign(r, { side: oux.side, line: oux.line });
    if (oneTeam) { setTeam(team); r.marketTeam = team!.slot; }
    return r;
  }
  if (ctx.sport === 'soccer' && (W.shotsOnTarget.test(t) || W.shots.test(t))) {
    const onTarget = W.shotsOnTarget.test(t);
    // de un equipo si nombra a uno solo (y no «del partido»); con otro nombre que no es equipo, es de un jugador: no se ofrece
    const rest = leftover(original, t.replace(W.shotsOnTarget, ' ').replace(W.shots, ' '), [ctx.home, ctx.away, ...(ctx.participants ?? [])].filter((x): x is string => !!x));
    const restWords = (rest ?? '').split(/\s+/).filter((w) => w.length > 2 && !/^(totales?|equipo|partido|remates?|tiros?|disparos?|arco|puerta|porteria|marco|shots?|target|goal|al|del|los|las)$/i.test(norm(w)) && !MARKET_WORDS.has(norm(w)));
    if (!team && restWords.length && restWords.length <= 4) {
      r.notes.push(`shots of a player ("${restWords.join(' ')}") are not supported`);
      return r;
    }
    const teamScoped = !!team && teams.length === 1 && !W.match.test(t);
    kind(teamScoped ? (onTarget ? 'team_shots_on_target' : 'team_shots') : onTarget ? 'shots_on_target_total' : 'shots_total', onTarget ? 'shots_on_target' : 'shots');
    Object.assign(r, { side: oux.side, line: oux.line });
    // «Rennes 4+ tiros a puerta» = más de 3.5
    const plus = !oux.side ? t.match(/\b(\d{1,2})\s*\+(?!\s*\d)/) : null;
    if (plus) Object.assign(r, { side: 'over', line: Number(plus[1]) - 0.5 });
    if (teamScoped) { setTeam(team); r.marketTeam = team!.slot; }
    return r;
  }

  if (bttsHit) {
    kind('btts', 'btts');
    r.side = yesNo(t.replace(W.btts, (m) => (m === 'ng' ? ' ng ' : m === 'gg' ? ' gg ' : ' ')));
    return r;
  }

  // ── players ────────────────────────────────────────────────────────────────
  const teamNames = [ctx.home, ctx.away, ...(ctx.participants ?? [])].filter((x): x is string => !!x);
  if (ctx.sport === 'soccer' && W.scorer.test(t)) {
    kind('goalscorer', 'goalscorer');
    r.side = W.scorerFirst.test(t) ? 'first' : W.scorerLast.test(t) ? 'last' : 'anytime';
    r.player = leftover(original, t, teamNames);
    if (!r.player) r.notes.push('goalscorer without player name');
    return r;
  }
  // «Hándicap · BKN Nets +8.5 puntos»: la palabra hándicap manda; «puntos» es la unidad de la línea, no un prop de jugador (58930, 51928)
  if (ctx.sport === 'basketball' && !W.hcp.test(t)) {
    let stats: string[] = W.pra.test(t) ? ['player_pra'] : ([['player_rebounds', W.rebounds], ['player_assists', W.assists], ['player_threes', W.threes], ['player_points', W.points]] as const).filter(([, re]) => re.test(t)).map(([k]) => k);
    // «20+ puntos, asistencias y rebotes» / «puntos y asistencias»: combinados que Playdoit sí ofrece en la NBA (2026-11-09)
    const has = (k: string) => stats.includes(k);
    if (stats.length === 3 && has('player_points') && has('player_rebounds') && has('player_assists')) stats = ['player_pra'];
    else if (stats.length === 2 && has('player_points') && has('player_rebounds')) stats = ['player_pts_reb'];
    else if (stats.length === 2 && has('player_points') && has('player_assists')) stats = ['player_pts_ast'];
    else if (stats.length === 2 && has('player_rebounds') && has('player_assists')) stats = ['player_reb_ast'];
    if (stats.length > 1) r.notes.push(`several player stats in one selection (${stats.join(', ')}) — combined props are not supported`);
    const stat: MarketKind | undefined = stats.length === 1 ? (stats[0] as MarketKind) : undefined;
    const name = stat ? leftover(original, t, teamNames) : undefined;
    // «BOS Celtics -3.5 puntos» deja «BOS»: las palabras que quedan son del equipo nombrado, no un jugador
    const teamToks = new Set(teams.flatMap((h) => normalizeName(h.name).tokens));
    const isTeam = name && (teamNames.some((n) => teamSimilarity(name, n) >= 0.8) || (teamToks.size > 0 && normalizeName(name).tokens.every((tok) => teamToks.has(tok))));
    if (stat && name && !isTeam) {
      kind(stat, 'player_stat');
      r.player = name;
      const ms = t.match(MILESTONE_RE);
      if ((!oux.side || oux.plus) && ms && ms[1]) r.value = `${ms[1]}+`;
      else Object.assign(r, { side: oux.side, line: oux.line });
      return r;
    }
  }

  if (W.winToNil.test(t)) {
    kind('win_to_nil', 'win_to_nil');
    setTeam(team);
    r.side = yesNo(t.replace(W.winToNil, ' '));
    r.marketTeam = team?.slot;
    return r;
  }
  if (W.cleanSheet.test(t)) {
    kind('clean_sheet', 'clean_sheet');
    setTeam(team);
    r.side = yesNo(t.replace(W.cleanSheet, ' '));
    r.marketTeam = team?.slot;
    return r;
  }
  // «Gana/Emp» (Las Benditas, 2026-11-06): gana o empata = doble oportunidad, no ganador
  const dcPhrase = /\bo empate\b|\bo empata\b|\bempate o\b|\bor draw\b|\bdraw or\b|\bno pierde\b|\bno perdera\b|\bgana\W{0,3}(o\W{0,2})?emp(ate|ata)?\b/;
  if (W.dc.test(t) || dcPhrase.test(t)) {
    kind('double_chance', 'double_chance');
    if (/\b1x\b/.test(t)) r.side = 'home_or_draw';
    else if (/\bx2\b/.test(t)) r.side = 'draw_or_away';
    else if (/\b12\b/.test(t)) r.side = 'home_or_away';
    else if (teams.length >= 2) r.side = 'home_or_away';
    else if (team) {
      setTeam(team);
      r.side = team.slot === 'away' ? 'draw_or_away' : 'home_or_draw';
      if (!team.slot) r.notes.push('double chance side taken from the named team');
    }
    return r;
  }
  if (W.dnb.test(t)) {
    kind('draw_no_bet', 'dnb');
    setTeam(team);
    r.side = team?.slot ?? (team ? 'home' : undefined);
    return r;
  }
  if (W.euroHcp.test(t) || (/\(\d:\d\)/.test(t) && W.hcp.test(t))) {
    kind('euro_handicap', 'euro_handicap');
    setTeam(team);
    const pair = t.match(/\((\d):(\d)\)/);
    const signed = t.replace(W.euroHcp, ' ').match(SIGNED_RE);
    r.side = W.draw.test(t.replace(W.euroHcp, ' ')) && !team ? 'draw' : team?.slot ?? (team ? 'home' : undefined);
    // Playdoit labels every side of a line with the same "(home:away)" start: keep the pair literally
    // (the sign of a derived line would depend on a home/away slot that may be unknown)
    if (pair) r.value = `${pair[1]}:${pair[2]}`;
    else if (signed) r.line = Number(signed[1]!.replace(/\s/g, ''));
    if (!team?.slot && team) r.notes.push('european handicap side taken from the named team');
    return r;
  }

  // ── lines ──────────────────────────────────────────────────────────────────
  // a signed number of 100 or more is American odds ("ML +150"), never a handicap line
  const signedAll = [...t.matchAll(new RegExp(SIGNED_RE.source, 'g'))].map((m) => m[1]!.replace(/\s/g, ''));
  const signedLine = signedAll.find((x) => Math.abs(Number(x)) < 100);
  const signed = signedLine ? ([signedLine, signedLine] as unknown as RegExpMatchArray) : null;
  const hcpWord = W.hcp.test(t);
  // tenis «Lorenzo Musetti - Ganará 2-0 (Apuestas al set)»: marcador exacto en sets (tipo 199), no hándicap de sets 0.0 (8777)
  const setScore = ctx.sport === 'tennis' && !hcpWord && !oux.side ? t.match(SCORE_RE) : null;
  if (setScore && Number(setScore[1]) <= 3 && Number(setScore[2]) <= 3 && Number(setScore[1]) !== Number(setScore[2]) && (W.sets.test(t) || W.win.test(t))) {
    kind('correct_score', 'set_score');
    setTeam(team);
    const [a, b] = [Number(setScore[1]), Number(setScore[2])];
    r.value = team?.slot === 'away' ? `${Math.min(a, b)}:${Math.max(a, b)}` : team?.slot === 'home' ? `${Math.max(a, b)}:${Math.min(a, b)}` : `${a}:${b}`;
    if (!team?.slot) r.notes.push('set score read without knowing which player it refers to');
    return r;
  }
  if (ctx.sport === 'tennis' && W.sets.test(t) && (hcpWord || signed) && !W.total.test(t)) {
    kind('set_handicap', 'set_handicap');
    setTeam(team);
    r.side = team?.slot ?? (team ? 'home' : undefined);
    if (signed) r.line = Number(signed[1]!.replace(/\s/g, ''));
    return r;
  }
  if (hcpWord || (signed && team && (!oux.side || oux.signed))) {
    kind('handicap', hcpWord ? 'handicap' : 'handicap_signed', hcpWord ? 1 : 0.9);
    setTeam(team);
    if (!team) {
      const name = leftover(original, t, []);
      if (name) r.team = name;
    }
    r.side = team?.slot ?? (r.team ? 'home' : undefined);
    const num = signed ?? t.match(/\(\s*([+-]?\d{1,2}(?:\.\d+)?)\s*\)/) ?? (hcpWord ? t.match(/(?:^|\s)(0(?:\.\d+)?)(?=\s|$)/) : null);
    // «Países Bajos +1.0,+1.5» es +1.25 (antes se quedaba en +1, 9396)
    const q = quarterLine(t);
    if (q !== undefined) r.line = q;
    else if (num) r.line = Number(num[1]!.replace(/\s/g, ''));
    if (!team && !r.team) r.notes.push('handicap without team');
    return r;
  }
  if (W.oddEven.test(t) && !oux.side) {
    kind('odd_even', 'odd_even');
    r.side = /\b(impar|odd)\b/.test(t) ? 'odd' : 'even';
    return r;
  }
  // «Encuentro - Resultado y total de juegos · Tomas Machac y menos de 21.5» (51205): ganador Y total del partido, no juegos de Machac.
  // En tenis «Jugador y menos de N» sin más palabras también es ese combinado (inferido: confianza baja → se confirma con la IA)
  const joined = /\by\b|&|\+/.test(t.replace(OVER_RE, ' ').replace(UNDER_RE, ' ').replace(PLUS_TOTAL_RE, ' '));
  const tennisCombo = ctx.sport === 'tennis' && teams.length === 1 && /\by\s+(?:mas|menos|over|under)\b/.test(t) && !W.teamTotal.test(t);
  if (oux.side && team && joined && (W.win.test(t) || W.result.test(t) || tennisCombo)) {
    if (ctx.sport === 'tennis' && r.period?.startsWith('set_')) {
      // «Muchova gana y menos de 10.5 juegos 2º set»: ¿gana el set o el partido? y «ganador y total» de un set no está en el catálogo
      r.notes.push('winner & total of a single set is not supported');
      r.unsupportedMarket = 'result_total_set';
      return r;
    }
    kind('result_total', 'result_total', W.win.test(t) || W.result.test(t) ? 1 : 0.85);
    setTeam(team);
    if (team.slot) r.value = `${team.slot}&${oux.side}`;
    r.line = oux.line;
    return r;
  }
  if (oux.side || W.total.test(t)) {
    // tenis: los juegos de UN set siempre son el total del set (no existe «juegos del jugador» por set: «menos de 10.5 juegos 2º set (Muchova)», 51847)
    const setTotal = ctx.sport === 'tennis' && !!r.period?.startsWith('set_') && !W.teamTotal.test(t);
    const teamScoped = !setTotal && (W.teamTotal.test(t) || (!!team && teams.length === 1 && !W.match.test(t) && !/\bvs\b/.test(t)));
    if (teamScoped && team) {
      kind('team_total', 'team_total', W.teamTotal.test(t) ? 1 : 0.85);
      setTeam(team);
      r.marketTeam = team.slot;
      if (!W.teamTotal.test(t)) r.notes.push(`total read as team total of "${team.name}"`);
    } else if (team && (W.win.test(t) || W.result.test(t)) && /\by\b|&|\+/.test(t)) {
      kind('result_total', 'result_total');
      setTeam(team);
      if (team.slot && oux.side) r.value = `${team.slot}&${oux.side}`;
      r.line = oux.line;
      return r;
    } else {
      kind('total', oux.signed ? 'total_signed' : 'total', oux.signed ? 0.9 : 1);
    }
    r.side = oux.side;
    r.line = oux.line;
    if (!oux.side) r.notes.push('total without over/under');
    return r;
  }

  // ── result ─────────────────────────────────────────────────────────────────
  const score = t.match(SCORE_RE);
  if (score && !oux.side) {
    // "Atlas gana 2-0" is a correct score, not a moneyline
    kind('correct_score', 'correct_score_in_text', 0.8);
    setTeam(team);
    const [a, b] = [Number(score[1]), Number(score[2])];
    const winnerAway = team?.slot === 'away';
    r.value = winnerAway ? `${Math.min(a, b)}:${Math.max(a, b)}` : team?.slot === 'home' ? `${Math.max(a, b)}:${Math.min(a, b)}` : `${a}:${b}`;
    if (!team?.slot) r.notes.push('score read without knowing which side it refers to');
    return r;
  }
  const drawOnly = W.draw.test(t) && !team;
  if (W.result.test(t) || drawOnly) {
    kind('match_result', 'match_result');
    if (drawOnly) r.side = 'draw';
    else {
      setTeam(team);
      r.side = team?.slot ?? (team ? 'home' : undefined);
    }
    return r;
  }
  // un nombre con una estadística que no se entendió («7 o más asistencias (Wemby)», «Shelton 15 aces») nunca es «ganador»
  if (STAT_WORD.test(t)) {
    r.notes.push(`statistic mentioned but not understood — not read as winner`);
    return r;
  }
  if (W.win.test(t) || team) {
    kind('moneyline', W.win.test(t) ? 'moneyline' : 'team_only', W.win.test(t) ? 1 : 0.85);
    setTeam(team);
    if (!team) {
      const name = leftover(original, t, []);
      if (name) r.team = name;
    }
    r.side = team?.slot ?? (r.team ? 'home' : undefined);
    if (!team?.slot && r.team) r.notes.push('side taken from the named team');
    return r;
  }
  return r;
}
