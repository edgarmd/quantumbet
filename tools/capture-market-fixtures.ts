/**
 * Captures listing + event-details fixtures for the market catalog tests (fútbol, tenis, básquet).
 * Details are trimmed to the markets present in the catalog (they weigh ~1 MB otherwise).
 *   npx tsx tools/capture-market-fixtures.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { AltenarClient } from '../src/altenar/client.js';
import type { AEventDetails, AListResponse } from '../src/altenar/types.js';
import { specsFor } from '../src/markets/catalog/index.js';
import type { SportKey } from '../src/model/market.js';

const OUT = path.resolve('tests/fixtures/altenar');
const api = new AltenarClient();

function trim(d: AEventDetails, sport: SportKey): AEventDetails {
  const typeIds = new Set(specsFor(sport).flatMap((s) => [...s.typeIds, ...(s.milestoneTypeIds ?? [])]));
  const keep = (m: { typeId: number }) => typeIds.has(m.typeId);
  const markets = d.markets.filter(keep);
  const childMarkets = (d.childMarkets ?? []).filter(keep);
  const oddIds = new Set([...markets, ...childMarkets].flatMap((m) => (m.desktopOddIds ?? []).flat()));
  const kept = new Set([...markets, ...childMarkets].map((m) => m.id));
  return {
    ...d,
    markets,
    childMarkets,
    marketGroups: d.marketGroups.map((g) => ({ ...g, marketIds: g.marketIds.filter((id) => kept.has(id)) })).filter((g) => g.marketIds.length),
    odds: d.odds.filter((o) => oddIds.has(o.id)),
  };
}

async function pick(sportId: number, pred: (e: AListResponse['events'][number], champ: string) => boolean): Promise<{ eventId: number; champId: number }> {
  const up = await api.upcoming(sportId, 100);
  const champs = new Map((up.champs ?? []).map((c) => [c.id, c.name]));
  const e = up.events.filter((x) => pred(x, champs.get(x.champId) ?? '')).sort((a, b) => (b.mc ?? 0) - (a.mc ?? 0))[0];
  if (!e) throw new Error(`no event for sport ${sportId}`);
  return { eventId: e.id, champId: e.champId };
}

async function capture(name: string, sport: SportKey, sel: { eventId: number; champId: number }) {
  const [listing, details] = await Promise.all([api.eventsByChamp(sel.champId), api.eventDetails(sel.eventId)]);
  const t = trim(details, sport);
  fs.writeFileSync(path.join(OUT, `champ-${name}.json`), JSON.stringify(listing));
  fs.writeFileSync(path.join(OUT, `details-${name}.json`), JSON.stringify(t));
  console.log(`${name}: ${details.name} [${details.champ.name}] markets ${details.markets.length}→${t.markets.length}, odds ${details.odds.length}→${t.odds.length}`);
}

const top = await api.get<AListResponse>('widget/GetTopEvents', { sportId: '66', eventCount: '30' });
const bigSoccer = top.events.filter((e) => e.sportId === 66).sort((a, b) => (b.mc ?? 0) - (a.mc ?? 0))[0]!;
await capture('soccer-big', 'soccer', { eventId: bigSoccer.id, champId: bigSoccer.champId });
await capture('basketball-props', 'basketball', await pick(67, (_e, c) => /euroliga|nba/i.test(c)));
await capture('tennis-sets', 'tennis', await pick(68, (_e, c) => /atp/i.test(c)));
const meta = JSON.parse(fs.readFileSync(path.join(OUT, '_meta.json'), 'utf8'));
meta.marketFixturesCapturedAt = new Date().toISOString();
fs.writeFileSync(path.join(OUT, '_meta.json'), JSON.stringify(meta, null, 1));
