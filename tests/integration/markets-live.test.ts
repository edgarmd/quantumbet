/**
 * Live, read-only validation of the market catalog and of parlay resolution against today's feed.
 * Run with: npm run test:integration   (QB_LIVE=1)
 */
import { describe, expect, it } from 'vitest';
import { AltenarClient } from '../../src/altenar/client.js';
import { EventIndex, type IndexedEvent } from '../../src/catalog/event-index.js';
import { specsFor } from '../../src/markets/catalog/index.js';
import { LegSchema, type LegInput } from '../../src/model/bet.js';
import type { SportKey } from '../../src/model/market.js';
import { EventResolver } from '../../src/resolver/event-resolver.js';
import { familyFromDetails, MarketResolver } from '../../src/resolver/market-resolver.js';
import { EngineError } from '../../src/engine/errors.js';

const live = process.env.QB_LIVE === '1';
const d = live ? describe : describe.skip;
const client = new AltenarClient();

async function biggest(sportId: number): Promise<{ ev: IndexedEvent; index: EventIndex }> {
  const up = await client.upcoming(sportId, 100);
  const e = up.events.filter((x) => (x.competitorIds?.length ?? 0) === 2 && !('liveTime' in x && x.liveTime)).sort((a, b) => (b.mc ?? 0) - (a.mc ?? 0))[0]!;
  const index = new EventIndex();
  index.ingest(await client.eventsByChamp(e.champId));
  index.ingest(up);
  return { ev: index.get(e.id)!, index };
}

d('market catalog vs live feed', () => {
  for (const [sport, sportId] of [['soccer', 66], ['basketball', 67], ['tennis', 68]] as Array<[SportKey, number]>) {
    it(`${sport}: every catalog market present on the biggest event parses into options with sides/lines`, async () => {
      const { ev } = await biggest(sportId);
      const det = await client.eventDetails(ev.id);
      const present = specsFor(sport).filter((s) => [...s.typeIds, ...(s.milestoneTypeIds ?? [])].some((t) => det.markets.some((m) => m.typeId === t) || det.childMarkets?.some((m) => m.typeId === t)));
      expect(present.length, `${det.name}: no catalog market found`).toBeGreaterThan(3);
      const empty = present.filter((s) => !s.namePattern && !s.value && familyFromDetails(det, s, ev, false).length === 0 && !(s.milestoneTypeIds && !s.typeIds.length));
      // a spec whose typeId exists must yield options (sides mapping + line parsing work on real data)
      expect(empty.map((s) => `${s.kind}/${s.period}/${s.team ?? ''}`), det.name).toEqual([]);
    }, 30_000);
  }

  it('resolves a 3-leg parlay across different events (read-only) and reports unavailable lines exactly', async () => {
    const up = await client.upcoming(66, 100);
    const index = new EventIndex();
    index.ingest(up);
    const evs = index.bySport(66).filter((e) => !e.isLive && !e.partial && e.markets.some((m) => m.typeId === 1) && e.markets.some((m) => m.typeId === 18 && m.sv)).slice(0, 3);
    expect(evs.length).toBe(3);
    const er = new EventResolver(index, client);
    const mr = new MarketResolver(client);
    const legs: LegInput[] = [
      { sport: 'soccer', event: { home: evs[0]!.home.name, away: evs[0]!.away.name }, market: { kind: 'match_result' }, selection: { side: 'draw' } },
      { sport: 'soccer', event: { home: evs[1]!.home.name, away: evs[1]!.away.name }, market: { kind: 'total' }, selection: { side: 'under', line: Number(evs[1]!.markets.find((m) => m.typeId === 18)!.sv) } },
      { sport: 'soccer', event: { home: evs[2]!.home.name, away: evs[2]!.away.name }, market: { kind: 'moneyline' }, selection: { side: 'away', team: evs[2]!.away.name } },
    ];
    const resolved = await Promise.all(legs.map(async (l) => {
      const leg = LegSchema.parse(l);
      const m = await er.resolve(leg);
      return mr.resolve(leg, m.event, m.orientation);
    }));
    expect(new Set(resolved.map((r) => r.oddId)).size).toBe(3);
    const snap = await client.eventsByOdds(resolved.map((r) => r.oddId));
    expect(snap.odds?.length).toBe(3);
    // an absurd line is reported as LINE_NOT_FOUND with the real options, not substituted
    const bad = LegSchema.parse({ ...legs[1], selection: { side: 'under', line: 17.5 } });
    const m = await er.resolve(bad);
    const err = await mr.resolve(bad, m.event, m.orientation).catch((e) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect(err.code).toBe('LINE_NOT_FOUND');
    expect(err.details.availability.available.length).toBeGreaterThan(0);
    expect(err.details.availability.available.some((o: { line?: number }) => o.line === 17.5)).toBe(false);
  }, 30_000);
});
