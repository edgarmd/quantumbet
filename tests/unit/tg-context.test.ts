import { describe, expect, it } from 'vitest';
import { classifyMessage } from '../../src/telegram/classifier.js';
import { ContextBuilder, transcript, type ContextEvent } from '../../src/telegram/context.js';
import { extractUrls, type TgMessage } from '../../src/telegram/model.js';

let clock = 0;
const T0 = Date.parse('2026-09-25T16:00:00Z');
const m = (id: number, text: string, sec: number, photo = false): TgMessage => ({ chatId: '-100', messageId: id, date: new Date(T0 + sec * 1000).toISOString(), text, forwarded: false, urls: extractUrls(text), media: photo ? { kind: 'photo' } : undefined });

function run(msgs: Array<[TgMessage, boolean?]>, settleMs = 50) {
  const out: ContextEvent[] = [];
  const b = new ContextBuilder((e) => out.push(e), { lookbackMs: 600_000, maxBefore: 4, settleMs, supplementMs: 180_000 }, () => clock);
  for (const [msg, betLike] of msgs) { clock = Date.parse(msg.date); b.add(msg, classifyMessage(msg), betLike); }
  return { out, b };
}

describe('conversation context', () => {
  it('intro + image + odds + stake → ONE pick (A, B, C, D)', async () => {
    const { out } = run([[m(1, 'Vamos con este partido', 0)], [m(2, '', 5, true), true], [m(3, 'Cuota 1.85', 20)], [m(4, 'Stake 3/10', 30)]], 60_000);
    await new Promise((r) => setTimeout(r, 80));
    const ids = out.map((e) => e.ctx.messages.map((x) => x.message.messageId));
    expect(ids[0]).toEqual([1, 2, 3]); // complete once the odds arrive (image + odds)
    expect(out.at(-1)!.reason).toBe('supplement'); // stake arrives right after → same context updated
    expect(out.at(-1)!.ctx.messages.map((x) => x.message.messageId)).toEqual([1, 2, 3, 4]);
    expect(new Set(out.map((e) => e.ctx.id)).size).toBe(1);
  });

  it('a fragment that arrives after the settle window updates the emitted pick (supplement)', () => {
    const { out } = run([[m(1, 'Xolos vs Atlas más de 2.5', 0)], [m(2, 'Cuota 1.72', 30)]], 4000);
    expect(out.map((e) => e.reason)).toEqual(['settled', 'supplement']);
    expect(out[1]!.ctx.messages.map((x) => x.message.messageId)).toEqual([1, 2]);
    expect(out[0]!.ctx.id).toBe(out[1]!.ctx.id);
  });

  it('ad → pick → result are separated; the ad never joins the pick', () => {
    const { out } = run([[m(1, '🔥 ÚNETE AL VIP 🔥 precio especial, cupos limitados, escríbeme por DM', 0)], [m(2, 'Monterrey ML @ 2.00 stake 2u', 60)], [m(3, '✅ GANADA cobramos', 7200)]]);
    expect(out).toHaveLength(1);
    expect(out[0]!.ctx.messages.map((x) => x.message.messageId)).toEqual([2]);
    expect(out[0]!.reason).toBe('complete');
  });

  it('an incomplete pick waits for fragments, then is emitted as is after the settle time', async () => {
    const { out } = run([[m(1, 'Xolos vs Atlas más de 2.5', 0)]], 40);
    expect(out).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 70));
    expect(out).toHaveLength(1);
    expect(out[0]!.reason).toBe('settled');
  });

  it('a profit screenshot (not bet-like) does not open a context; two picks stay separate', () => {
    const { out, b } = run([[m(1, '', 0, true), false], [m(2, 'Monterrey ML @ 2.00', 10)], [m(3, 'Celtics -5.5 @1.91 stake 1', 20)]]);
    b.flushAll();
    expect(out.map((e) => e.ctx.primaryId)).toEqual([2, 3]);
  });

  it('transcript marks roles, images and OCR text', () => {
    const { out } = run([[m(1, 'Vamos con este', 0)], [m(2, '', 5, true), true], [m(3, 'Cuota 1.85', 9)]]);
    const t = transcript(out[0]!.ctx, new Map([[2, 'Atlante vs Monterrey\nMonterrey +100']]));
    expect(t).toMatch(/\[#1 · \d\d:\d\d · anterior\] Vamos con este/);
    expect(t).toMatch(/PRINCIPAL · imagen 1/);
    expect(t).toMatch(/--- imagen 1 ---\nAtlante vs Monterrey/);
  });
});
