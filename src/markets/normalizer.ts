/**
 * Market normalization: tipster wording → canonical leg, by levels (precision first).
 *
 *   1 hint (oddId/eventId from the source)        → trusted, checked later against the snapshot
 *   2 structured fields (API / LLM suggestion)      → accepted when the text supports them
 *   3 text normalization + 4 grammar / VALIDATED aliases
 *   5 fuzzy (only suggests an alias; never prepares a bet on its own)
 *   6 unrecognized → reported, phrase recorded as "unknown"
 *
 * Disagreement between the LLM and the deterministic reading always means human review.
 */
import { GENERIC_CLUB_WORDS, jaroWinkler, normalizeName, teamSimilarity } from '../catalog/normalize.js';
import { legIssues, LegSchema, type Leg, type NormalizationSource } from '../model/bet.js';
import { normalizePeriod, TEAM_SCOPED_KINDS, type MarketKind, type Period, type Side, type SportKey } from '../model/market.js';
import type { AliasStore } from '../store/aliases.js';
import { marketSeed, type MarketTarget } from './dictionary.js';
import { parseMarketText, type RuleResult } from './rules.js';
import { phraseKey } from './text.js';

/** Totales de una estadística concreta (no goles): el texto manda sobre un alias genérico «total». */
const STAT_TOTALS = new Set<MarketKind>(['corners_total', 'cards_total', 'team_corners', 'team_cards', 'shots_on_target_total', 'team_shots_on_target', 'shots_total', 'team_shots']);
/** Mercados que nunca llevan línea (ganador, 1X2, doble oportunidad…). */
const NO_LINE = new Set<MarketKind>(['moneyline', 'match_result', 'double_chance', 'draw_no_bet', 'btts', 'odd_even', 'clean_sheet', 'win_to_nil', 'wins_a_set', 'correct_score', 'ht_ft', 'goalscorer']);
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export interface Suggested {
  kind?: MarketKind;
  period?: Period;
  side?: Side;
  team?: string;
  marketTeam?: 'home' | 'away';
  player?: string;
  value?: string;
  line?: number;
}

export interface RawLeg {
  sport: SportKey;
  league?: string;
  event?: { home?: string; away?: string; participants?: string[]; startTime?: string; live?: boolean };
  eventText?: string;
  marketText?: string;
  selectionText?: string;
  line?: number;
  odds?: { format: 'american' | 'decimal'; value: number };
  oddsText?: string;
  suggested?: Suggested;
  hints?: { eventId?: number; oddId?: number; champId?: number };
}

export type NormalizeStatus = 'OK' | 'REVIEW' | 'UNRECOGNIZED';

export interface NormalizeResult {
  status: NormalizeStatus;
  leg?: Leg;
  source?: NormalizationSource;
  confidence: number;
  /** Why a human should look at it (REVIEW) or what was inferred. */
  notes: string[];
  /** Shown with the bet (e.g. market understood only by the LLM). */
  warnings: string[];
  rules?: RuleResult;
}

/** moneyline and match_result select the same odd for a team side (soccer typeId 1). */
function sameMarket(a: MarketKind, b: MarketKind, side?: Side): boolean {
  if (a === b) return true;
  const pair = new Set([a, b]);
  if (pair.has('moneyline') && pair.has('match_result') && side !== 'draw') return true;
  if (pair.has('total') && pair.has('corners_total')) return false;
  return false;
}

export class MarketNormalizer {
  private readonly seedIndex: Map<string, MarketTarget>;

  constructor(private readonly aliases?: AliasStore) {
    this.seedIndex = new Map(marketSeed().map((s) => [`${s.sport}|${phraseKey(s.phrase)}`, s.target]));
  }

  private aliasFor(sport: SportKey, phrase: string | undefined): { target: MarketTarget; id?: number } | undefined {
    if (!phrase?.trim()) return undefined;
    if (this.aliases) {
      const a = this.aliases.lookup('market', sport, phrase);
      if (a) return { target: a.target as unknown as MarketTarget, id: a.id };
      return undefined;
    }
    const k = phraseKey(phrase);
    const t = this.seedIndex.get(`${sport}|${k}`) ?? this.seedIndex.get(`*|${k}`);
    return t ? { target: t } : undefined;
  }

  private fuzzyAlias(sport: SportKey, phrase: string | undefined): { target: MarketTarget; phrase: string; score: number } | undefined {
    const k = phrase ? phraseKey(phrase) : '';
    if (k.length < 5) return undefined;
    let best: { target: MarketTarget; phrase: string; score: number } | undefined;
    const entries = this.aliases ? this.aliases.validated('market').map((r) => [`${r.sport}|${r.phrase_norm}`, r.target as unknown as MarketTarget] as const) : [...this.seedIndex.entries()];
    for (const [key, target] of entries) {
      const [sp, ph] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
      if (sp !== '*' && sp !== sport) continue;
      if (ph.length < 5) continue;
      const s = jaroWinkler(k, ph);
      if (s >= 0.93 && (!best || s > best.score)) best = { target, phrase: ph, score: s };
    }
    return best;
  }

  normalize(raw: RawLeg, ctx: { betId?: string } = {}): NormalizeResult {
    const notes: string[] = [];
    const warnings: string[] = [];
    const sug = raw.suggested ?? {};
    const event = raw.event ?? {};
    const base = { sport: raw.sport, league: raw.league, event, odds: raw.odds, hints: raw.hints, raw: { event: raw.eventText, market: raw.marketText, selection: raw.selectionText, odds: raw.oddsText } };

    // 1) hint
    if (raw.hints?.oddId && sug.kind) {
      return this.finish(raw, { ...base, market: { kind: sug.kind, period: sug.period ?? 'full_game', team: sug.marketTeam, player: sug.player }, selection: { side: sug.side, team: sug.team, line: sug.line ?? raw.line, player: sug.player, value: sug.value } }, 'hint', 1, notes, warnings);
    }

    const text = [raw.marketText, raw.selectionText].filter(Boolean).join(' · ');
    const rctx = { sport: raw.sport, home: event.home, away: event.away, participants: event.participants };
    const r = parseMarketText(text, rctx);
    notes.push(...r.notes);
    // el texto nombra un mercado que no existe («ambos equipos anotarán 90 puntos» en básquet): ni alias ni IA lo convierten en otro
    if (r.unsupportedMarket) return { status: 'REVIEW', confidence: 0, notes: [...notes, `mercado no soportado: «${text}»`], warnings, rules: r };

    // 4) validated alias on the market phrase overrides the grammar's market kind
    const alias = this.aliasFor(raw.sport, raw.marketText);
    let kind: MarketKind | undefined = alias?.target.kind ?? r.kind;
    let period: Period | undefined = alias?.target.period ?? r.period;
    // in soccer "tiempo regular" is the full-game market itself (90 min + added time)
    if (raw.sport === 'soccer' && period === 'regulation') period = undefined;
    let source: NormalizationSource | undefined = alias ? 'alias' : r.kind ? 'rule' : undefined;
    let confidence = alias ? 1 : r.confidence;
    let review = false;
    let lineOverride: number | undefined;
    // «Hándicap 3 Formas: Estudiantes +2»: the 3-way phrase decides; the grammar only sees a signed number (a plain handicap)
    const euroByPhrase = alias?.target.kind === 'euro_handicap' && r.kind === 'handicap';
    // «TOTAL - MÁS DE 4.5 (TARJETAS AMARILLAS)»: el alias genérico «total» no le gana a la estadística que dice el texto
    if (alias?.target.kind === 'total' && r.kind && STAT_TOTALS.has(r.kind)) { kind = r.kind; period = r.period ?? period; source = 'rule'; }
    if (alias && r.kind && !euroByPhrase && kind !== r.kind && !sameMarket(alias.target.kind, r.kind, r.side)) {
      // a validated alias says one market, the wording of the selection another: a human decides
      review = true;
      notes.push(`alias "${raw.marketText}" → ${alias.target.kind} but the selection reads as ${r.kind}`);
    }
    if (r.unsupportedPeriod) review = true;
    if (r.notes.some((n) => n.startsWith('several player stats'))) review = true;

    // the text only said «Tiros al Arco» but the AI put the team on it: the team version of the market, for that team
    // (goles: solo si la IA dice team_total; córners/tarjetas/remates: también si la IA nombra al equipo, como en
    // «Más de +1.5: OFI Crete Total de Tarjetas» partido en market_text «Total de Tarjetas» + team «OFI Crete»)
    const TEAM_VARIANT: Partial<Record<MarketKind, MarketKind>> = { total: 'team_total', shots_on_target_total: 'team_shots_on_target', shots_total: 'team_shots', corners_total: 'team_corners', cards_total: 'team_cards' };
    const variant = kind ? TEAM_VARIANT[kind] : undefined;
    let adoptedVariant = false;
    // el equipo: el que dio la IA, o el único de los dos que el mercado nombra («Club Brugge KV - Goles totales Más/Menos»)
    const marketWords = fold(`${raw.marketText ?? ''} ${raw.selectionText ?? ''}`);
    const keyWord = (n: string) => normalizeName(n).tokens.find((t) => t.length >= 4 && !GENERIC_CLUB_WORDS.has(t));
    const namedInMarket = [event.home, event.away].filter((n): n is string => !!n && !!keyWord(n) && new RegExp(`\\b${keyWord(n)}\\b`).test(marketWords));
    const owner = sug.team ?? (namedInMarket.length === 1 ? namedInMarket[0] : undefined);
    if (kind && variant && owner && !alias?.target.team && (sug.kind === variant || (sug.kind === kind && kind !== 'total' && !!sug.team))) {
      const slot = [['home', event.home], ['away', event.away]].find(([, n]) => n && teamSimilarity(owner, n) >= 0.8)?.[0] as 'home' | 'away' | undefined;
      if (slot) {
        kind = variant;
        adoptedVariant = true;
        r.marketTeam = slot;
        r.team ??= owner;
        notes.push(`market of team "${owner}" (from the AI)`);
      }
    }

    // «🎯 PRONÓSTICOS +1.5 GOLES · Antalyaspor — +1.5» (Las Benditas, 2026-11-06): para la gramática un número con signo a secas
    // es hándicap, pero si el texto habla de GOLES, no dice «hándicap» y la IA leyó un total, es el total (el del partido salvo
    // que la IA diga del equipo). La línea escrita como hándicap («Hándicap · Bucks +8.5») no entra aquí.
    if (r.rule === 'handicap_signed' && !alias && (sug.kind === 'total' || sug.kind === 'team_total') && /\bgol/.test(fold(text)) && !/handicap|ventaja/.test(fold(text))) {
      kind = sug.kind;
      source = 'llm';
      r.side = sug.side ?? 'over';
      if (sug.kind === 'total') { r.team = undefined; r.teamSlot = undefined; }
      notes.push(`«+N goles» sin la palabra hándicap: total de goles (${sug.kind}), como lo leyó la IA`);
    }

    // 2) structured suggestion (LLM): must agree with the deterministic reading
    if (sug.kind) {
      if (kind) {
        if (!adoptedVariant && !sameMarket(kind, sug.kind, r.side ?? sug.side)) {
          review = true;
          notes.push(`LLM read ${sug.kind}, rules read ${kind}`);
        } else confidence = Math.max(confidence, 0.95);
        const sp = sug.period ? normalizePeriod(sug.period) : undefined;
        if (sp && period && sp !== period) { review = true; notes.push(`LLM period ${sp} ≠ ${period}`); }
        if (sp && !period && sp !== 'full_game') { review = true; notes.push(`LLM period ${sp} not in the text`); }
        const line = r.line ?? raw.line;
        // «Más de 0 goles» / «Más de 8 córners» de un «Crear apuesta» de 3 opciones (más / exactamente / menos): más de N entero
        // gana desde N+1, igual que más de N.5. La IA lo da como N.5 y es lo que se busca en la casa (la línea entera asiática casi no existe).
        const side = r.side ?? sug.side;
        // «12.0» escrito con decimal es una línea asiática entera: se queda como está
        const written = `${raw.marketText ?? ''} ${raw.selectionText ?? ''}`;
        const writtenDecimal = new RegExp(`\\b${line}[.,]0\\b`).test(written) && !/3 opciones|crear apuesta/i.test(written);
        if (!writtenDecimal && sug.line !== undefined && line !== undefined && Number.isInteger(line) && ((side === 'over' && sug.line === line + 0.5) || (side === 'under' && sug.line === line - 0.5))) {
          lineOverride = sug.line;
          notes.push(`línea entera ${line} de 3 opciones → ${sug.line}`);
        } else if (sug.line !== undefined && line !== undefined && Math.abs(sug.line - line) > 1e-9) { review = true; notes.push(`LLM line ${sug.line} ≠ ${line}`); }
        if (sug.side && r.side && sug.side !== r.side && !(kind === 'moneyline' || kind === 'match_result' || kind === 'handicap')) { review = true; notes.push(`LLM side ${sug.side} ≠ ${r.side}`); }
      } else {
        kind = sug.kind;
        period = sug.period ? normalizePeriod(sug.period) : undefined;
        source = 'llm';
        confidence = 0.8;
        warnings.push(`market "${raw.marketText ?? text}" understood only by the AI as ${sug.kind}${period && period !== 'full_game' ? '/' + period : ''} — verify`);
        this.aliases?.record({ scope: 'market', sport: raw.sport, phrase: raw.marketText || text, target: { kind: sug.kind, ...(period && period !== 'full_game' ? { period } : {}) }, status: 'suggested', source: 'llm', betId: ctx.betId });
      }
    } else if (kind && confidence <= 0.9) {
      review = true;
      notes.push(`inferred ${kind} (rule ${r.rule}) without confirmation`);
    }

    // 5) fuzzy — suggests only (also when the grammar only inferred a market from a team name
    //    while the market phrase itself was not understood)
    if (!kind || (source === 'rule' && r.confidence < 0.9 && raw.marketText && !alias && !sug.kind)) {
      const f = this.fuzzyAlias(raw.sport, raw.marketText);
      if (f) {
        this.aliases?.record({ scope: 'market', sport: raw.sport, phrase: raw.marketText!, target: { ...f.target }, status: 'suggested', source: 'fuzzy', betId: ctx.betId, note: `≈ "${f.phrase}" (${f.score.toFixed(2)})` });
        notes.push(`"${raw.marketText}" looks like "${f.phrase}" (${f.target.kind}) — needs validation`);
        kind = f.target.kind;
        period = f.target.period;
        source = 'fuzzy';
        confidence = f.score * 0.8;
        review = true;
      }
    }

    // 6) unrecognized
    if (!kind) {
      this.aliases?.record({ scope: 'market', sport: raw.sport, phrase: raw.marketText || text, status: 'unknown', source: 'resolution', betId: ctx.betId });
      return { status: 'UNRECOGNIZED', confidence: 0, notes: [...notes, `market not recognized: "${text}"`], warnings, rules: r };
    }

    const marketTeam = alias?.target.team ?? (TEAM_SCOPED_KINDS.has(kind) ? r.marketTeam ?? sug.marketTeam : undefined);
    const leg = {
      ...base,
      market: { kind, period: period ?? 'full_game', team: marketTeam, player: undefined as string | undefined },
      selection: {
        side: r.side ?? sug.side,
        team: r.team ?? sug.team,
        line: lineOverride ?? r.line ?? raw.line ?? sug.line,
        player: r.player ?? sug.player,
        value: r.value ?? sug.value,
      },
    };
    // el lado lo manda el equipo nombrado («Estudiantes de La Plata +2» es la visita aunque la IA haya puesto home)
    // sin equipo en la selección, el único de los dos que nombra el texto («Estudiantes de La Plata +2»)
    const named = leg.selection.team ?? (namedInMarket.length === 1 ? namedInMarket[0] : undefined);
    if (named && !leg.selection.team && ['handicap', 'euro_handicap', 'moneyline', 'match_result', 'draw_no_bet', 'double_chance'].includes(kind)) leg.selection.team = named;
    const sd = leg.selection.side;
    if (named && event.home && event.away && (sd === 'home' || sd === 'away' || sd === 'home_or_draw' || sd === 'draw_or_away')) {
      const sh = teamSimilarity(named, event.home);
      const sa = teamSimilarity(named, event.away);
      const which = sh - sa > 0.15 ? 'home' : sa - sh > 0.15 ? 'away' : undefined;
      const want = !which ? sd : sd === 'home' || sd === 'away' ? which : which === 'home' ? 'home_or_draw' : 'draw_or_away';
      if (want !== sd) { leg.selection.side = want; notes.push(`side ${sd}→${want} from team "${named}"`); }
    }
    // «DET Pistons - Más de 95.5 puntos · Equipo - Totales» leído como jugador «Equipo DET» (51699-2, 2026-11-09): es el total del EQUIPO
    if (leg.market.kind === 'player_points' && leg.selection.player && event.home && event.away) {
      const p = leg.selection.player;
      const sh = teamSimilarity(p.replace(/\bequipo\b/i, '').trim(), event.home);
      const sa = teamSimilarity(p.replace(/\bequipo\b/i, '').trim(), event.away);
      if (/\bequipo\b/i.test(p) || Math.max(sh, sa) >= 0.8) {
        const team = sh >= sa ? event.home : event.away;
        leg.market = { ...leg.market, kind: 'team_total', player: undefined };
        leg.selection = { ...leg.selection, player: undefined, team };
        notes.push(`«${p}» es un equipo: team_total`);
      }
    }
    // sin empate (baloncesto, americano, béisbol, tenis): «ganador» es moneyline, nunca 1X2 (51687 «DET Pistons gana», 2026-11-09)
    if (leg.market.kind === 'match_result' && ['basketball', 'american_football', 'baseball', 'tennis'].includes(raw.sport) && leg.selection.side !== 'draw') {
      leg.market.kind = 'moneyline';
      notes.push('match_result→moneyline (deporte sin empate)');
    }
    // una línea en un mercado sin línea («1X 0.5») sobra
    if (NO_LINE.has(kind)) leg.selection.line = undefined;
    if (r.player && sug.player && r.player.toLowerCase() !== sug.player.toLowerCase()) {
      // the LLM usually gets the full name right when the grammar leaves extra words
      leg.selection.player = sug.player;
      notes.push(`player "${r.player}" → "${sug.player}" (LLM)`);
    }
    return this.finish(raw, leg, source!, confidence, notes, warnings, review, r);
  }

  private finish(raw: RawLeg, candidate: unknown, source: NormalizationSource, confidence: number, notes: string[], warnings: string[], review = false, rules?: RuleResult): NormalizeResult {
    const c = candidate as Record<string, unknown> & { normalization?: unknown };
    c.normalization = { source, confidence: +confidence.toFixed(2), notes: notes.length ? notes : undefined };
    const parsed = LegSchema.safeParse(stripUndefined(c));
    if (!parsed.success) {
      return { status: 'REVIEW', confidence, notes: [...notes, ...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)], warnings, source, rules };
    }
    const issues = legIssues(parsed.data);
    if (issues.length) {
      return { status: 'REVIEW', leg: parsed.data, confidence, notes: [...notes, ...issues.map(([p, m]) => `${p.join('.')}: ${m}`)], warnings, source, rules };
    }
    void raw;
    return { status: review ? 'REVIEW' : 'OK', leg: parsed.data, source, confidence, notes, warnings, rules };
  }
}

function stripUndefined<T>(o: T): T {
  if (Array.isArray(o)) return o.map(stripUndefined) as T;
  if (o && typeof o === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = stripUndefined(v);
    return out as T;
  }
  return o;
}
