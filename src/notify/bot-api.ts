/**
 * Telegram Bot API notifier (plain fetch + long polling, no extra dependency). Inline buttons only
 * work from a bot, not from a user account — that is why betbot's confirmation buttons could not
 * work. Only the configured admin chat is obeyed; other chats are told their id and ignored.
 */
import type { Logger } from '../observability/logger.js';
import type { Button, ButtonContext, CommandContext, Notifier, TextContext } from './notifier.js';

interface Update {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: { id: number; username?: string }; text?: string };
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { chat: { id: number } } };
}

export class BotApiNotifier implements Notifier {
  readonly kind = 'bot';
  private offset = 0;
  private running = false;
  private abort?: AbortController;
  private cmd?: (c: CommandContext) => Promise<void> | void;
  private btn?: (b: ButtonContext) => Promise<void> | void;
  private txt?: (t: TextContext) => Promise<void> | void;

  constructor(private readonly token: string, private adminChatId: string | undefined, private readonly log: Logger, private readonly fetchImpl: typeof fetch = fetch) {}

  private async api<T = unknown>(method: string, body: Record<string, unknown>, timeoutMs = 10_000, signal?: AbortSignal): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    });
    const j = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`Bot API ${method}: ${j.description}`);
    return j.result;
  }

  async start(): Promise<void> {
    const me = await this.api<{ username: string }>('getMe', {});
    this.log.info(`[bot] @${me.username} ready${this.adminChatId ? '' : ' — send /start to it and set TG_ADMIN_CHAT_ID to the id it replies with'}`);
    this.running = true;
    void this.poll();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort?.abort();
  }

  private async poll(): Promise<void> {
    let backoff = 1000;
    while (this.running) {
      try {
        this.abort = new AbortController();
        const t = setTimeout(() => this.abort?.abort(), 35_000);
        const updates = await this.api<Update[]>('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35_000, this.abort.signal);
        clearTimeout(t);
        backoff = 1000;
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.dispatch(u).catch((e) => this.log.warn(`[bot] handler failed: ${e}`));
        }
      } catch (e) {
        if (!this.running) return;
        this.log.warn(`[bot] polling error: ${e instanceof Error ? e.message : e}`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  private isAdmin(chatId: number | undefined): boolean {
    return !!this.adminChatId && String(chatId) === String(this.adminChatId);
  }

  private async dispatch(u: Update): Promise<void> {
    if (u.message?.text) {
      const chatId = u.message.chat.id;
      if (!this.isAdmin(chatId)) {
        await this.api('sendMessage', { chat_id: chatId, text: `Este chat no está autorizado. chat id: ${chatId} (configúralo en TG_ADMIN_CHAT_ID).` }).catch(() => undefined);
        return;
      }
      const text = u.message.text.trim();
      if (!text.startsWith('/')) {
        if (this.txt) await this.txt({ text, reply: (t) => this.send(t).then(() => undefined) });
        return;
      }
      const [c, ...args] = text.split(/\s+/);
      await this.cmd?.({ command: c!.slice(1).split('@')[0]!.toLowerCase(), args, reply: (t) => this.send(t).then(() => undefined) });
    }
    if (u.callback_query) {
      const q = u.callback_query;
      if (!this.isAdmin(q.message?.chat.id ?? q.from.id)) return;
      await this.btn?.({
        data: q.data ?? '',
        answer: async (t) => { await this.api('answerCallbackQuery', { callback_query_id: q.id, text: t }).catch(() => undefined); },
        reply: (t) => this.send(t).then(() => undefined),
      });
    }
  }

  private markup(buttons?: Button[][]) {
    return buttons?.length ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data.slice(0, 64) }))) } } : {};
  }

  async send(html: string, buttons?: Button[][]): Promise<string | undefined> {
    if (!this.adminChatId) {
      this.log.warn('[bot] TG_ADMIN_CHAT_ID not set: notification not sent');
      return undefined;
    }
    const result = await this.api<{ message_id: number }>('sendMessage', {
      chat_id: this.adminChatId,
      text: html.slice(0, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...this.markup(buttons),
    });
    return String(result.message_id);
  }

  async edit(messageId: string, html: string, buttons?: Button[][]): Promise<void> {
    if (!this.adminChatId) {
      this.log.warn('[bot] TG_ADMIN_CHAT_ID not set: edit not sent');
      return;
    }
    await this.api('editMessageText', {
      chat_id: this.adminChatId,
      message_id: Number(messageId),
      text: html.slice(0, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...this.markup(buttons),
    });
  }

  onCommand(fn: (c: CommandContext) => Promise<void> | void): void {
    this.cmd = fn;
  }

  onButton(fn: (b: ButtonContext) => Promise<void> | void): void {
    this.btn = fn;
  }

  onText(fn: (t: TextContext) => Promise<void> | void): void {
    this.txt = fn;
  }
}
