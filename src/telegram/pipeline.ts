/**
 * Telegram pipeline (read-only source → pick contexts):
 *
 *   message (live push or incremental history) ─► local cache (dedup) ─► album merge
 *     ─► Message Classifier (< 1 ms, every message)
 *     ─► photos only if needed: download ─► hash (re-posts skipped) ─► local OCR ─► image triage
 *     ─► Conversation Context Window (intro / image / odds / stake → one pick)
 *     ─► TipUnit for the orchestrator (transcript + bet-like images + OCR text)
 *
 * Nothing expensive runs for PROMO / RESULT / CHATTER. Stale messages (catch-up after downtime)
 * are cached and classified but never prepared automatically.
 */
import crypto from 'node:crypto';
import type { TipImage } from '../interpret/interpreter.js';
import type { Logger } from '../observability/logger.js';
import { silentLogger } from '../observability/logger.js';
import { triageImage, type Triage } from '../ocr/triage.js';
import type { OcrEngine } from '../ocr/vision.js';
import type { TelegramStore } from '../store/telegram.js';
import { classifyMessage, type Classification } from './classifier.js';
import { ContextBuilder, DEFAULT_CONTEXT, transcript, type ContextOptions, type ConversationContext } from './context.js';
import type { TipUnit } from './listener.js';
import { hasPhoto, mergeAlbum, photosOf, type TgMessage } from './model.js';
import { signature } from './patterns.js';
import type { MessageSource } from './source.js';

export interface PipelineOptions {
  context: ContextOptions;
  /** Messages older than this are never prepared automatically (catch-up / history). */
  maxAgeMs: number;
  albumDebounceMs: number;
  /** Dry-run: process historical messages as if live (never auto-prepared by the orchestrator). */
  historical?: boolean;
  /** Canal silenciado en el plan del día (`qb plan silenciar`): el mensaje se guarda pero no se clasifica, ni OCR, ni modelo. */
  isMuted?: (chatId: string) => boolean;
}

export const DEFAULT_PIPELINE: PipelineOptions = { context: DEFAULT_CONTEXT, maxAgeMs: 15 * 60_000, albumDebounceMs: 400 };

export interface MessageTrace {
  message: TgMessage;
  cls: Classification;
  triage?: Triage;
  ocrMs?: number;
  downloadMs?: number;
  duplicateOf?: string;
  stale?: boolean;
}

export interface PipelineUnit extends TipUnit {
  context: ConversationContext;
  reason: string;
  stale: boolean;
  timings: Record<string, number>;
}

export class TelegramPipeline {
  readonly traces = new Map<string, MessageTrace>();
  private readonly builder: ContextBuilder;
  private albums = new Map<string, { parts: TgMessage[]; timer: NodeJS.Timeout }>();
  private ocrText = new Map<string, string>();
  private images = new Map<string, TipImage>();
  private queue: Promise<unknown> = Promise.resolve();
  stats = { messages: 0, duplicates: 0, muted: 0, labels: {} as Record<string, number>, imagesDownloaded: 0, imagesSkipped: 0, contexts: 0 };

  constructor(
    private readonly source: MessageSource,
    private readonly tg: TelegramStore,
    private readonly ocr: OcrEngine,
    private readonly onUnit: (u: PipelineUnit) => void | Promise<void>,
    private readonly opts: PipelineOptions = DEFAULT_PIPELINE,
    private readonly log: Logger = silentLogger,
    private readonly clock: () => number = Date.now,
  ) {
    this.builder = new ContextBuilder((e) => { void this.emit(e.ctx, e.reason); }, opts.context, clock);
  }

  private key(m: Pick<TgMessage, 'chatId' | 'messageId'>): string {
    return `${m.chatId}:${m.messageId}`;
  }

  /** Feed one message (live or historical). Serialized per pipeline to keep chronological order. */
  push(m: TgMessage, edited = false): Promise<void> {
    const job = this.queue.then(() => this.ingest(m, edited));
    this.queue = job.catch((e) => this.log.warn(`[telegram] pipeline error: ${e}`));
    return job;
  }

  /** Wait until every queued message was processed and pending contexts emitted. */
  async drain(): Promise<void> {
    for (const [g, a] of this.albums) { clearTimeout(a.timer); this.albums.delete(g); await this.push(mergeAlbum(a.parts)); }
    await this.queue;
    this.builder.flushAll();
    await this.queue;
  }

  private async ingest(m: TgMessage, edited: boolean): Promise<void> {
    if (edited) {
      // tipsters fix odds/stakes by editing: keep the new text, re-classify, and let a recent pick absorb it
      this.tg.updateText(m.chatId, m.messageId, m.text, m.editDate);
    } else if (m.parts) {
      // an album merged below: every part already went through the dedup when it arrived, and the merged
      // message carries the first part's id — saving it again always "existed" and dropped every album
    } else if (!this.tg.saveMessage(m, this.source.kind)) {
      this.stats.duplicates++;
      return;
    }
    if (m.groupedId && !m.parts) {
      const a = this.albums.get(m.groupedId);
      if (a) { a.parts.push(m); clearTimeout(a.timer); }
      const parts = a?.parts ?? [m];
      const timer = setTimeout(() => { this.albums.delete(m.groupedId!); void this.push(mergeAlbum(parts)); }, this.opts.albumDebounceMs);
      timer.unref?.();
      this.albums.set(m.groupedId, { parts, timer });
      return;
    }
    await this.process(m);
  }

  private async process(m: TgMessage): Promise<void> {
    if (this.opts.isMuted?.(m.chatId)) { this.stats.muted++; return; }
    const t0 = performance.now();
    this.stats.messages++;
    const validated = this.tg.validatedSignatures(m.chatId).has(signature(m));
    const cls = classifyMessage(m, { validatedPattern: validated });
    const classifyMs = performance.now() - t0;
    this.stats.labels[cls.label] = (this.stats.labels[cls.label] ?? 0) + 1;
    this.tg.classify(m.chatId, m.messageId, cls);
    const trace: MessageTrace = { message: m, cls, stale: !this.opts.historical && this.clock() - Date.parse(m.date) > this.opts.maxAgeMs };
    this.traces.set(this.key(m), trace);
    if (this.traces.size > 5000) this.traces.delete(this.traces.keys().next().value!);
    (trace as { classifyMs?: number }).classifyMs = classifyMs;

    let betLike = false;
    if (hasPhoto(m) && (cls.label === 'IMAGE' || cls.label === 'BET' || cls.label === 'FRAGMENT')) {
      betLike = await this.examineImages(m, trace, cls);
    } else if (hasPhoto(m)) {
      this.stats.imagesSkipped++; // PROMO / RESULT / CHATTER photos: never downloaded
    }
    if (cls.label === 'BET' && hasPhoto(m) && trace.triage?.verdict === 'PROOF') {
      // a caption that reads like a pick on top of a profit screenshot → advertising
      trace.cls = { ...cls, label: 'PROMO', reasons: [...cls.reasons, 'profit screenshot'] };
      this.tg.classify(m.chatId, m.messageId, trace.cls);
      return;
    }
    this.builder.add(m, trace.cls, betLike, (trace.triage?.odds.length ?? 0) > 0);
  }

  /** Download → hash (skip re-posts) → OCR → triage. Returns true when the image looks like a pick. */
  private async examineImages(m: TgMessage, trace: MessageTrace, cls: Classification): Promise<boolean> {
    let best: Triage | undefined;
    const texts: string[] = [];
    for (const p of photosOf(m)) {
      const s = performance.now();
      const buf = await this.source.image(m, p.messageId).catch(() => undefined);
      trace.downloadMs = (trace.downloadMs ?? 0) + (performance.now() - s);
      if (!buf) continue;
      this.stats.imagesDownloaded++;
      const hash = crypto.createHash('sha1').update(buf).digest('hex');
      const seen = this.tg.imageSeen(hash);
      if (seen && !(seen.chat_id === m.chatId && seen.message_id === m.messageId)) {
        trace.duplicateOf = `${seen.chat_id}:${seen.message_id}`;
        texts.push(seen.ocr_text ?? '');
        continue; // the same screenshot re-posted: its pick was already handled
      }
      const o = await this.ocr.recognize(buf);
      trace.ocrMs = (trace.ocrMs ?? 0) + o.ms;
      this.tg.setOcr(m.chatId, m.messageId, hash, o.text);
      texts.push(o.text);
      const recent = this.tg.recent(m.chatId, new Date(Date.parse(m.date) - 5 * 60_000).toISOString(), m.messageId, 3);
      const t = triageImage(o, { captionBetLike: cls.label === 'BET' || cls.features.intro, contextBetLike: recent.some((r) => r.classification === 'FRAGMENT' || r.classification === 'BET') });
      if (!best || t.score > best.score) best = t;
      this.images.set(`${m.chatId}:${p.messageId}`, { data: buf, mediaType: 'image/jpeg' });
    }
    trace.triage = best;
    if (texts.length) this.ocrText.set(this.key(m), texts.filter(Boolean).join('\n'));
    if (trace.duplicateOf && !best) return false;
    return best?.verdict === 'BET' || (best?.verdict === 'UNSURE' && (cls.label === 'BET' || cls.features.intro));
  }

  private async emit(ctx: ConversationContext, reason: string): Promise<void> {
    this.stats.contexts++;
    const primary = ctx.messages.find((x) => x.role === 'primary')!;
    const ocrByMessage = new Map<number, string>();
    const images: TipImage[] = [];
    const imagePaths: string[] = [];
    for (const cm of ctx.messages) {
      const o = this.ocrText.get(this.key(cm.message));
      if (o) ocrByMessage.set(cm.message.messageId, o);
      const trace = this.traces.get(this.key(cm.message));
      if (trace?.triage && trace.triage.verdict !== 'BET' && trace.triage.verdict !== 'UNSURE') continue;
      for (const p of photosOf(cm.message)) {
        const img = this.images.get(`${cm.message.chatId}:${p.messageId}`);
        if (img) images.push(img);
        if (p.media.file) imagePaths.push(p.media.file);
      }
    }
    const traces = ctx.messages.map((x) => this.traces.get(this.key(x.message)));
    const stale = traces.some((t) => t?.stale);
    const timings: Record<string, number> = {
      classify: +traces.reduce((a, t) => a + ((t as { classifyMs?: number } | undefined)?.classifyMs ?? 0), 0).toFixed(2),
      download: Math.round(traces.reduce((a, t) => a + (t?.downloadMs ?? 0), 0)),
      ocr: Math.round(traces.reduce((a, t) => a + (t?.ocrMs ?? 0), 0)),
      context: Math.max(0, (ctx.emittedAt ?? this.clock()) - ctx.openedAt),
      lag: Math.max(0, this.clock() - Date.parse(primary.message.date)),
    };
    this.tg.attach(ctx.chatId, ctx.messages.map((x) => x.message.messageId), ctx.id);
    const text = transcript(ctx, ocrByMessage);
    try {
      await this.onUnit({
        channelId: ctx.chatId,
        channelName: ctx.chatTitle,
        messageIds: ctx.messages.map((x) => x.message.messageId),
        text,
        transcript: text,
        images,
        imagePaths,
        original: { text: ctx.messages.map((x) => x.message.text?.trim()).filter(Boolean).join('\n\n') || undefined, photos: images },
        receivedAt: primary.message.date,
        context: ctx,
        reason,
        stale,
        timings,
        classified: true,
        betId: undefined,
      });
    } catch (e) {
      this.log.warn(`[telegram] unit handling failed: ${e}`);
    }
  }

  /** Record the format of a confirmed pick for this chat (status DETECTED until a human validates it). */
  learnPattern(ctx: ConversationContext): void {
    const primary = ctx.messages.find((x) => x.role === 'primary');
    if (!primary) return;
    this.tg.recordPattern(ctx.chatId, signature(primary.message), hasPhoto(primary.message) ? 'image' : 'text', { messageId: primary.message.messageId, text: primary.message.text.slice(0, 400) });
  }
}
