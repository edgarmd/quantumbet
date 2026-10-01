import { describe, expect, it } from 'vitest';
import { parseAnyBet } from '../../src/model/bet.js';
import { BetStore } from '../../src/store/bets.js';
import { Store } from '../../src/store/db.js';
import { ResultVerifier, toItem, type VerifyItem } from '../../src/verify/results.js';
import { parseVerdicts } from '../../src/verify/web-lookup.js';

const base = { version: 1 as const, requestId: 'b1', sport: 'soccer' as const, event: { home: 'Grecia', away: 'Países Bajos' } };
const legResult = (name: string, price: number) => ({ index: 0, status: 'RESOLVED' as const, resolved: { event: { id: 1, name: 'Grecia vs. Países Bajos', league: '', category: '', sportId: 1, startTime: '2026-10-01T18:45:00Z', isLive: false, home: 'Grecia', away: 'Países Bajos', confidence: 1 }, market: { id: 1, typeId: 1, name: 'Ganador', period: 'full_game' as const, kind: 'match_result' as const }, selection: { oddId: 9, name, side: 'away' as const, priceDecimal: price, priceAmerican: 0, oddStatus: 0 } }, source: { event: 'index' as const, market: 'index' as const } });
const result = (id: string, status: string, leg: ReturnType<typeof legResult>) => ({ requestId: id, type: 'single' as const, status, legs: [leg], failedLegs: [], warnings: [], timings: { totalMs: 1, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: new Date().toISOString() });

function store() {
  const s = Store.memory();
  const bets = new BetStore(s);
  const bet = parseAnyBet({ ...base, market: { kind: 'match_result' }, selection: { side: 'away', team: 'Países Bajos' }, odds: { format: 'decimal', value: 2.1 } });
  bets.upsert(bet, 'RECEIVED', { source_channel: 'MK BETS 🏆' });
  bets.recordResult(bet, result('b1', 'READY', legResult('Países Bajos', 2.1)) as never);
  return { bets };
}

describe('ResultVerifier', () => {
  it('verifies only finished, unsettled, non-bot bets, in one lookup, and records the verdict', async () => {
    const { bets } = store();
    const seen: VerifyItem[][] = [];
    const v = new ResultVerifier(bets, async (items) => { seen.push(items); return items.map((i) => ({ id: i.id, result: 'won', detail: '2-1' })); });
    // event at 18:45; "now" well after it
    const out = await v.run({ now: Date.parse('2026-10-02T06:00:00Z') });
    expect(out).toEqual({ checked: 1, settled: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toMatchObject({ id: 'b1', event: 'Grecia vs. Países Bajos', selection: expect.stringContaining('Países Bajos') });
    // settled → not picked up again
    expect((await v.run({ now: Date.parse('2026-10-02T06:00:00Z') }))).toEqual({ checked: 0, settled: 0 });
  });

  it('does not touch an event that has not ended yet (grace window)', async () => {
    const { bets } = store();
    const v = new ResultVerifier(bets, async () => { throw new Error('should not be called'); });
    expect(await v.run({ now: Date.parse('2026-10-01T19:30:00Z') })).toEqual({ checked: 0, settled: 0 });
  });

  it('leaves "unknown" unsettled (retried later); a lookup error settles nothing', async () => {
    const { bets } = store();
    expect(await new ResultVerifier(bets, async (i) => i.map((x) => ({ id: x.id, result: 'unknown' as const }))).run({ now: Date.parse('2026-10-02T06:00:00Z') })).toEqual({ checked: 1, settled: 0 });
    expect(await new ResultVerifier(bets, async () => { throw new Error('api down'); }).run({ now: Date.parse('2026-10-02T06:00:00Z') })).toEqual({ checked: 1, settled: 0 });
  });

  it('parses the model JSON array, ignoring prose and bad rows', () => {
    const text = 'Busqué los resultados.\n[{"id":"a","result":"won","score":"2-1"},{"id":"b","result":"lost"},{"id":"c","result":"nonsense"},{"result":"won"}]\nListo.';
    expect(parseVerdicts(text)).toEqual([{ id: 'a', result: 'won', detail: '2-1' }, { id: 'b', result: 'lost', detail: undefined }]);
    expect(parseVerdicts('no json here')).toEqual([]);
  });

  it('describes a parlay as the "+"-joined legs', () => {
    const item = toItem({ id: 'p', type: 'parlay', starts_at: null }, [{ sport: 'soccer', market_kind: 'total', line: 2.5, raw_selection: 'Más de 2.5', event_name: 'A vs B' } as never, { sport: 'soccer', market_kind: 'match_result', raw_selection: 'Gana A', event_name: 'A vs B' } as never]);
    expect(item.parlay).toBe(true);
    expect(item.selection).toMatch(/Más de 2\.5.*\+.*Gana A/);
  });
});
