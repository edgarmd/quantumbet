import type { AltenarClient } from '../altenar/client.js';
import { SPORT_IDS } from '../altenar/enums.js';
import type { EventIndex, IndexedEvent } from '../catalog/event-index.js';
import type { IndexRefresher } from '../catalog/index-refresher.js';
import { leagueSimilarity, normalizeName, stripAccents, teamSimilarity, teamSimilarity as similarity, type TeamFlags } from '../catalog/normalize.js';

/** Sports whose «teams» are people: names are matched word for word (no fuzzy spelling). */
const INDIVIDUAL_SPORTS = new Set<string>(['tennis', 'table_tennis', 'badminton', 'darts', 'snooker', 'mma', 'boxing']);
import { EngineError } from '../engine/errors.js';
import { legTeams } from '../model/bet.js';
import type { SportKey } from '../model/market.js';

/** The fields of a leg (v2) / request (v1) needed to find its event. */
export interface EventQuery {
  sport: SportKey;
  league?: string;
  event: { home?: string; away?: string; participants?: string[]; startTime?: string; live?: boolean };
  selection: { team?: string };
  hints?: { eventId?: number; champId?: number; oddId?: number };
}
type BetRequest = EventQuery;
const mentionedTeams = (b: EventQuery) => legTeams(b);

export type Orientation = 'direct' | 'swapped' | 'single';

export interface EventCandidate {
  event: IndexedEvent;
  score: number;
  teamScore: number;
  orientation: Orientation;
  reasons: string[];
}

export interface EventMatch {
  event: IndexedEvent;
  score: number;
  orientation: Orientation;
  source: 'hint' | 'index' | 'search';
  runnerUp?: { id: number; name: string; score: number };
  warnings: string[];
}

export interface EventResolverOptions {
  minTeamScore: number;
  minSingleTeamScore: number;
  ambiguityMargin: number;
  now?: () => number;
}

/** The background index normally refreshes every 10 s – 2 min: older than this, it stopped refreshing. */
const STALE_INDEX_MS = 2 * 3600_000;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e ?? 'unknown error')).slice(0, 200);

export const DEFAULT_EVENT_RESOLVER_OPTIONS: EventResolverOptions = { minTeamScore: 0.62, minSingleTeamScore: 0.8, ambiguityMargin: 0.06 };

interface Query {
  mode: 'pair' | 'unordered' | 'single';
  a?: string;
  b?: string;
  single?: string;
  /** Slot the tip gave the single team ("event.home: Marlins"): lets the market resolver keep the tip's frame. */
  singleSlot?: 'home' | 'away';
  flags: TeamFlags;
}

export interface PickContext {
  startMs?: number;
  /** The tip carries orientation (home/away given): prefer fixtures in the same orientation. */
  oriented: boolean;
  /** Only ONE team was named («Philadelphia handicap +8.5»): its fixtures are its schedule, not an ambiguity. */
  single?: boolean;
}

function buildQuery(bet: BetRequest): Query {
  // Flags per team name: patterns like a trailing " B" (reserve team) are end-anchored and would be
  // lost on a concatenated string.
  const names = mentionedTeams(bet).map((t) => normalizeName(t));
  const league = bet.league ?? '';
  const flags = {
    women: names.some((n) => n.flags.women) || /femenil|women|mujeres|\(f\)/i.test(league),
    youth: names.some((n) => n.flags.youth) || /\bsub[\s-]?\d{2}|\bu[\s-]?\d{2}\b|juvenil|youth/i.test(league),
    reserve: names.some((n) => n.flags.reserve) || /reserv/i.test(league),
  };
  if (bet.event.home && bet.event.away) return { mode: 'pair', a: bet.event.home, b: bet.event.away, flags };
  const parts = bet.event.participants ?? [];
  if (parts.length === 2) return { mode: 'unordered', a: parts[0], b: parts[1], flags };
  if (parts[0]) return { mode: 'single', single: parts[0], flags };
  if (bet.event.home) return { mode: 'single', single: bet.event.home, singleSlot: 'home', flags };
  if (bet.event.away) return { mode: 'single', single: bet.event.away, singleSlot: 'away', flags };
  return { mode: 'single', single: bet.selection.team, flags };
}

/**
 * Resolves the tip's teams to one Playdoit event. Works on the warm in-memory index first; falls back
 * to SearchEvents (accent variants, per team) and then indexes the discovered leagues so that the
 * match is always made on full list data (authoritative home/away and main markets).
 */
export class EventResolver {
  private readonly opts: EventResolverOptions;

  constructor(
    private readonly index: EventIndex,
    private readonly client: AltenarClient,
    private readonly refresher?: Pick<IndexRefresher, 'ingestChamp'>,
    opts: Partial<EventResolverOptions> = {},
  ) {
    this.opts = { ...DEFAULT_EVENT_RESOLVER_OPTIONS, ...opts };
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  /** Pure scoring over the current index. Sorted best first. */
  candidates(bet: BetRequest): EventCandidate[] {
    const sportId = SPORT_IDS[bet.sport];
    const q = buildQuery(bet);
    const out: EventCandidate[] = [];
    const now = this.now();
    const tStart = bet.event.startTime ? Date.parse(bet.event.startTime) : undefined;
    // people, not clubs: a surname one letter off is somebody else («Shelton» ≠ «Sheldon»)
    const exact = INDIVIDUAL_SPORTS.has(bet.sport);
    const teamSimilarity = (a: Parameters<typeof similarity>[0], b: Parameters<typeof similarity>[1]) => similarity(a, b, { exact });

    for (const ev of this.index.bySport(sportId)) {
      if (ev.isEsport) continue;
      if (!ev.isLive && ev.startMs < now - 4 * 3600_000) continue; // long started and not live → finished
      const reasons: string[] = [];
      let teamScore: number;
      let orientation: Orientation;
      let minTeam: number;

      if (q.mode === 'single') {
        const sh = teamSimilarity(q.single!, ev.home.norm);
        const sa = teamSimilarity(q.single!, ev.away.norm);
        teamScore = Math.max(sh, sa);
        minTeam = teamScore;
        const matchedSlot = sh >= sa ? 'home' : 'away';
        orientation = q.singleSlot ? (q.singleSlot === matchedSlot ? 'direct' : 'swapped') : 'single';
        if (teamScore < this.opts.minSingleTeamScore) continue;
      } else {
        const dh = teamSimilarity(q.a!, ev.home.norm);
        const da = teamSimilarity(q.b!, ev.away.norm);
        const sh = teamSimilarity(q.a!, ev.away.norm);
        const sa = teamSimilarity(q.b!, ev.home.norm);
        const direct = (dh + da) / 2;
        const swapped = (sh + sa) / 2 - (q.mode === 'pair' ? 0.03 : 0);
        if (direct >= swapped) {
          teamScore = direct;
          minTeam = Math.min(dh, da);
          orientation = 'direct';
        } else {
          teamScore = swapped;
          minTeam = Math.min(sh, sa);
          orientation = 'swapped';
        }
        // an unordered participants list carries no home/away information: never flip sides from it
        if (q.mode === 'unordered') orientation = 'single';
        if (minTeam < this.opts.minTeamScore) continue;
      }

      let score = teamScore;
      for (const f of ['women', 'youth', 'reserve'] as const) {
        if (ev.flags[f] && !q.flags[f]) { score -= 0.4; reasons.push(`-${f}`); }
        if (!ev.flags[f] && q.flags[f]) { score -= 0.3; reasons.push(`missing ${f}`); }
      }
      if (bet.league) {
        const ls = Math.max(leagueSimilarity(bet.league, ev.champName), leagueSimilarity(bet.league, `${ev.catName} ${ev.champName}`));
        if (ls >= 0.6) { score += 0.08 * ls; reasons.push(`league ${ls.toFixed(2)}`); }
        // the tip named a different competition (e.g. NFL vs NCAAF): strong evidence against this fixture
        else if (ls < 0.3) { score -= 0.2; reasons.push('league mismatch'); }
      }
      if (bet.hints?.champId && bet.hints.champId === ev.champId) { score += 0.1; reasons.push('champ hint'); }
      if (tStart !== undefined) {
        const dh = Math.abs(ev.startMs - tStart) / 3600_000;
        if (dh > 36) continue;
        score += 0.04 * (1 - dh / 36);
        reasons.push(`Δt ${dh.toFixed(1)}h`);
      } else if (ev.isLive || ev.startMs - now < 48 * 3600_000) {
        score += 0.02;
      }
      if (bet.event.live === true && !ev.isLive) { score -= 0.08; reasons.push('not live'); }
      if (bet.event.live === false && ev.isLive) { score -= 0.03; reasons.push('is live'); }
      out.push({ event: ev, score, teamScore, orientation, reasons });
    }
    return out.sort((x, y) => y.score - x.score || x.event.startMs - y.event.startMs);
  }

  pickContext(bet: BetRequest): PickContext {
    const q = buildQuery(bet);
    return { startMs: bet.event.startTime ? Date.parse(bet.event.startTime) : undefined, oriented: q.mode === 'pair' || !!q.singleSlot, single: q.mode === 'single' };
  }

  /**
   * Pick from candidates or throw EVENT_AMBIGUOUS. Returns undefined when there is none.
   * Several fixtures of the SAME two teams within the ambiguity margin (series, double-headers,
   * home-and-away legs) are disambiguated by: closest start time (if given) → same orientation as the
   * tip (if it has one) → earliest. Different fixtures within the margin are ambiguous.
   */
  pick(cands: EventCandidate[], ctx: PickContext = { oriented: false }): { best: EventCandidate; runnerUp?: EventCandidate; warnings: string[] } | undefined {
    const valid = cands.filter((c) => c.score >= 0.5);
    const best = valid[0];
    if (!best) return undefined;
    const warnings: string[] = [];
    const close = valid.filter((c) => c.event.id !== best.event.id && best.score - c.score < this.opts.ambiguityMargin);
    if (!close.length) return { best, runnerUp: valid.find((c) => c.event.id !== best.event.id), warnings };
    const teams = new Set([best.event.home.id, best.event.away.id]);
    const sameTeams = (c: EventCandidate) => teams.has(c.event.home.id) && teams.has(c.event.away.id);
    const other = close.find((c) => !sameTeams(c));
    // un solo equipo nombrado y todos los candidatos lo tienen: es su calendario → el que se juega ahora, o el próximo
    if (other && ctx.single) {
      const shared = [best.event.home.id, best.event.away.id].filter((id) => close.every((c) => c.event.home.id === id || c.event.away.id === id));
      const all = [best, ...close].sort((a, b) => a.event.startMs - b.event.startMs);
      const live = all.filter((c) => c.event.isLive);
      const now = this.opts.now?.() ?? Date.now();
      // sin adivinar: solo el partido que se juega AHORA, o el de las próximas 12 h cuando el siguiente es ≥2 días después
      const soon = all[0]!.event.startMs - now < 12 * 3600_000 && all[0]!.event.startMs > now - 3 * 3600_000 && (all[1]?.event.startMs ?? Infinity) - all[0]!.event.startMs >= 48 * 3600_000;
      const chosen = live.length === 1 ? live[0] : soon ? all[0] : undefined;
      if (shared.length === 1 && chosen) {
        warnings.push(`un solo equipo nombrado: tomé su partido ${chosen.event.isLive ? 'en vivo' : 'de hoy'} (${chosen.event.name})`);
        return { best: chosen, runnerUp: all.find((c) => c !== chosen), warnings };
      }
    }
    if (other) {
      throw new EngineError('EVENT_AMBIGUOUS', `ambiguous event: "${best.event.name}" vs "${other.event.name}"`, {
        details: [best, other].map((c) => ({ id: c.event.id, name: c.event.name, league: c.event.champName, start: new Date(c.event.startMs).toISOString(), score: +c.score.toFixed(3), reasons: c.reasons })),
      });
    }
    let group = [best, ...close];
    let rule = 'earliest';
    if (ctx.startMs !== undefined) {
      group.sort((a, b) => Math.abs(a.event.startMs - ctx.startMs!) - Math.abs(b.event.startMs - ctx.startMs!));
      rule = 'closest start time';
    } else {
      if (ctx.oriented) {
        const direct = group.filter((c) => c.orientation === 'direct');
        if (direct.length && direct.length < group.length) {
          group = direct;
          rule = 'same orientation as the tip, then earliest';
        }
      }
      group.sort((a, b) => a.event.startMs - b.event.startMs);
    }
    const chosen = group[0]!;
    warnings.push(`same fixture listed ${close.length + 1}× (${[best, ...close].map((c) => c.event.id).join(', ')}); picked ${chosen.event.id} by ${rule}`);
    return { best: chosen, runnerUp: [best, ...close].find((c) => c !== chosen), warnings };
  }

  async resolve(bet: BetRequest): Promise<EventMatch> {
    // 1) explicit hint
    if (bet.hints?.eventId) {
      let ev = this.index.get(bet.hints.eventId);
      if (!ev || ev.partial) {
        const d = await this.client.eventDetails(bet.hints.eventId);
        if (this.refresher) await this.refresher.ingestChamp(d.champ.id);
        ev = this.index.get(bet.hints.eventId);
      }
      if (!ev) throw new EngineError('EVENT_NOT_FOUND', `event ${bet.hints.eventId} not available`);
      return { event: ev, score: 1, orientation: this.orientationFor(bet, ev), source: 'hint', warnings: [] };
    }

    // 2) warm index
    const ctx = this.pickContext(bet);
    const first = this.pick(this.candidates(bet), ctx);
    if (first && first.best.score >= 0.75) return this.toMatch(first, 'index');

    // the warm index did not have it: how old is it? (an index that stopped refreshing — 403 for days — is not "the match isn't there")
    const lastRefresh = (this.index as Partial<Pick<EventIndex, 'lastRefreshAt'>>).lastRefreshAt;
    const staleSince = typeof lastRefresh === 'number' && lastRefresh > 0 && this.now() - lastRefresh > STALE_INDEX_MS ? lastRefresh : undefined;
    const emptySport = this.index.bySport(SPORT_IDS[bet.sport]).length === 0;

    // 3) search fallback → index the leagues found → re-match
    const search = await this.searchChampIds(bet);
    const discovered = search.champs;
    const ingestErrors: unknown[] = [];
    if (discovered.length && this.refresher) {
      await Promise.all(discovered.slice(0, 4).map((id) => this.refresher!.ingestChamp(id).catch((e: unknown) => { ingestErrors.push(e); return 0; })));
    }
    const second = this.pick(this.candidates(bet), ctx);
    if (second) return this.toMatch(second, discovered.length ? 'search' : 'index');

    const teams = `${mentionedTeams(bet).join(' / ')} (${bet.sport})`;
    // every source that was asked failed (network / HTTP 403 from Cloudflare): that is NOT "the match doesn't exist"
    const searchDown = search.asked > 0 && search.failed === search.asked;
    const ingestDown = discovered.length > 0 && !!this.refresher && ingestErrors.length >= Math.min(4, discovered.length);
    if (searchDown || ingestDown) {
      const cause = searchDown ? search.error : ingestErrors[0];
      throw new EngineError('NETWORK_ERROR', `could not look up ${teams}: ${errText(cause)}${staleSince ? ` (index stale since ${new Date(staleSince).toISOString()})` : ''}`, {
        cause,
        details: { searchFailed: search.failed, searchAsked: search.asked, ingestFailed: ingestErrors.length, staleSince: staleSince ? new Date(staleSince).toISOString() : undefined },
      });
    }
    const near = this.candidates({ ...bet, league: undefined }).slice(0, 3);
    const note = staleSince ? ` (index stale since ${new Date(staleSince).toISOString()})` : emptySport ? ' (index empty for this sport)' : '';
    throw new EngineError('EVENT_NOT_FOUND', `no event matches ${teams}${note}`, {
      details: { searchedChamps: discovered, near: near.map((c) => ({ id: c.event.id, name: c.event.name, score: +c.score.toFixed(3) })), ...(staleSince ? { staleSince: new Date(staleSince).toISOString() } : {}) },
    });
  }

  private toMatch(p: NonNullable<ReturnType<EventResolver['pick']>>, source: EventMatch['source']): EventMatch {
    return {
      event: p.best.event,
      score: p.best.score,
      orientation: p.best.orientation,
      source,
      runnerUp: p.runnerUp ? { id: p.runnerUp.event.id, name: p.runnerUp.event.name, score: p.runnerUp.score } : undefined,
      warnings: p.warnings,
    };
  }

  private orientationFor(bet: BetRequest, ev: IndexedEvent): Orientation {
    const q = buildQuery(bet);
    if (q.mode === 'single' && q.singleSlot && q.single) {
      const matched = teamSimilarity(q.single, ev.home.norm) >= teamSimilarity(q.single, ev.away.norm) ? 'home' : 'away';
      return matched === q.singleSlot ? 'direct' : 'swapped';
    }
    if (!(bet.event.home && bet.event.away)) return 'single';
    const d = teamSimilarity(bet.event.home, ev.home.norm) + teamSimilarity(bet.event.away, ev.away.norm);
    const s = teamSimilarity(bet.event.home, ev.away.norm) + teamSimilarity(bet.event.away, ev.home.norm);
    return s > d ? 'swapped' : 'direct';
  }

  /** SearchEvents is accent-sensitive substring search → query raw and accent-stripped forms per team. */
  private async searchChampIds(bet: BetRequest): Promise<{ champs: number[]; asked: number; failed: number; error?: unknown }> {
    const sportId = SPORT_IDS[bet.sport];
    const terms = new Set<string>();
    for (const t of mentionedTeams(bet).slice(0, 2)) {
      const clean = t.replace(/\s+/g, ' ').trim();
      if (clean.length >= 3) terms.add(clean);
      const plain = stripAccents(clean);
      if (plain.length >= 3) terms.add(plain);
      const core = normalizeName(clean).tokens.sort((a, b) => b.length - a.length)[0];
      if (core && core.length >= 4) terms.add(core);
    }
    const results = await Promise.allSettled([...terms].slice(0, 5).map((t) => this.client.searchEvents(t)));
    const champs = new Map<number, number>();
    let failed = 0;
    let error: unknown;
    for (const r of results) {
      if (r.status !== 'fulfilled') {
        failed++;
        error ??= r.reason;
        continue;
      }
      for (const ev of r.value.events ?? []) {
        if (ev.sportId !== sportId) continue;
        const comps = (r.value.competitors ?? []).filter((c) => ev.competitorIds.includes(c.id));
        const best = Math.max(0, ...mentionedTeams(bet).flatMap((t) => comps.map((c) => teamSimilarity(t, c.name))));
        if (best >= this.opts.minTeamScore) champs.set(ev.champId, Math.max(champs.get(ev.champId) ?? 0, best));
      }
    }
    return { champs: [...champs.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id), asked: results.length, failed, error };
  }
}
