/**
 * Live, read-only checks against the public Altenar feed used by Playdoit.
 * Run with: npm run test:integration   (QB_LIVE=1)
 * Detects API/format changes early (endpoint renamed, shape changed, champ ids moved).
 */
import { describe, expect, it } from 'vitest';
import { AltenarClient } from '../../src/altenar/client.js';
import { EventIndex } from '../../src/catalog/event-index.js';
import { IndexRefresher } from '../../src/catalog/index-refresher.js';
import { parseBetRequest } from '../../src/model/bet.js';
import { EventResolver } from '../../src/resolver/event-resolver.js';
import { MarketResolver } from '../../src/resolver/market-resolver.js';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';

const live = process.env.QB_LIVE === '1';
const d = live ? describe : describe.skip;
const client = new AltenarClient();

d('Altenar public API (live)', () => {
  it('sport menu contains the leagues we index', async () => {
    const menu = await client.sportMenu();
    const names = new Set(menu.champs.map((c) => c.name));
    for (const n of ['Liga MX', 'NFL', 'MLB', 'Premier League']) expect(names.has(n)).toBe(true);
    expect(menu.sports.find((s) => s.id === 66)?.typeId).toBe(1);
  });

  it('league listing keeps the normalized shape with main markets and lines', async () => {
    const menu = await client.sportMenu();
    const ligaMx = menu.champs.find((c) => c.name === 'Liga MX')!;
    const l = await client.eventsByChamp(ligaMx.id);
    expect(Array.isArray(l.events)).toBe(true);
    if (!l.events.length) return; // off-season
    expect(l.markets!.some((m) => m.typeId === 1)).toBe(true);
    expect(l.markets!.find((m) => m.typeId === 18)?.sv).toMatch(/^\d+(\.\d+)?$/);
    expect(l.odds!.every((o) => typeof o.price === 'number')).toBe(true);
  });

  it('search, details, byOdds and odd states respond for a real event', async () => {
    const index = new EventIndex();
    const refresher = new IndexRefresher(client, index, { leagues: ['Liga MX', 'Premier League', 'NFL', 'MLB'], sportIds: [], leagueRefreshMs: 60_000, liveRefreshMs: 10_000, upcomingRefreshMs: 60_000 });
    await refresher.warmUp();
    expect(index.size).toBeGreaterThan(0);
    const ev = index.all().find((e) => !e.isLive && e.markets.length && e.startMs > Date.now() + 3600_000);
    expect(ev).toBeTruthy();

    const s = await client.searchEvents(ev!.home.name.split(' ').sort((a, b) => b.length - a.length)[0]!);
    expect(Array.isArray(s.events)).toBe(true);

    const sport = ({ 66: 'soccer', 75: 'american_football', 76: 'baseball', 67: 'basketball' } as const)[ev!.sportId as 66 | 75 | 76 | 67];
    const bet = parseBetRequest({ version: 1, requestId: 'live', sport, event: { home: ev!.home.name, away: ev!.away.name }, market: { kind: 'moneyline' }, selection: { side: 'home' } });
    const resolver = new EventResolver(index, client, refresher);
    const m = await resolver.resolve(bet);
    expect(m.event.id).toBe(ev!.id);
    const sel = await new MarketResolver(client).resolve(bet, m.event, m.orientation);
    const byOdds = await client.eventsByOdds([sel.oddId]);
    const snap = buildSnapshot(byOdds, sel.oddId);
    expect(snap.odd.id).toBe(sel.oddId);
    const states = await client.oddsStates([{ oddId: sel.oddId, price: snap.odd.price, eventId: ev!.id, marketTypeId: snap.market.typeId, selectionTypeId: snap.odd.typeId, sportTypeId: 1 }]);
    expect(states[0]?.id).toBe(sel.oddId);
    const details = await client.eventDetails(ev!.id);
    expect(details.markets.length).toBeGreaterThan(0);
  }, 60_000);
});
