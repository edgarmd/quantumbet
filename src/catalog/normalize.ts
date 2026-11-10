/**
 * Name normalization and fuzzy team matching.
 *
 * Built from what the Playdoit/Altenar feed actually contains (docs/investigacion/04):
 * accents are inconsistent ("America" vs "América-MG"), names carry tabs ("GB Packers\t"),
 * US teams use city abbreviations ("NY Yankees", "KC Chiefs"), and secondary teams are flagged
 * with "(F)", "Sub-21", "U21", "Reserves", trailing "B".
 */
import { expandAlias } from './aliases.js';

export interface TeamFlags {
  women: boolean;
  youth: boolean;
  reserve: boolean;
}

export interface NormName {
  raw: string;
  text: string;
  tokens: string[];
  /** true for tokens that are US/Canada city words (expanded from "NY", "LV"…): low weight, no fuzzy match. */
  city: boolean[];
  flags: TeamFlags;
}

const STOPWORDS = new Set(['fc', 'cf', 'sc', 'ac', 'cd', 'ca', 'afc', 'cfc', 'fk', 'sk', 'bk', 'club', 'de', 'del', 'la', 'el', 'los', 'las', 'the', 'vs', 'v',
  // club-form prefixes that one feed writes and another drops («TSG 1899 Hoffenheim» / «Hoffenheim», «SSC Napoli», «1. FSV Mainz 05»)
  'tsg', 'vfb', 'vfl', 'fsv', 'ssc', 'sv', 'rcd', 'gnk', 'hnk', 'nk', 'kv', 'krc', 'pfc', 'cska']);
/** Pure numbers (founding years «1899», «05») say nothing about the team when the words already match. */
const NUMERIC = /^\d+$/;
/**
 * The same city written in another language by another feed («Sparta Praha» / «Sparta Prague» / «Sparta Praga»,
 * «Bayern München» / «Bayern de Múnich», «BC Wien» / «BC Viena»): folded to one spelling before comparing.
 */
const CITY_SPELLING: Record<string, string> = {
  praha: 'prague', praga: 'prague', munchen: 'munich', munique: 'munich', wien: 'vienna', viena: 'vienna', lisboa: 'lisbon',
  koln: 'cologne', colonia: 'cologne', moskva: 'moscow', moscu: 'moscow', bucuresti: 'bucharest', bucarest: 'bucharest',
  beograd: 'belgrade', belgrado: 'belgrade', kobenhavn: 'copenhagen', copenhague: 'copenhagen', warszawa: 'warsaw', varsovia: 'warsaw',
  athina: 'athens', atenas: 'athens', brugge: 'bruges', brujas: 'bruges', londres: 'london', marsella: 'marseille', estambul: 'istanbul',
  istanbul: 'istanbul', napoles: 'napoli', milano: 'milan', torino: 'turin', roma: 'rome', genova: 'genoa', sevilla: 'seville',
  basilea: 'basel', ginebra: 'geneva', zurich: 'zurich', amberes: 'antwerp', antwerpen: 'antwerp', gante: 'gent', ghent: 'gent',
  oporto: 'porto', eindhoven: 'eindhoven', esmirna: 'izmir', kiev: 'kyiv', kyiv: 'kyiv', jarkov: 'kharkiv', kharkov: 'kharkiv',
};
/** Abreviaturas inglesas de los nombres de club (Playdoit: «Oxford Utd», «Eastbourne Boro»; el canal: «Oxford United», «Eastbourne Borough»). */
const CLUB_WORD_FORMS: Record<string, string> = { utd: 'united', boro: 'borough' };
/** Words too common to identify a club on their own («Olympique», «Sparta», «Real»…): never enough for a containment match. */
export const GENERIC_CLUB_WORDS = new Set(['united', 'city', 'real', 'sporting', 'athletic', 'atletico', 'deportivo', 'racing', 'olympique', 'olympic', 'internacional',
  'inter', 'dynamo', 'dinamo', 'spartak', 'sparta', 'lokomotiv', 'lokomotiva', 'red', 'star', 'union', 'rangers', 'wanderers', 'rovers', 'town',
  'county', 'albion', 'young', 'boys', 'nacional', 'universidad', 'independiente', 'san', 'santa', 'saint', 'sport', 'esporte', 'clube', 'basket',
  'basketball', 'women', 'national', 'academy', 'stars', 'unido', 'juniors', 'central', 'atletica', 'america', 'borough']);
/** City words identify the franchise far less than the nickname ("NY Mets" vs "NY Yankees"). */
const CITY_WEIGHT = 0.25;

/** US/Canada city abbreviations used by the feed for NFL/MLB/NBA/NHL teams. */
export const CITY_ABBREVIATIONS: Record<string, string[]> = {
  ny: ['new', 'york'], nyy: ['new', 'york'], nym: ['new', 'york'], nyg: ['new', 'york'], nyj: ['new', 'york'],
  la: ['los', 'angeles'], lac: ['los', 'angeles'], lar: ['los', 'angeles'], lad: ['los', 'angeles'], laa: ['los', 'angeles'],
  kc: ['kansas', 'city'], tb: ['tampa', 'bay'], sf: ['san', 'francisco'], gb: ['green', 'bay'], ne: ['new', 'england'],
  no: ['new', 'orleans'], lv: ['las', 'vegas'], sd: ['san', 'diego'], sa: ['san', 'antonio'], sj: ['san', 'jose'],
  stl: ['st', 'louis'], chi: ['chicago'], chw: ['chicago'], chc: ['chicago'], cws: ['chicago'], mia: ['miami'], min: ['minnesota'], det: ['detroit'],
  bos: ['boston'], atl: ['atlanta'], pit: ['pittsburgh'], phi: ['philadelphia'], hou: ['houston'], dal: ['dallas'],
  den: ['denver'], sea: ['seattle'], ari: ['arizona'], arz: ['arizona'], bal: ['baltimore'], buf: ['buffalo'],
  car: ['carolina'], cin: ['cincinnati'], cle: ['cleveland'], ind: ['indianapolis', 'indiana'], jax: ['jacksonville'], jac: ['jacksonville'],
  mil: ['milwaukee'], okc: ['oklahoma', 'city'], orl: ['orlando'], por: ['portland'], sac: ['sacramento'], tor: ['toronto'],
  uta: ['utah'], was: ['washington'], wsh: ['washington'], col: ['colorado'], oak: ['oakland'], ten: ['tennessee'],
  mem: ['memphis'], nop: ['new', 'orleans'], cha: ['charlotte'], bkn: ['brooklyn'], brk: ['brooklyn'], phx: ['phoenix'],
  gsw: ['golden', 'state'], gs: ['golden', 'state'], fla: ['florida'], cgy: ['calgary'], edm: ['edmonton'], mtl: ['montreal'],
  ott: ['ottawa'], van: ['vancouver'], wpg: ['winnipeg'], nsh: ['nashville'], nj: ['new', 'jersey'], njd: ['new', 'jersey'], cbj: ['columbus'],
  vgk: ['vegas'], vgs: ['vegas'], wsn: ['washington'], tex: ['texas'],
};

/** Expansion without stopwords ("la" → ["angeles"], "lv" → ["vegas"]). */
function expansionOf(token: string): string[] | undefined {
  const e = CITY_ABBREVIATIONS[token];
  return e ? e.filter((w) => !STOPWORDS.has(w)) : undefined;
}

const WOMEN_RE = /\((f|w|fem)\)|\bfemenil\b|\bfemenino\b|\bwomen\b|\bmujeres\b|\bwomens\b/;
const YOUTH_RE = /\bsub[\s-]?\d{2}\b|\bu[\s-]?\d{2}\b|\bjuvenil\b|\byouth\b|\bsub\d{2}\b/;
const RESERVE_RE = /\breserves?\b|\breserva\b|\bii\b|\sb$/;

/** Letters NFD does not decompose (Polish ł, Nordic ø/æ, Balkan đ, German ß, Turkish ı): «Wisła» was «wis a», «Bodø» «bod». */
const PLAIN: Record<string, string> = { ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', đ: 'd', Đ: 'D', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ı: 'i', ð: 'd', þ: 'th' };

export function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').replace(/[łŁøØđĐßæÆœŒıðþ]/g, (c) => PLAIN[c] ?? c);
}

export function normalizeName(raw: string): NormName {
  // Expand UPPERCASE city abbreviations first ("LV Raiders" → "las vegas raiders"): done before the
  // stopword pass so "LA"/"LV" are not lost as the Spanish articles "la"/"las".
  const cityWords = new Set<string>();
  const expanded = stripAccents(raw)
    .replace(/[\t\r\n]+/g, ' ')
    .split(/\s+/)
    .map((w) => {
      const exp = /^[A-Z]{2,3}$/.test(w) ? CITY_ABBREVIATIONS[w.toLowerCase()] : undefined;
      if (!exp) return w;
      for (const x of exp) cityWords.add(x);
      return exp.join(' ');
    })
    .join(' ');
  let t = expanded.toLowerCase().replace(/\s+/g, ' ').trim();
  const flags: TeamFlags = { women: WOMEN_RE.test(t), youth: YOUTH_RE.test(t), reserve: RESERVE_RE.test(t) };
  t = t
    .replace(/\([^)]*\)/g, ' ') // "(F)", e-sports player handles "(MADNESS)"
    .replace(/\bsub[\s-]?\d{2}\b|\bu[\s-]?\d{2}\b|\breserves?\b|\breserva\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flags.reserve) t = t.replace(/\s(b|ii)$/, '').trim();
  const words = t.split(' ').filter((x) => x && !STOPWORDS.has(x)).map((x) => CITY_SPELLING[x] ?? CLUB_WORD_FORMS[x] ?? x);
  // numbers only go when there are words left («Mainz 05» → «mainz»; «1860» alone stays)
  const tokens = words.some((x) => !NUMERIC.test(x)) ? words.filter((x) => !NUMERIC.test(x)) : words;
  const city = tokens.map((x) => cityWords.has(x) || (x.length <= 3 && !!expansionOf(x)?.length));
  return { raw, text: tokens.join(' '), tokens, city, flags };
}

/** Jaro-Winkler similarity in [0,1]. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (!la || !lb) return 0;
  const range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const ma = new Array<boolean>(la).fill(false);
  const mb = new Array<boolean>(lb).fill(false);
  let m = 0;
  for (let i = 0; i < la; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(lb, i + range + 1); j++) {
      if (!mb[j] && a[i] === b[j]) {
        ma[i] = mb[j] = true;
        m++;
        break;
      }
    }
  }
  if (!m) return 0;
  let t = 0;
  let k = 0;
  for (let i = 0; i < la; i++) {
    if (!ma[i]) continue;
    while (!mb[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (m / la + m / lb + (m - t / 2) / m) / 3;
  let p = 0;
  while (p < Math.min(4, la, lb) && a[p] === b[p]) p++;
  return jaro + p * 0.1 * (1 - jaro);
}

function tokenMatch(a: string, b: string, fuzzy: boolean): boolean {
  if (a === b) return true;
  if (!fuzzy) return false;
  // a prefix only counts when it is most of the word ("atleti"/"atletico" yes, "pack"/"packers" NO)
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 5 && long.startsWith(short) && short.length / long.length >= 0.7) return true;
  if (a.length >= 5 && b.length >= 5 && jaroWinkler(a, b) >= 0.92) return true;
  return false;
}

type Tok = Pick<NormName, 'tokens' | 'city'>;

/**
 * Weighted directional coverage: share of `from` tokens covered by `to` tokens. City words weigh
 * CITY_WEIGHT and only match exactly (so "angeles" never fuzzy-matches "angels"); a lowercase
 * abbreviation token ("ny") covers its expansion on the other side and vice versa.
 */
function coverage(from: Tok, to: Tok, exact = false): number {
  if (!from.tokens.length) return 0;
  const cityWord = new Set<string>();
  from.tokens.forEach((w, i) => from.city[i] && cityWord.add(w));
  to.tokens.forEach((w, i) => to.city[i] && cityWord.add(w));
  const covered = from.tokens.map((f) => to.tokens.some((t) => tokenMatch(f, t, !exact && !cityWord.has(f) && !cityWord.has(t))));
  for (const t of to.tokens) {
    const exp = expansionOf(t);
    if (exp?.length) markSequence(from.tokens, exp, covered);
  }
  from.tokens.forEach((f, i) => {
    const exp = expansionOf(f);
    if (exp?.length && exp.every((w) => to.tokens.includes(w))) covered[i] = true;
  });
  let total = 0;
  let got = 0;
  from.tokens.forEach((w, i) => {
    const weight = cityWord.has(w) || from.city[i] ? CITY_WEIGHT : 1;
    total += weight;
    if (covered[i]) got += weight;
  });
  return got / total;
}

/** Every real word of `from` (not a city word, not a 2-letter tag like «RJ», «LP») is in `to`. */
function coreCovered(from: NormName, to: NormName, exact = false): boolean {
  const cityWord = new Set([...from.tokens.filter((_, i) => from.city[i]), ...to.tokens.filter((_, i) => to.city[i])]);
  const core = from.tokens.filter((t, i) => !from.city[i] && t.length > 2);
  return core.length > 0 && core.every((f) => to.tokens.some((t) => tokenMatch(f, t, !exact && !cityWord.has(f) && !cityWord.has(t))));
}

function markSequence(tokens: string[], seq: string[], covered: boolean[]) {
  for (let i = 0; i + seq.length <= tokens.length; i++) {
    if (seq.every((w, j) => tokens[i + j] === w)) for (let j = 0; j < seq.length; j++) covered[i + j] = true;
  }
}

/**
 * Similarity between a team name from a tip (`query`) and a feed competitor name, in [0,1].
 * Query coverage dominates (tips usually give fewer words: "Yankees" vs "NY Yankees").
 * `exact`: words must match exactly, no fuzzy spelling — for PEOPLE (tennis players): «Shelton» is not «Sheldon» (2026-11-06,
 * a Ben Shelton aces pick resolved to «Felix Corwin vs. Max Sheldon»).
 */
export function teamSimilarity(query: string | NormName, candidate: string | NormName, opts: { exact?: boolean } = {}): number {
  const exact = !!opts.exact;
  const c = typeof candidate === 'string' ? normalizeName(candidate) : candidate;
  const qn = typeof query === 'string' ? normalizeName(query) : query;
  let best = 0;
  for (const alt of [qn.text, ...expandAlias(qn.text)]) {
    const q = alt === qn.text ? qn : normalizeName(alt);
    if (!q.tokens.length || !c.tokens.length) continue;
    if (q.text === c.text) return 1;
    const qc = coverage(q, c, exact);
    const cq = coverage(c, q, exact);
    let s = 0.7 * qc + 0.3 * cq;
    // one name contains the other («Olympiacos Piraeus» ⊃ «Olympiacos», «Hoffenheim» ⊂ «TSG Hoffenheim»): enough when the shorter
    // one has a distinctive word, not just «Olympique» or «Sparta»
    // (2-letter tags and city words of the shorter one may be missing on the other side: «Estudiantes LP» ⊂ «Estudiantes de La Plata»)
    const [short, full] = qc === 1 || coreCovered(q, c, exact) ? [q, c] : cq === 1 || coreCovered(c, q, exact) ? [c, q] : [undefined, undefined];
    if (short && full && short.tokens.some((t, i) => !short.city[i] && t.length >= 5 && !GENERIC_CLUB_WORDS.has(t))) s = Math.max(s, 0.86);
    if (s > best) best = s;
  }
  return best;
}

/** League/competition similarity (tip hint vs champ name). */
export function leagueSimilarity(hint: string, champName: string): number {
  return teamSimilarity(hint, champName);
}
