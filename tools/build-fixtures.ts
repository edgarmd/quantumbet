/**
 * Captures real, read-only snapshots of the public Altenar feed used by Playdoit and trims
 * them into small fixtures for offline tests. Re-run with `npm run fixtures:refresh`.
 *
 * Only public GET/POST read endpoints are used (the same ones the sportsbook widget calls
 * anonymously). Nothing here touches betting/placement endpoints.
 */
import fs from 'node:fs';
import path from 'node:path';

const API = 'https://sb2frontend-altenar2.biahosted.com/api/';
const Q = 'culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB&countryCode=MX';
const OUT = path.resolve('tests/fixtures/altenar');
fs.mkdirSync(OUT, { recursive: true });

async function get<T = any>(p: string): Promise<T> {
  const url = `${API}${p}${p.includes('?') ? '&' : '?'}${Q}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as T;
}
const save = (name: string, data: unknown) => {
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 1));
  console.log('saved', name, `${(JSON.stringify(data).length / 1024).toFixed(1)}KB`);
};

/** Keep only markets of the given typeIds (and their odds) from a GetEventDetails payload. */
function trimDetails(d: any, typeIds: number[]) {
  const keepMarkets = d.markets.filter((m: any) => typeIds.includes(m.typeId) && (m.desktopOddIds ?? []).length);
  const oddIds = new Set<number>(keepMarkets.flatMap((m: any) => m.desktopOddIds.flat()));
  const keepIds = new Set(keepMarkets.map((m: any) => m.id));
  return {
    ...d,
    marketGroups: d.marketGroups.map((g: any) => ({ ...g, marketIds: g.marketIds.filter((id: number) => keepIds.has(id)) })),
    childMarketGroups: [],
    markets: keepMarkets,
    childMarkets: [],
    odds: d.odds.filter((o: any) => oddIds.has(o.id)),
    boosts: [],
  };
}

const menu = await get('widget/GetSportMenu?period=0');
save('sport-menu.json', menu);
const champId = (name: string) => menu.champs.find((c: any) => c.name === name)?.id as number;

const leagues: Record<string, string> = { ligamx: 'Liga MX', nfl: 'NFL', mlb: 'MLB', nba: 'NBA', premier: 'Premier League', nhl: 'NHL' };
const listings: Record<string, any> = {};
for (const [key, name] of Object.entries(leagues)) {
  const id = champId(name);
  if (!id) { console.warn('champ not found', name); continue; }
  listings[key] = await get(`widget/GetEventsByChamp?champIds=${id}`);
  save(`champ-${key}.json`, listings[key]);
}

for (const term of ['monterrey', 'america', 'atletico', 'manchester city']) {
  save(`search-${term.replace(/\s+/g, '-')}.json`, await get(`widget/SearchEvents?searchString=${encodeURIComponent(term)}`));
}

const pickEvent = (l: any) => [...l.events].sort((a: any, b: any) => (b.mc ?? 0) - (a.mc ?? 0))[0];
const detailSpecs: Array<[string, string, number[]]> = [
  ['soccer', 'ligamx', [1, 18, 29, 10, 11, 16, 14, 19, 20, 60, 63, 64, 66, 68, 75, 83, 90, 166, 139, 45]],
  ['american_football', 'nfl', [219, 223, 225, 227, 228, 60, 64, 66, 68, 235, 236, 302, 303]],
  ['baseball', 'mlb', [251, 256, 258, 260, 261]],
  ['basketball', 'nba', [219, 223, 225, 227, 228, 66, 68, 236, 303]],
  ['ice_hockey', 'nhl', [406, 410, 412, 414, 415, 1, 11, 18, 10, 29]],
];
for (const [sport, key, typeIds] of detailSpecs) {
  const l = listings[key];
  if (!l?.events?.length) { console.warn('no events for', key); continue; }
  const ev = pickEvent(l);
  const d = await get(`widget/GetEventDetails?eventId=${ev.id}&showNonBoosts=false`);
  save(`details-${sport}.json`, trimDetails(d, typeIds));
}

// Tennis: pick any upcoming match.
const tennis = await get('widget/GetUpcoming?eventCount=20&sportId=68');
save('upcoming-tennis.json', tennis);
if (tennis.events?.length) {
  const d = await get(`widget/GetEventDetails?eventId=${pickEvent(tennis).id}&showNonBoosts=false`);
  save('details-tennis.json', trimDetails(d, [186, 187, 188, 189, 202, 204]));
}

// Selection-level endpoints for one Liga MX odd.
const lm = listings.ligamx;
if (lm?.markets?.length) {
  const m1 = lm.markets.find((m: any) => m.typeId === 1);
  const oddId = m1.oddIds[0];
  save('events-by-odds.json', await get(`Widget/GetEventsByOdds?oddIds=${oddId}`));
  const odd = lm.odds.find((o: any) => o.id === oddId);
  const ev = lm.events.find((e: any) => e.marketIds.includes(m1.id));
  const r = await fetch(`${API}Widget/GetOddsStates`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ culture: 'es-ES', timezoneOffset: 360, integration: 'playdoit2', deviceType: 1, numFormat: 'en-GB', countryCode: 'MX', odds: [{ oddId, price: odd.price, eventId: ev.id, marketTypeId: 1, selectionTypeId: odd.typeId, sportTypeId: 1, isBoost: false, marketSliceType: 0 }] }),
  });
  save('odds-states.json', await r.json());
}

save('_meta.json', { capturedAt: new Date().toISOString(), api: API, query: Q });
