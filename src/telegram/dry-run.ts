/**
 * Dry-run / practice: historical messages (or fixtures) → classification → context → OCR →
 * interpretation → normalization → Playdoit resolution (→ optionally the real betslip) → STOP.
 * A real bet is never placed. Uses an in-memory Telegram store so practising never changes the live
 * listener's state (processed offsets, caches).
 */
import type { PlaydoitEngine } from '../engine/engine.js';
import type { Interpreter, TipInput } from '../interpret/interpreter.js';
import { ExtractionSchema, type Extraction } from '../interpret/schema.js';
import { extractionToBet, type InterpretedBet } from '../interpret/to-bet.js';
import type { MarketNormalizer } from '../markets/normalizer.js';
import type { BetResult } from '../model/result.js';
import type { OcrEngine } from '../ocr/vision.js';
import { Store } from '../store/db.js';
import { TelegramStore } from '../store/telegram.js';
import type { MessageTrace, PipelineUnit } from './pipeline.js';
import { DEFAULT_PIPELINE, TelegramPipeline } from './pipeline.js';
import type { MessageSource } from './source.js';
import type { TgMessage } from './model.js';

/** Replays recorded interpreter outputs (fixtures) — no API call. Keyed by context primary message id. */
export class RecordedInterpreter implements Interpreter {
  constructor(private readonly byPrimary: Map<string, unknown>) {}
  async extract(input: TipInput) {
    const key = (input as TipInput & { key?: string }).key ?? '';
    const x = this.byPrimary.get(key);
    if (!x) return { extraction: ExtractionSchema.parse({ is_bet: false, bet_type: 'unknown', legs: [], combined_odds_raw: null, stake_raw: null, units: null, overall_confidence: 0, ambiguity_reasons: ['no recorded extraction for this context'] }), ms: 0 };
    return { extraction: ExtractionSchema.parse(x), ms: 0 };
  }
  async verify() {
    return { verification: { matches: true, confidence: 1, discrepancies: [] }, ms: 0 };
  }
}

export interface DryRunRow {
  unit: PipelineUnit;
  traces: MessageTrace[];
  extraction?: Extraction;
  /** One per bet (a message with several independent singles yields several). */
  bets: Array<{ interpreted: InterpretedBet; result?: BetResult }>;
  error?: string;
  timings: Record<string, number>;
  kind: { media: 'text' | 'image'; bet?: 'single' | 'parlay' };
}

export interface DryRunReport {
  rows: DryRunRow[];
  labels: Record<string, number>;
  messages: number;
  imagesDownloaded: number;
  imagesSkipped: number;
}

export interface DryRunOptions {
  source: MessageSource;
  /** Messages to replay, in chronological order per chat. */
  messages: TgMessage[];
  ocr: OcrEngine;
  normalizer: MarketNormalizer;
  interpreter?: Interpreter;
  engine?: PlaydoitEngine;
  /** Put the resolved bet in the real betslip (headed browser) and empty it again. */
  slip?: boolean;
  onRow?: (r: DryRunRow) => void;
}

export async function runDryRun(o: DryRunOptions): Promise<DryRunReport> {
  const tg = new TelegramStore(Store.memory());
  const units: PipelineUnit[] = [];
  const pipeline = new TelegramPipeline(o.source, tg, o.ocr, (u) => { units.push(u); }, { ...DEFAULT_PIPELINE, historical: true, context: { ...DEFAULT_PIPELINE.context, settleMs: 0 } });
  for (const m of o.messages) await pipeline.push(m);
  await pipeline.drain();
  // supplements re-emit the same context: keep only its latest revision
  const latest = new Map<string, PipelineUnit>();
  for (const u of units) latest.set(u.context.id, u);
  const rows: DryRunRow[] = [];
  for (const u of latest.values()) {
    const traces = u.context.messages.map((m) => pipeline.traces.get(`${m.message.chatId}:${m.message.messageId}`)).filter((t): t is MessageTrace => !!t);
    const row: DryRunRow = { unit: u, traces, bets: [], timings: { ...u.timings }, kind: { media: u.images.length ? 'image' : 'text' } };
    if (o.interpreter) {
      try {
        const input = { text: u.text, transcript: u.transcript, images: u.images, key: String(u.context.primaryId) } as TipInput;
        const x = await o.interpreter.extract(input);
        row.extraction = x.extraction;
        row.timings.extract = x.ms;
        const s = performance.now();
        const parts: Extraction[] = x.extraction.separate_singles && x.extraction.legs.length > 1
          ? x.extraction.legs.map((l) => ({ ...x.extraction, bet_type: 'single' as const, separate_singles: false, legs: [l], combined_odds_raw: null }))
          : [x.extraction];
        for (const [i, part] of parts.entries()) {
          const interpreted = extractionToBet(part, o.normalizer, { requestId: `dry-${u.context.id}${parts.length > 1 ? `-${i + 1}` : ''}`, receivedAt: u.receivedAt, sourceText: u.transcript });
          row.bets.push({ interpreted });
        }
        row.timings.normalize = +(performance.now() - s).toFixed(2);
        const first = row.bets[0]?.interpreted.bet;
        if (first) row.kind.bet = parts.length > 1 ? 'single' : first.type;
        if (o.engine) {
          for (const b of row.bets) {
            if (!b.interpreted.bet) continue;
            const r = await o.engine.prepareBet(b.interpreted.bet, { dryRun: !o.slip });
            b.result = r;
            for (const [k, v] of Object.entries(r.timings.stages)) row.timings[k] = (row.timings[k] ?? 0) + v;
            row.timings.engine = (row.timings.engine ?? 0) + r.timings.totalMs;
            if (o.slip && r.status === 'READY') await o.engine.clearSlipFor(r.requestId);
          }
        }
      } catch (e) {
        row.error = e instanceof Error ? e.message : String(e);
      }
    }
    rows.push(row);
    o.onRow?.(row);
  }
  return { rows, labels: pipeline.stats.labels, messages: pipeline.stats.messages, imagesDownloaded: pipeline.stats.imagesDownloaded, imagesSkipped: pipeline.stats.imagesSkipped };
}
