/**
 * Conversation Context Window — groups the messages that together form ONE pick.
 *
 *   A "Vamos con este partido"   (FRAGMENT: intro)     ┐
 *   B [imagen]                   (IMAGE → triage BET)  ├─ one context
 *   C "Cuota 1.85"               (FRAGMENT: odds)      │
 *   D "Stake 3/10"               (FRAGMENT: stake)     ┘
 *
 * Per chat it keeps only the last few classified messages in memory (never re-reads history):
 *   - a BET/IMAGE-BET opens a context with the preceding fragments within `lookbackMs`, stopping at
 *     a boundary (RESULT, PROMO, another pick);
 *   - an incomplete pick (no odds/stake yet) waits up to `settleMs` for the following fragments; a
 *     complete one is emitted at once;
 *   - fragments that arrive after emission within `supplementMs` update the same context (the
 *     orchestrator re-interprets it under the same bet id);
 *   - RESULT / PROMO / CHATTER never open a context.
 */
import type { Classification } from './classifier.js';
import type { TgMessage } from './model.js';

export interface ContextMessage {
  message: TgMessage;
  cls: Classification;
  role: 'before' | 'primary' | 'after';
  /** OCR read odds in this message's image(s). */
  ocrOdds?: boolean;
}

export interface ConversationContext {
  id: string;
  chatId: string;
  chatTitle?: string;
  primaryId: number;
  messages: ContextMessage[];
  openedAt: number;
  emittedAt?: number;
  /** Set when re-emitted because new fragments arrived. */
  revision: number;
}

export interface ContextOptions {
  lookbackMs: number;
  maxBefore: number;
  settleMs: number;
  supplementMs: number;
}

export const DEFAULT_CONTEXT: ContextOptions = { lookbackMs: 10 * 60_000, maxBefore: 4, settleMs: 4000, supplementMs: 3 * 60_000 };

interface Entry {
  message: TgMessage;
  cls: Classification;
  /** Image triage says this photo is a pick. */
  betLike: boolean;
  ocrOdds: boolean;
}

interface ChatState {
  recent: Entry[];
  pending?: { ctx: ConversationContext; timer?: NodeJS.Timeout };
  last?: ConversationContext;
}

export type ContextEvent = { type: 'emit'; ctx: ConversationContext; reason: 'complete' | 'settled' | 'supplement' | 'flush' };

const at = (m: TgMessage) => Date.parse(m.date);

/** Does the context already carry what a pick needs (odds, and the pick itself)? */
export function isComplete(ctx: ConversationContext): boolean {
  const f = ctx.messages.map((m) => m.cls.features);
  const pickImage = ctx.messages.some((m) => m.role === 'primary' && m.cls.features.photo);
  const odds = f.some((x) => x.odds) || ctx.messages.some((m) => m.ocrOdds);
  const pick = f.some((x) => x.matchup || x.market) || pickImage;
  return pick && (odds || pickImage && f.some((x) => x.odds || x.stake));
}

export class ContextBuilder {
  private chats = new Map<string, ChatState>();
  private seq = 0;

  constructor(private readonly emit: (e: ContextEvent) => void, private readonly opts: ContextOptions = DEFAULT_CONTEXT, private readonly clock: () => number = Date.now) {}

  private state(chatId: string): ChatState {
    let s = this.chats.get(chatId);
    if (!s) this.chats.set(chatId, (s = { recent: [] }));
    return s;
  }

  /**
   * Feed one classified message (in chronological order). `betLike` = image triage verdict BET
   * (only meaningful for photos).
   */
  add(message: TgMessage, cls: Classification, betLike = false, ocrOdds = false): void {
    const s = this.state(message.chatId);
    // the settle window is measured in MESSAGE time (works for live and historical replay alike)
    if (s.pending) {
      const p = s.pending.ctx.messages.find((x) => x.role === 'primary')!;
      if (at(message) - at(p.message) > this.opts.settleMs) this.flushPending(s, 'settled');
    }
    if (s.last && at(message) - at(s.last.messages.find((x) => x.role === 'primary')!.message) > this.opts.supplementMs) s.last = undefined;
    const entry: Entry = { message, cls, betLike, ocrOdds };
    s.recent.push(entry);
    if (s.recent.length > 20) s.recent.shift();
    const now = this.clock();
    const opensPick = cls.label === 'BET' || (cls.label === 'IMAGE' && betLike);

    if (opensPick) {
      // a new pick closes a pending one (emit it as is)
      if (s.pending) this.flushPending(s, 'settled');
      const ctx = this.open(s, entry);
      if (isComplete(ctx)) this.doEmit(s, ctx, 'complete');
      else {
        s.pending = { ctx };
        s.pending.timer = setTimeout(() => this.flushPending(s, 'settled'), this.opts.settleMs);
        s.pending.timer.unref?.();
      }
      return;
    }

    if (cls.label === 'FRAGMENT' || (cls.label === 'IMAGE' && !betLike && s.pending)) {
      if (s.pending) {
        s.pending.ctx.messages.push({ message, cls, role: 'after', ocrOdds });
        if (isComplete(s.pending.ctx)) this.flushPending(s, 'complete');
        return;
      }
      const last = s.last;
      if (last && cls.label === 'FRAGMENT' && (cls.features.odds || cls.features.stake)) {
        last.messages.push({ message, cls, role: 'after' });
        last.revision++;
        this.doEmit(s, last, 'supplement');
      }
      return;
    }
    // RESULT / PROMO / CHATTER: boundaries — they close the window for supplements
    if (cls.label === 'RESULT' || cls.label === 'PROMO') s.last = undefined;
  }

  private open(s: ChatState, primary: Entry): ConversationContext {
    const before: ContextMessage[] = [];
    const t0 = at(primary.message);
    for (let i = s.recent.length - 2; i >= 0 && before.length < this.opts.maxBefore; i--) {
      const e = s.recent[i]!;
      if (t0 - at(e.message) > this.opts.lookbackMs) break;
      if (e.cls.label === 'RESULT' || e.cls.label === 'PROMO' || e.cls.label === 'BET' || (e.cls.label === 'IMAGE' && e.betLike)) break;
      // intros / odds / stakes before the pick belong to it; greetings and chatter do not
      if (e.cls.label === 'FRAGMENT') before.unshift({ message: e.message, cls: e.cls, role: 'before' });
      else if (e.cls.label === 'CHATTER') break;
    }
    const trimmed = before;
    return {
      id: `${primary.message.chatId}:${primary.message.messageId}`,
      chatId: primary.message.chatId,
      chatTitle: primary.message.chatTitle,
      primaryId: primary.message.messageId,
      messages: [...trimmed, { message: primary.message, cls: primary.cls, role: 'primary', ocrOdds: primary.ocrOdds }],
      openedAt: this.clock(),
      revision: 0,
    };
  }

  private flushPending(s: ChatState, reason: 'complete' | 'settled' | 'flush'): void {
    const p = s.pending;
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    s.pending = undefined;
    this.doEmit(s, p.ctx, reason);
  }

  private doEmit(s: ChatState, ctx: ConversationContext, reason: ContextEvent['reason']): void {
    ctx.emittedAt = this.clock();
    s.last = ctx;
    // a snapshot: later fragments update `s.last`, never what was already handed out
    this.emit({ type: 'emit', ctx: { ...ctx, messages: [...ctx.messages] }, reason });
  }

  /** Emit every pending context now (end of a historical batch, shutdown). */
  flushAll(): void {
    for (const s of this.chats.values()) this.flushPending(s, 'flush');
  }
}

/** Plain transcript for the interpreter: one line per message with its role. */
export function transcript(ctx: ConversationContext, ocrByMessage: Map<number, string> = new Map()): string {
  const lines: string[] = [];
  let img = 0;
  for (const m of ctx.messages) {
    const time = new Date(m.message.date).toISOString().slice(11, 16);
    const photos = m.message.photos?.length ? m.message.photos.length : m.cls.features.photo ? 1 : 0;
    const tags = [m.role === 'primary' ? 'PRINCIPAL' : m.role === 'before' ? 'anterior' : 'posterior'];
    for (let i = 0; i < photos; i++) tags.push(`imagen ${++img}`);
    lines.push(`[#${m.message.messageId} · ${time} · ${tags.join(' · ')}] ${m.message.text || '(sin texto)'}`);
  }
  const ocr = ctx.messages.map((m) => ocrByMessage.get(m.message.messageId)).filter((x): x is string => !!x?.trim());
  if (ocr.length) lines.push('', 'Texto leído por OCR en las imágenes (puede tener errores de lectura):', ...ocr.map((t, i) => `--- imagen ${i + 1} ---\n${t}`));
  return lines.join('\n');
}
