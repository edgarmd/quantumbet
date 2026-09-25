/**
 * Football events explorer: every upcoming match Playdoit offers, ranked by relevance, persisted
 * (events + main odds) as the base for future match analysis. Not on the betting path.
 */
import type { AltenarClient } from '../altenar/client.js';
import { SPORT_IDS } from '../altenar/enums.js';
import type { AListResponse, AOdd } from '../altenar/types.js';
import { homeAwayIds } from '../catalog/event-index.js';
import { mapLimit } from '../catalog/index-refresher.js';
import type { OddsMemory } from '../memory/odds-memory.js';
import type { EventStore } from '../store/events.js';
import type { Store } from '../store/db.js';
import { localDay } from '../store/db.js';
import { rank, type RankResult } from './ranking.js';

export interface ExplorerEvent extends RankResult {
  id: number;
  name: string;
  home: string;
  away: string;
  league: string;
  category: string;
  startTime: string;
  day: string;
  isLive: boolean;
  marketCount: number;
  odds: { home?: number; draw?: number; away?: number; over25?: number; under25?: number; bttsYes?: number; bttsNo?: number };
}

export interface ExplorerOptions {
  /** First local day (YYYY-MM-DD); default today. */
  date?: string;
  days?: number;
  league?: string;
  includeLive?: boolean;
}

export interface ExplorerData {
  events: ExplorerEvent[];
  fetched: { pages: number; events: number; ms: number; sources: Record<string, boolean> };
}

const SOCCER = SPORT_IDS.soccer;

export class FootballExplorer {
  constructor(private readonly client: AltenarClient, private readonly events?: EventStore, private readonly memory?: OddsMemory, private readonly store?: Store) {}

  async explore(opts: ExplorerOptions = {}): Promise<ExplorerData> {
    const s = performance.now();
    const safe = <T>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v }), () => ({ ok: false as const, v: undefined }));
    const [menu, top, hl, pop, fav, first] = await Promise.all([
      safe(this.client.sportMenu()),
      safe(this.client.topEvents(SOCCER, 50)),
      safe(this.client.highlights(SOCCER, 50)),
      safe(this.client.popularBets(SOCCER)),
      safe(this.client.favouriteChamps()),
      this.client.upcoming(SOCCER, 100, 1),
    ]);
    const pageCount = Math.min(15, first.pageCount ?? 1);
    const rest = await mapLimit(Array.from({ length: Math.max(0, pageCount - 1) }, (_, i) => i + 2), 4, (p) => this.client.upcoming(SOCCER, 100, p));
    const pages: AListResponse[] = [first, ...rest.filter((r): r is PromiseFulfilledResult<AListResponse> => r.status === 'fulfilled').map((r) => r.value)];
    if (top.ok && top.v) pages.push(top.v);
    if (hl.ok && hl.v) pages.push(hl.v);

    const topIds = new Set((top.v?.events ?? []).map((e) => e.id));
    const hlIds = new Set((hl.v?.events ?? []).map((e) => e.id));
    const popIds = new Set((pop.v?.events ?? []).map((e) => e.id));
    const favChamps = new Set((fav.v?.champs ?? []).map((c) => c.id));
    const menuPos = new Map<number, { cat: number; champ: number }>();
    if (menu.v) {
      const sport = menu.v.sports.find((x) => x.id === SOCCER);
      const cats = (sport?.catIds ?? []).map((id) => menu.v!.categories.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
      cats.forEach((c, ci) => (c.champIds ?? []).forEach((ch, hi) => { if (!menuPos.has(ch)) menuPos.set(ch, { cat: ci, champ: hi }); }));
    }

    const from = opts.date ?? localDay();
    const days = opts.days ?? 2;
    const lastDay = localDay(Date.parse(`${from}T12:00:00Z`) + (days - 1) * 86_400_000);
    const seen = new Map<number, ExplorerEvent>();
    const rankInputs: Array<{ ev: ExplorerEvent; homeId: number; awayId: number }> = [];
    for (const p of pages) {
      const champs = new Map((p.champs ?? []).map((c) => [c.id, c.name]));
      const cats = new Map((p.categories ?? []).map((c) => [c.id, c.name]));
      const comps = new Map((p.competitors ?? []).map((c) => [c.id, c.name]));
      const markets = new Map((p.markets ?? []).map((m) => [m.id, m]));
      const odds = new Map((p.odds ?? []).map((o) => [o.id, o]));
      for (const e of p.events) {
        if (e.sportId !== SOCCER || seen.has(e.id) || (e.competitorIds?.length ?? 0) < 2) continue;
        const day = localDay(e.startDate);
        const isLive = 'liveTime' in e && !!e.liveTime;
        if (day < from || day > lastDay) continue;
        if (isLive && !opts.includeLive) continue;
        const league = champs.get(e.champId) ?? '';
        if (opts.league && !league.toLowerCase().includes(opts.league.toLowerCase())) continue;
        const evMarkets = e.marketIds.map((id) => markets.get(id)).filter((m): m is NonNullable<typeof m> => !!m);
        const [h, a] = homeAwayIds(e, evMarkets, odds);
        const ev: ExplorerEvent = {
          id: e.id, name: e.name.replace(/\s+/g, ' ').trim(), home: (comps.get(h) ?? '').trim(), away: (comps.get(a) ?? '').trim(), league, category: cats.get(e.catId) ?? '',
          startTime: e.startDate, day, isLive, marketCount: e.mc ?? 0, odds: mainOdds(evMarkets, odds), score: 0, components: {}, flags: [],
        };
        seen.set(e.id, ev);
        rankInputs.push({ ev, homeId: h, awayId: a });
        void cats;
      }
    }
    const teamSeen = this.events?.teamStats([...new Set(rankInputs.flatMap((r) => [r.homeId, r.awayId]))]) ?? new Map();
    for (const { ev, homeId, awayId } of rankInputs) {
      const champId = pages.flatMap((p) => p.events).find((x) => x.id === ev.id)?.champId ?? 0;
      const r = rank({
        id: ev.id, league: ev.league, category: ev.category, champId, marketCount: ev.marketCount, home: ev.home, away: ev.away,
        top: topIds.has(ev.id), highlight: hlIds.has(ev.id), popular: popIds.has(ev.id), favourite: favChamps.has(champId), menu: menuPos.get(champId),
        teamSeen: Math.max(teamSeen.get(homeId)?.events_seen ?? 0, teamSeen.get(awayId)?.events_seen ?? 0),
        teamBets: this.betsOn(ev.home, ev.away),
      });
      Object.assign(ev, r);
    }

    // persist (explorer is the source of football history for future analysis)
    if (this.events || this.memory) {
      const flag = (id: number) => (topIds.has(id) || hlIds.has(id) || popIds.has(id) ? { top: topIds.has(id), highlight: hlIds.has(id), popular: popIds.has(id) } : undefined);
      for (const p of pages) {
        this.events?.ingest(p, flag);
        this.memory?.observeList(p, 'explorer');
      }
      this.memory?.drain();
    }
    const list = [...seen.values()].sort((x, y) => x.day.localeCompare(y.day) || y.score - x.score || x.startTime.localeCompare(y.startTime));
    return {
      events: list,
      fetched: { pages: pages.length, events: seen.size, ms: Math.round(performance.now() - s), sources: { menu: menu.ok, top: top.ok, highlights: hl.ok, popular: pop.ok, favourites: fav.ok } },
    };
  }

  private betsOn(home: string, away: string): number {
    if (!this.store || !home || !away) return 0;
    const r = this.store.get<{ n: number }>('SELECT COUNT(*) AS n FROM bet_legs WHERE event_name LIKE ? OR event_name LIKE ?', `%${home}%`, `%${away}%`);
    return r?.n ?? 0;
  }
}

function mainOdds(markets: AListResponse['markets'] & object, odds: Map<number, AOdd>): ExplorerEvent['odds'] {
  const out: ExplorerEvent['odds'] = {};
  for (const m of markets) {
    const os = m.oddIds.map((id) => odds.get(id)).filter((o): o is AOdd => !!o);
    if (m.typeId === 1) for (const o of os) { if (o.typeId === 1) out.home = o.price; if (o.typeId === 2) out.draw = o.price; if (o.typeId === 3) out.away = o.price; }
    if (m.typeId === 18 && Number(m.sv) === 2.5) for (const o of os) { if (o.typeId === 12) out.over25 = o.price; if (o.typeId === 13) out.under25 = o.price; }
    if (m.typeId === 29) for (const o of os) { if (o.typeId === 74) out.bttsYes = o.price; if (o.typeId === 76) out.bttsNo = o.price; }
  }
  return out;
}
