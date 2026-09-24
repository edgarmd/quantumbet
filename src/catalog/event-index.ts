import type { ACategory, AChamp, ACompetitor, AEvent, AListResponse, AMarket, AOdd, ASport } from '../altenar/types.js';
import { ESPORT_SPORT_IDS, SelectionType } from '../altenar/enums.js';
import { normalizeName, type NormName, type TeamFlags } from './normalize.js';

export interface IndexedTeam {
  id: number;
  name: string;
  norm: NormName;
}

/** One event with everything needed to resolve markets and to build betslip selection objects. */
export interface IndexedEvent {
  id: number;
  name: string;
  sportId: number;
  champId: number;
  catId: number;
  champName: string;
  catName: string;
  startMs: number;
  isLive: boolean;
  status: number;
  isEsport: boolean;
  home: IndexedTeam;
  away: IndexedTeam;
  flags: TeamFlags;
  fetchedAt: number;
  /** Raw normalized entities (list format) — exactly what the widget uses to build selections. */
  raw: {
    event: AEvent;
    sport?: ASport;
    category?: ACategory;
    championship?: AChamp;
    competitors: ACompetitor[];
  };
  markets: AMarket[];
  odds: Map<number, AOdd>;
  /** true when the payload came without markets (e.g. SearchEvents) */
  partial: boolean;
}

/**
 * Determine [home, away] competitor ids. The feed orders competitorIds as written in the event name:
 * soccer "Home vs. Away" but US sports "Away @ Home". The odd with typeId 1 (home) carries the home
 * competitorId, which is authoritative; the " @ " separator is the fallback.
 */
export function homeAwayIds(ev: AEvent, markets: AMarket[], odds: Map<number, AOdd>): [number, number] {
  const [c0, c1] = ev.competitorIds;
  for (const m of markets) {
    for (const oid of m.oddIds) {
      const o = odds.get(oid);
      if (o && (o.typeId === SelectionType.Home || o.typeId === SelectionType.HandicapHome) && o.competitorId) {
        if (o.competitorId === c1) return [c1!, c0!];
        if (o.competitorId === c0) return [c0!, c1!];
      }
    }
  }
  return / @ /.test(ev.name) ? [c1!, c0!] : [c0!, c1!];
}

export class EventIndex {
  private readonly events = new Map<number, IndexedEvent>();
  lastRefreshAt = 0;

  get size(): number {
    return this.events.size;
  }

  get(id: number): IndexedEvent | undefined {
    return this.events.get(id);
  }

  all(): IndexedEvent[] {
    return [...this.events.values()];
  }

  bySport(sportId: number): IndexedEvent[] {
    return this.all().filter((e) => e.sportId === sportId);
  }

  /**
   * Merge a normalized list payload. Full payloads (with markets) replace partial ones; partial
   * payloads never overwrite markets already known.
   */
  ingest(payload: AListResponse, now = Date.now()): number {
    const markets = new Map((payload.markets ?? []).map((m) => [m.id, m]));
    const odds = new Map((payload.odds ?? []).map((o) => [o.id, o]));
    const sports = new Map((payload.sports ?? []).map((s) => [s.id, s]));
    const cats = new Map((payload.categories ?? []).map((c) => [c.id, c]));
    const champs = new Map((payload.champs ?? []).map((c) => [c.id, c]));
    const comps = new Map((payload.competitors ?? []).map((c) => [c.id, c]));
    let n = 0;
    for (const ev of payload.events ?? []) {
      if (!ev.competitorIds || ev.competitorIds.length < 2) continue; // outrights, races
      const evMarkets = (ev.marketIds ?? []).map((id) => markets.get(id)).filter((m): m is AMarket => !!m);
      const evOdds = new Map<number, AOdd>();
      for (const m of evMarkets) for (const oid of m.oddIds) { const o = odds.get(oid); if (o) evOdds.set(oid, o); }
      const partial = evMarkets.length === 0;
      const prev = this.events.get(ev.id);
      if (partial && prev && !prev.partial) {
        prev.isLive = 'liveTime' in ev && !!ev.liveTime;
        continue;
      }
      const [homeId, awayId] = homeAwayIds(ev, evMarkets, evOdds);
      const compList = ev.competitorIds.map((id) => comps.get(id) ?? prev?.raw.competitors.find((c) => c.id === id)).filter((c): c is ACompetitor => !!c);
      const team = (id: number): IndexedTeam => {
        const c = compList.find((x) => x.id === id);
        const name = (c?.name ?? '').trim();
        return { id, name, norm: normalizeName(name) };
      };
      const home = team(homeId);
      const away = team(awayId);
      const champ = champs.get(ev.champId) ?? prev?.raw.championship;
      const cat = cats.get(ev.catId) ?? prev?.raw.category;
      const sport = sports.get(ev.sportId) ?? prev?.raw.sport;
      const flags = {
        women: home.norm.flags.women || away.norm.flags.women || /femenil|women|mujeres|\(f\)/i.test(champ?.name ?? ''),
        youth: home.norm.flags.youth || away.norm.flags.youth || /\bsub[\s-]?\d{2}|\bu[\s-]?\d{2}\b|juvenil|youth/i.test(champ?.name ?? ''),
        reserve: home.norm.flags.reserve || away.norm.flags.reserve || /reserv/i.test(champ?.name ?? ''),
      };
      this.events.set(ev.id, {
        id: ev.id,
        name: ev.name.replace(/\s+/g, ' ').trim(),
        sportId: ev.sportId,
        champId: ev.champId,
        catId: ev.catId,
        champName: champ?.name ?? '',
        catName: cat?.name ?? '',
        startMs: Date.parse(ev.startDate),
        isLive: 'liveTime' in ev && !!ev.liveTime,
        status: ev.status,
        isEsport: ESPORT_SPORT_IDS.has(ev.sportId),
        home,
        away,
        flags,
        fetchedAt: now,
        raw: { event: ev, sport, category: cat, championship: champ, competitors: compList },
        markets: partial ? prev?.markets ?? [] : evMarkets,
        odds: partial ? prev?.odds ?? new Map() : evOdds,
        partial: partial && !(prev && !prev.partial),
      });
      n++;
    }
    this.lastRefreshAt = now;
    return n;
  }

  /** Drop events that started long ago and are not live (finished). */
  prune(now = Date.now(), maxAgeMs = 6 * 3600_000): number {
    let n = 0;
    for (const [id, e] of this.events) {
      if (!e.isLive && e.startMs < now - maxAgeMs) {
        this.events.delete(id);
        n++;
      }
    }
    return n;
  }
}
