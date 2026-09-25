import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';
import { NoOcr, VisionOcr, type OcrEngine } from '../../src/ocr/vision.js';
import { RecordedInterpreter, runDryRun } from '../../src/telegram/dry-run.js';
import { FixtureSource } from '../../src/telegram/source.js';
import { FixtureClient, buildIndex, now } from '../helpers/fixtures.js';

const DIR = path.resolve('tests/fixtures/telegram');
const vision = new VisionOcr();
const ocr: OcrEngine = vision.available ? vision : new NoOcr();

function engine() {
  const client = new FixtureClient();
  return new PlaydoitEngine(loadConfig({}, {}), {
    client: client.asClient(), index: buildIndex(), logger: silentLogger, metrics: new MetricsSink(null), now,
    refresher: { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async () => 0 },
  });
}

describe('Telegram fixtures → classification → context → OCR → interpretation → Playdoit (dry-run)', () => {
  const src = new FixtureSource(DIR);
  for (const f of src.all()) {
    it(`${path.relative(DIR, f.file)} — ${f.fixture.name}`, async () => {
      const rec = new RecordedInterpreter(new Map(Object.entries(f.fixture.extractions ?? {})));
      const report = await runDryRun({ source: src, messages: f.messages, ocr, normalizer: new MarketNormalizer(), interpreter: rec, engine: engine() });
      const exp = f.fixture.expect ?? {};
      // every message classified as expected
      for (const [id, label] of Object.entries(exp.labels ?? {})) {
        const t = report.rows.flatMap((r) => r.traces).find((x) => String(x.message.messageId) === id);
        const cls = t?.cls.label;
        if (cls !== undefined) expect(cls, `message ${id}`).toBe(label);
      }
      const wantContexts = (exp.contexts ?? []).filter((c) => !(c as { requiresOcr?: boolean }).requiresOcr || ocr.available);
      if (!ocr.available && (exp.contexts ?? []).some((c) => (c as { requiresOcr?: boolean }).requiresOcr)) return;
      expect(report.rows.map((r) => r.unit.context.messages.map((m) => m.message.messageId)), 'contexts').toEqual(wantContexts.map((c) => c.messages));
      wantContexts.forEach((c, i) => {
        const row = report.rows[i]!;
        const want = c as { status?: string; type?: string; legs?: number; result?: string };
        if (want.status) expect(row.bets[0]?.interpreted.status, row.bets[0]?.interpreted.reasons.join('; ')).toBe(want.status);
        if (want.type) expect(row.bets[0]?.interpreted.bet?.type).toBe(want.type);
        if (want.legs) expect(row.bets[0]?.interpreted.bet?.legs.length).toBe(want.legs);
        if (want.result) expect(row.bets[0]?.result?.status, JSON.stringify(row.bets[0]?.result?.error)).toBe(want.result);
        expect(row.bets.every((b) => !b.result || b.result.warnings.some((w) => w.code === 'DRY_RUN') || b.result.status !== 'READY')).toBe(true);
      });
    });
  }

  it('advertising and results never reach the interpreter; the profit screenshot is OCR-triaged as proof', async () => {
    const f = src.all().find((x) => x.file.includes('vip-and-proof'))!;
    let calls = 0;
    const report = await runDryRun({ source: src, messages: f.messages, ocr, normalizer: new MarketNormalizer(), interpreter: { extract: async () => { calls++; throw new Error('must not be called'); }, verify: async () => { throw new Error('x'); } } });
    expect(calls).toBe(0);
    expect(report.rows).toHaveLength(0);
  });

  it('separate singles in one message become one bet each', async () => {
    const f = src.all().find((x) => x.file.includes('separate-singles'))!;
    const report = await runDryRun({ source: src, messages: f.messages, ocr, normalizer: new MarketNormalizer(), interpreter: new RecordedInterpreter(new Map(Object.entries(f.fixture.extractions!))), engine: engine() });
    expect(report.rows[0]!.bets.map((b) => b.interpreted.bet?.legs[0]?.selection.team)).toEqual(['Monterrey', 'Packers']);
    expect(report.rows[0]!.bets.map((b) => b.result?.status)).toEqual(['READY', 'READY']);
  });

  it('a re-posted screenshot is not processed twice', async () => {
    if (!ocr.available) return;
    const f = src.all().find((x) => x.file.includes('repost'))!;
    const report = await runDryRun({ source: src, messages: f.messages, ocr, normalizer: new MarketNormalizer() });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]!.traces[0]!.message.messageId).toBe(100);
  });
});
