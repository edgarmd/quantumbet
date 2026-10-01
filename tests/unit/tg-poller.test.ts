import { describe, expect, it } from 'vitest';
import { TelegramPoller } from '../../src/telegram/poller.js';
import type { TgMessage } from '../../src/telegram/model.js';
import type { HistoryOptions } from '../../src/telegram/source.js';

const msg = (chatId: string, messageId: number): TgMessage => ({ chatId, messageId, date: new Date().toISOString(), text: `m${messageId}`, forwarded: false, urls: [] });

function fakeHistory(byChat: Record<string, number[]>) {
  const calls: Array<{ chat: string; opts: HistoryOptions }> = [];
  return {
    calls,
    history: async (chat: string, opts: HistoryOptions) => {
      calls.push({ chat, opts });
      if (chat === 'boom') throw new Error('FLOOD');
      const ids = (byChat[chat] ?? []).filter((id) => id > (opts.minId ?? 0)).sort((a, b) => a - b);
      return (opts.limit === 1 ? ids.slice(-1) : ids.slice(-opts.limit)).map((id) => msg(chat, id));
    },
  };
}

describe('TelegramPoller (read-only safety net for missed push updates)', () => {
  it('delivers only messages newer than the last processed one, then nothing twice', async () => {
    const data = { '-100a': [10, 11, 12] };
    const h = fakeHistory(data);
    const pushed: number[] = [];
    const p = new TelegramPoller({ history: h.history, chats: () => ['-100a'], lastId: () => 10, push: async (m) => { pushed.push(m.messageId); } });
    expect(await p.tick()).toBe(2);
    expect(pushed).toEqual([11, 12]);
    data['-100a'].push(13);
    await p.tick();
    await p.tick();
    expect(pushed).toEqual([11, 12, 13]);
    expect(h.calls.at(-1)!.opts.minId).toBe(13);
  });

  it('starts a never-read chat from its newest message (old history is not re-processed)', async () => {
    const data = { '-100new': [1, 2, 3, 4] };
    const h = fakeHistory(data);
    const pushed: number[] = [];
    const p = new TelegramPoller({ history: h.history, chats: () => ['-100new'], lastId: () => undefined, push: async (m) => { pushed.push(m.messageId); } });
    await p.tick();
    expect(pushed).toEqual([]);
    data['-100new'].push(5);
    await p.tick();
    expect(pushed).toEqual([5]);
  });

  it('keeps polling the other chats when one fails, and records the error', async () => {
    const h = fakeHistory({ ok: [1, 2] });
    const pushed: string[] = [];
    const p = new TelegramPoller({ history: h.history, chats: () => ['boom', 'ok'], lastId: () => 0, push: async (m) => { pushed.push(`${m.chatId}:${m.messageId}`); } });
    await p.tick();
    expect(pushed).toEqual(['ok:1', 'ok:2']);
    expect(p.stats.errors).toBe(1);
    expect(p.stats.lastError).toMatch(/FLOOD/);
    expect(p.stats.lastOkAt).toBeUndefined();
  });

  it('follows the current chat list (folder sync) on every pass', async () => {
    let chats = ['a'];
    const h = fakeHistory({ a: [1], b: [7, 8] });
    const p = new TelegramPoller({ history: h.history, chats: () => chats, lastId: (c) => (c === 'b' ? 7 : 0), push: async () => {} });
    await p.tick();
    chats = ['b'];
    await p.tick();
    expect(h.calls.map((c) => c.chat)).toEqual(['a', 'b']);
  });
});
