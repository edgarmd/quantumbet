import type { AltenarClient } from '../altenar/client.js';
import type { AEventDetails, AMarket, AOdd } from '../altenar/types.js';
import { OddStatus } from '../altenar/enums.js';
import type { IndexedEvent } from '../catalog/event-index.js';
import { teamSimilarity } from '../catalog/normalize.js';
import { EngineError } from '../engine/errors.js';
import { isTeamScoped, marketSpec, type MarketSpec } from '../markets/catalog/index.js';
import { playerFromMarketName, playerFromOddName } from '../markets/player.js';
import { normalizePeriod, TEAM_SCOPED_KINDS, type MarketKind, type Period, type Side, type SportKey } from '../model/market.js';
import type { AvailabilityReport } from '../model/result.js';
import { buildAvailability, type LastKnownLookup } from './availability.js';
import type { Orientation } from './event-resolver.js';
import { nearPlayers, selectExact, type FamilyOption, type Wanted } from './selection-resolver.js';

/** The fields of a leg (v2) / request (v1) the market resolver needs. */
export interface MarketQuery {
  sport: SportKey;
  market: { kind: MarketKind; period: Period; team?: 'home' | 'away'; player?: string };
  selection: { side?: Side; team?: string; line?: number; player?: string; value?: string };
}

export interface SelectionMatch {
  oddId: number;
  odd: AOdd;
  market: { id: number; typeId: number; name: string; sv?: string };
  side: Side;
  line?: number;
  player?: string;
  source: 'index' | 'details' | 'hint';
  warnings: string[];
  spec: MarketSpec;
  /** Every option of the market family seen while resolving (index and/or details). */
  family: FamilyOption[];
}

export interface MarketResolverOptions {
  /** Event-details cache TTL (prematch / live). Details are ~1 MB: never fetch twice for one bet. */
  detailsTtlMs?: number;
  liveDetailsTtlMs?: number;
  /** Called with every details payload fetched (odds memory). */
  onDetails?: (d: AEventDetails) => void;
  lastKnown?: LastKnownLookup;
}

const FLIP: Partial<Record<Side, Side>> = { home: 'away', away: 'home', home_or_draw: 'draw_or_away', draw_or_away: 'home_or_draw' };
const EPS = 1e-6;

/** Line embedded in an odd name: "Más de 2.5" → 2.5, "GB Packers (-4.5)" → -4.5, "Xolos (+0)" → 0. */
export function parseLine(oddName: string, kind: 'total' | 'handicap' | 'euro_handicap'): number | undefined {
  const s = oddName.replace(/\s+/g, ' ').trim();
  if (kind === 'euro_handicap') {
    const m = s.match(/\((\d+):(\d+)\)\s*$/);
    return m ? Number(m[1]) - Number(m[2]) : undefined;
  }
  if (kind === 'handicap') {
    const m = s.match(/\(([+-]?\d+(?:[.,]\d+)?)\)\s*$/);
    return m ? Number(m[1]!.replace(',', '.')) : undefined;
  }
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*$/);
  return m ? Number(m[1]!.replace(',', '.')) : undefined;
}

/**
 * Resolves (kind, period, side, line, player, value) to one oddId on a resolved event.
 *
 *   1. family from the warm index (main lines of header markets) → exact selection?
 *   2. family from GetEventDetails (all lines, all markets; cached) → exact selection?
 *   3. otherwise a typed error carrying an AvailabilityReport (what IS offered). Never a substitute.
 */
export class MarketResolver {
  private readonly details = new Map<number, { at: number; p: Promise<AEventDetails> }>();
  private readonly opts: Required<Pick<MarketResolverOptions, 'detailsTtlMs' | 'liveDetailsTtlMs'>> & MarketResolverOptions;

  constructor(private readonly client: AltenarClient, opts: MarketResolverOptions = {}) {
    this.opts = { detailsTtlMs: 3000, liveDetailsTtlMs: 1000, ...opts };
  }

  /** Event details with TTL cache and in-flight de-duplication. */
  eventDetails(ev: Pick<IndexedEvent, 'id' | 'isLive'>): Promise<AEventDetails> {
    const ttl = ev.isLive ? this.opts.liveDetailsTtlMs : this.opts.detailsTtlMs;
    const hit = this.details.get(ev.id);
    const now = Date.now();
    if (hit && now - hit.at < ttl) return hit.p;
    const p = this.client.eventDetails(ev.id).then((d) => {
      try { this.opts.onDetails?.(d); } catch { /* observers never break resolution */ }
      return d;
    });
    p.catch(() => this.details.delete(ev.id));
    this.details.set(ev.id, { at: now, p });
    if (this.details.size > 200) for (const [k, v] of this.details) if (now - v.at > 60_000) this.details.delete(k);
    return p;
  }

  /**
   * Effective side and team. A team name that clearly points to one side wins (home/away, double
   * chance "team or draw", team-scoped markets); otherwise the tip's frame is mapped onto the event.
   */
  effectiveSide(q: MarketQuery, ev: IndexedEvent, orientation: Orientation): { side?: Side; team?: 'home' | 'away'; warnings: string[] } {
    const warnings: string[] = [];
    let side = q.selection.side;
    let team = q.market.team;
    const named = q.selection.team;
    let which: 'home' | 'away' | undefined;
    if (named) {
      const sh = teamSimilarity(named, ev.home.norm);
      const sa = teamSimilarity(named, ev.away.norm);
      which = sh - sa > 0.15 ? 'home' : sa - sh > 0.15 ? 'away' : undefined;
    }
    const teamSide = side === 'home' || side === 'away' || side === 'home_or_draw' || side === 'draw_or_away' || TEAM_SCOPED_KINDS.has(q.market.kind);
    if (named && teamSide && !which) {
      // the selection names a team that is clearly neither side: never fall back to a default side
      throw new EngineError('TEAM_NOT_IN_EVENT', `team "${named}" matches neither "${ev.home.name}" nor "${ev.away.name}"`, { retryable: false, details: { team: named } });
    }
    if (which) {
      let want = side;
      if (side === 'home' || side === 'away') want = which;
      else if (side === 'home_or_draw' || side === 'draw_or_away') want = which === 'home' ? 'home_or_draw' : 'draw_or_away';
      if (want !== side) warnings.push(`side corrected ${side}→${want} from team "${named}"`);
      side = want;
      // market.team is expressed in the tip's frame; the named team is authoritative
      if (TEAM_SCOPED_KINDS.has(q.market.kind)) team = which;
      return { side, team, warnings };
    }
    if (orientation === 'swapped') {
      const f = side ? FLIP[side] : undefined;
      if (f) {
        warnings.push(`tip orientation swapped: side ${side}→${f}`);
        side = f;
      }
      if (team) team = team === 'home' ? 'away' : 'home';
    }
    return { side, team, warnings };
  }

  spec(q: MarketQuery, team?: 'home' | 'away'): MarketSpec {
    const period = normalizePeriod(q.market.period);
    const spec = marketSpec(q.sport, q.market.kind, period, team) ?? (team ? undefined : undefined);
    if (spec) return spec;
    const why = isTeamScoped(q.sport, q.market.kind, period) && !team ? ` (${q.market.kind} needs market.team or selection.team)` : '';
    throw new EngineError('MARKET_NOT_SUPPORTED', `${q.sport}/${q.market.kind}/${period} not in catalog${why}`, { retryable: false });
  }

  async resolve(q: MarketQuery, ev: IndexedEvent, orientation: Orientation): Promise<SelectionMatch> {
    const { side, team, warnings } = this.effectiveSide(q, ev, orientation);
    const spec = this.spec(q, TEAM_SCOPED_KINDS.has(q.market.kind) ? team : undefined);
    const player = q.selection.player ?? q.market.player;
    const milestone = spec.player && q.selection.value && /^\d+\s*\+$/.test(q.selection.value.trim()) ? q.selection.value.trim() : undefined;
    let effSide: Side | undefined = side;
    if (spec.kind === 'goalscorer' && !effSide) effSide = 'anytime';
    if (!spec.value && !milestone && !effSide) throw new EngineError('SELECTION_NOT_FOUND', `selection side missing for ${q.market.kind}`, { retryable: false });
    if (effSide && !spec.value && !milestone && !spec.sides[effSide]) throw new EngineError('SELECTION_NOT_FOUND', `side "${effSide}" not valid for ${q.market.kind}`, { retryable: false });

    const euroPair = spec.line === 'euro_handicap' && q.selection.value && /^\d+:\d+$/.test(q.selection.value) ? q.selection.value : undefined;
    const want: Wanted = { side: effSide, line: euroPair ? undefined : q.selection.line, player, milestone, pair: euroPair, values: spec.value ? valueCandidates(spec, q, ev, orientation === 'swapped') : undefined };
    const period = normalizePeriod(q.market.period);

    // 1) index — header markets with their main line (not for player/value markets: never listed)
    let fromIndex: FamilyOption[] = [];
    if (!spec.player && !spec.value && !milestone) {
      fromIndex = familyFromList(ev.markets, ev.odds, spec, ev);
      const hit = selectExact(fromIndex, spec, want);
      if (hit) return this.match(hit, spec, effSide, q, player, 'index', warnings, fromIndex);
    }

    // 2) event details (alternative lines, non-header markets, players)
    const d = await this.eventDetails(ev);
    const fromDetails = familyFromDetails(d, spec, ev, !!milestone);
    const hit = selectExact(fromDetails, spec, want);
    if (hit) return this.match(hit, spec, effSide, q, player, 'details', warnings, [...fromIndex, ...fromDetails]);
    // «20+ puntos» = más de 19.5: si no hay mercado de hitos (la NBA en Playdoit no los publica con los ids de la WNBA), se busca
    // como más/menos en las escaleras «Más De X.5» del jugador (2026-11-09: 22 picks «N+» de NBA, 0 encontrados en un mes)
    if (milestone && spec.sides.over) {
      const n = Number(milestone.replace(/\D/g, ''));
      const fromOu = familyFromDetails(d, spec, ev, false);
      const h2 = n > 0 ? selectExact(fromOu, spec, { side: 'over', line: n - 0.5, player }) : undefined;
      if (h2) return this.match(h2, spec, 'over', q, player, 'details', warnings, fromOu);
    }

    // 2b) hándicap asiático −N.5 que la casa no tiene = hándicap europeo con N−0.5 goles de ventaja al rival: la MISMA apuesta
    // («Leganés −1.5» = ganar por 2+ = «Leganes (1:0)» en «Hándicap 1x2», 2026-11-09). Solo el lado negativo: el positivo sería
    // «gana o empata» el europeo, que no es una sola selección.
    const asian = q.sport === 'soccer' && q.market.kind === 'handicap' && !q.market.team && q.selection.line !== undefined && q.selection.line < 0 && Math.abs((q.selection.line * 2) % 2) === 1;
    if (asian && (effSide === 'home' || effSide === 'away') && !(q as { euroFallback?: boolean }).euroFallback) {
      const k = -q.selection.line! - 0.5;
      const pair = effSide === 'home' ? `0:${k}` : `${k}:0`;
      const named = (effSide === 'home' ? ev.home : ev.away).name;
      const eq = { ...q, euroFallback: true, market: { ...q.market, kind: 'euro_handicap' as const }, selection: { side: effSide, team: named, value: pair } } as MarketQuery;
      const m = await this.resolve(eq, ev, 'direct').catch(() => undefined);
      if (m) return { ...m, warnings: [...m.warnings, `hándicap asiático ${q.selection.line} no ofrecido: es la misma apuesta en hándicap europeo (${pair})`] };
    }

    // 3) not offered → typed error + availability report
    const all = fromDetails.length ? fromDetails : fromIndex;
    const requested = { kind: q.market.kind, period, side: effSide, line: q.selection.line, player, value: q.selection.value ?? milestone, team: q.selection.team };
    const typeIds = [...spec.typeIds, ...(spec.milestoneTypeIds ?? [])];
    const report = (reason: AvailabilityReport['reason']) =>
      buildAvailability({ event: { id: ev.id, name: ev.name }, requested, reason, options: all, typeIds, oddTypeIds: effSide && !milestone ? spec.sides[effSide] : undefined, lastKnown: this.opts.lastKnown });
    if (!all.length) {
      throw new EngineError('MARKET_NOT_FOUND', `${q.market.kind}/${period} not offered for "${ev.name}"`, { details: { typeIds, availability: report('MARKET_NOT_OFFERED') } });
    }
    if (player && spec.player && !all.some((o) => o.player && selectExact([o], spec, { player, milestone: o.milestone ? o.label : undefined, side: o.side, line: o.line }))) {
      throw new EngineError('SELECTION_NOT_FOUND', `player "${player}" not found in ${q.market.kind}`, { details: { near: nearPlayers(all, player), availability: report('PLAYER_NOT_FOUND') } });
    }
    const lines = [...new Set(all.filter((o) => !effSide || o.side === effSide).map((o) => o.line).filter((x): x is number => x !== undefined))].sort((a, b) => a - b);
    if ((spec.line || spec.player) && q.selection.line !== undefined) {
      throw new EngineError('LINE_NOT_FOUND', `line ${q.selection.line} not offered for ${q.market.kind} (${effSide ?? ''})`, { details: { available: lines, availability: report('LINE_NOT_OFFERED') } });
    }
    throw new EngineError('SELECTION_NOT_FOUND', `selection ${effSide ?? q.selection.value ?? ''} not found in ${q.market.kind}`, { details: { availability: report('SELECTION_NOT_OFFERED') } });
  }

  private match(o: FamilyOption, spec: MarketSpec, side: Side | undefined, q: MarketQuery, player: string | undefined, source: 'index' | 'details', warnings: string[], family: FamilyOption[]): SelectionMatch {
    return { oddId: o.oddId, odd: o.odd, market: o.market, side: (o.side ?? side ?? 'yes') as Side, line: o.line ?? q.selection.line, player: o.player ?? player, source, warnings, spec, family };
  }
}

// ── family extraction ──────────────────────────────────────────────────────────

function sideOf(spec: MarketSpec, oddTypeId: number): Side | undefined {
  for (const [s, ids] of Object.entries(spec.sides) as Array<[Side, number[]]>) if (ids.includes(oddTypeId)) return s;
  return undefined;
}

/** Line of an odd from its name, or from the market's special value ("sv") as fallback. */
function lineOf(spec: MarketSpec, odd: AOdd, market: { sv?: string }, side: Side | undefined): number | undefined {
  const kind = spec.line ?? (spec.player ? 'total' : undefined);
  if (!kind) return undefined;
  const parsed = parseLine(odd.name, kind);
  if (parsed !== undefined) return kind === 'euro_handicap' && side === 'away' ? -parsed : parsed;
  if (market.sv === undefined || market.sv === null) return undefined;
  // sv can be composite: "7.5|1" (quarter totals: line|period), "1|12.5" (tennis set totals: set|line)
  const parts = String(market.sv).split('|').map(Number).filter((x) => !Number.isNaN(x));
  if (!parts.length) return undefined;
  const v = parts.length > 1 ? (spec.sport === 'tennis' ? parts[parts.length - 1]! : parts[0]!) : parts[0]!;
  // handicap sv refers to the home side
  if (kind === 'handicap') return side === 'away' ? -v : v;
  return v;
}

function option(spec: MarketSpec, odd: AOdd, market: { id: number; typeId: number; name: string; sv?: string }, milestone: boolean, childName?: string): FamilyOption | undefined {
  const side = milestone || spec.value ? undefined : sideOf(spec, odd.typeId);
  if (!milestone && !spec.value && !side) return undefined;
  let player: string | undefined;
  // player child markets carry the player in `childName`; the names are the fallback
  if (spec.player) player = childName?.trim() || (spec.player === 'odd' && !milestone ? playerFromOddName(odd.name)?.player : playerFromMarketName(market.name)?.player);
  if (spec.player && !player) return undefined;
  return {
    oddId: odd.id,
    odd,
    market,
    side,
    line: milestone ? undefined : lineOf(spec, odd, market, side),
    player,
    label: odd.name.replace(/\s+/g, ' ').trim(),
    open: odd.oddStatus === OddStatus.Open,
    milestone: milestone || undefined,
  };
}

const typeMatches = (spec: MarketSpec, mk: { typeId: number; name: string }, milestone: boolean) =>
  (milestone ? spec.milestoneTypeIds ?? [] : spec.typeIds).includes(mk.typeId) && (!spec.namePattern || spec.namePattern.test(mk.name));

export function familyFromList(markets: AMarket[], odds: Map<number, AOdd>, spec: MarketSpec, _ev?: IndexedEvent): FamilyOption[] {
  const out: FamilyOption[] = [];
  for (const typeId of spec.typeIds) {
    for (const mk of markets) {
      if (mk.typeId !== typeId || !typeMatches(spec, mk, false)) continue;
      for (const oid of mk.oddIds) {
        const o = odds.get(oid);
        const opt = o && option(spec, o, { id: mk.id, typeId: mk.typeId, name: mk.name, sv: mk.sv }, false);
        if (opt) out.push(opt);
      }
    }
  }
  return out;
}

export function familyFromDetails(d: AEventDetails, spec: MarketSpec, _ev?: IndexedEvent, milestone = false): FamilyOption[] {
  const odds = new Map(d.odds.map((o) => [o.id, o]));
  const out: FamilyOption[] = [];
  for (const mk of [...d.markets, ...(d.childMarkets ?? [])]) {
    if (!typeMatches(spec, mk, milestone)) continue;
    const ids = (mk.desktopOddIds ?? []).flatMap((r) => (Array.isArray(r) ? r : [r]));
    for (const oid of ids) {
      const o = odds.get(oid);
      const opt = o && option(spec, o, { id: mk.id, typeId: mk.typeId, name: mk.name, sv: mk.sv }, milestone, mk.childName);
      if (opt) out.push(opt);
    }
  }
  return out;
}

// ── value markets ────────────────────────────────────────────────────────────

const YES = ['sí', 'si', 'yes'];

/**
 * Expected Playdoit odd names for a value selection, built from the event's team names:
 *   score "2-1" → "2:1" · ht_ft "home/draw" → "Xolos/Empate" · result_btts "away&yes" → "Atlas y sí"
 *   total_btts "over&yes" + line 2.5 → "Más de 2.5 y sí" · result_total "home&under" + 21.5 → "Mertens y menos de 21.5"
 * The raw value is always accepted too (tips sometimes copy Playdoit's wording).
 */
export function valueCandidates(spec: MarketSpec, q: MarketQuery, ev: Pick<IndexedEvent, 'home' | 'away'>, swapped = false): string[] {
  const v = (q.selection.value ?? '').trim();
  // slots ("home", "away") and scores are in the TIP's frame: when the tip lists the teams the other
  // way round than the feed, home↔away swap and "2-1" becomes "1:2"
  const slot = (t: string) => (!swapped ? t : t === 'home' ? 'away' : t === 'away' ? 'home' : t === '1' ? '2' : t === '2' ? '1' : t);
  const hasSlots = /\b(home|away|draw|1|2|x)\b/i.test(v);
  // the raw text is accepted only when it cannot be a slot/score in the wrong frame
  const out = new Set<string>(spec.value === 'score' || hasSlots ? [] : [v]);
  const team = (t0: string) => { const t = slot(t0); return t === 'home' || t === '1' ? ev.home.name : t === 'away' || t === '2' ? ev.away.name : t === 'draw' || t === 'x' ? 'Empate' : t; };
  const ou = (t: string, line?: number) => (t === 'over' ? `Más de ${line}` : t === 'under' ? `Menos de ${line}` : t);
  const yn = (t: string) => (t === 'yes' ? 'sí' : t === 'no' ? 'no' : t);
  const parts = v.toLowerCase().split(/\s*[&/]\s*|\s+y\s+/);
  switch (spec.value) {
    case 'score': {
      const m = v.match(/^(\d+)\s*[-:]\s*(\d+)$/);
      if (m) out.add(swapped ? `${m[2]}:${m[1]}` : `${m[1]}:${m[2]}`);
      break;
    }
    case 'ht_ft':
      if (parts.length === 2) out.add(`${team(parts[0]!)}/${team(parts[1]!)}`);
      break;
    case 'result_btts':
      if (parts.length === 2) out.add(`${team(parts[0]!)} y ${yn(parts[1]!)}`);
      break;
    case 'total_btts':
      if (parts.length === 2) out.add(`${ou(parts[0]!, q.selection.line)} y ${yn(parts[1]!)}`);
      break;
    case 'result_total':
      if (parts.length === 2) out.add(`${team(parts[0]!)} y ${ou(parts[1]!, q.selection.line).toLowerCase()}`);
      break;
  }
  if (YES.includes(v.toLowerCase())) out.add('Sí');
  return [...out].filter(Boolean);
}

/** For callers that only need to know whether a line matches (kept for compatibility). */
export const sameLine = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) < EPS;
