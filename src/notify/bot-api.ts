/**
 * Telegram Bot API notifier (plain fetch + long polling, no extra dependency). Inline buttons only
 * work from a bot, not from a user account — that is why betbot's confirmation buttons could not
 * work. Only the configured admin chat is obeyed; other chats are told their id and ignored.
 */
import { createHash } from 'node:crypto';
import type { Logger } from '../observability/logger.js';
import { sourceCaption, type Button, type ButtonContext, type CommandContext, type Notifier, type SendOptions, type SourceMessage, type TextContext } from './notifier.js';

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

  /**
   * Sondeo largo. Cada vuelta tiene SU controlador y su temporizador, y el temporizador se limpia siempre (finally). Antes, si una vuelta
   * fallaba («fetch failed»), su temporizador seguía vivo y abortaba la vuelta siguiente, y esa la siguiente…: una cadena sin fin de
   * «This operation was aborted» (~110 por hora, 2026-11-06 → 09) que dejaba los botones respondiendo hasta un minuto tarde.
   */
  private async poll(): Promise<void> {
    let backoff = 1000;
    let conflictWarned = 0;
    while (this.running) {
      const ctrl = new AbortController();
      this.abort = ctrl;
      const t = setTimeout(() => ctrl.abort(), 35_000);
      try {
        const updates = await this.api<Update[]>('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35_000, ctrl.signal);
        backoff = 1000;
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.dispatch(u).catch((e) => this.log.warn(`[bot] handler failed: ${e}`));
        }
      } catch (e) {
        if (!this.running) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (/Conflict/i.test(msg)) {
          // otro proceso (otra Mac, otro `qb run`) usa el MISMO bot: cada uno manda sus tarjetas → duplicadas
          if (Date.now() - conflictWarned > 60 * 60_000) {
            conflictWarned = Date.now();
            this.log.warn('[bot] OTRO proceso está usando este mismo bot (Conflict en getUpdates): apaga la otra Mac / el otro «qb run», o habrá tarjetas repetidas');
            void this.send('⚠️ <b>Otro equipo está usando este mismo bot</b> (¿la otra Mac prendida?). Mientras sigan los dos, cada alerta puede llegar repetida y los botones pueden fallar. Apaga el otro «qb run».').catch(() => undefined);
          }
        } else this.log.warn(`[bot] polling error: ${msg}`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 5_000);
      } finally {
        clearTimeout(t);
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

  /** Multipart call (photos). */
  private async apiForm<T = unknown>(method: string, form: FormData, timeoutMs = 30_000): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
    const j = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`Bot API ${method}: ${j.description}`);
    return j.result;
  }

  private static reply(opts?: SendOptions) {
    return opts?.replyTo ? { reply_parameters: { message_id: Number(opts.replyTo), allow_sending_without_reply: true } } : {};
  }

  /**
   * El mismo original (mismas fotos + mismo texto) en los últimos 30 min → no se manda otra vez: se devuelve el mensaje ya enviado.
   * Candado final contra fotos dobles (2026-11-09: MK BETS 48888/48892 llegaron dos veces cada una); también si dos envíos van a la par.
   */
  private readonly sourceCache = new Map<string, { at: number; sent: Promise<string | undefined> }>();

  /** The tipster's original: one photo with the caption, an album (caption on the first), or the text quoted. */
  async sendSource(src: SourceMessage): Promise<string | undefined> {
    if (!this.adminChatId) return undefined;
    const h = createHash('sha1').update(sourceCaption(src));
    for (const p of src.photos.slice(0, 10)) h.update(p.data);
    const key = h.digest('hex');
    const now = Date.now();
    for (const [k, v] of this.sourceCache) if (now - v.at > 30 * 60_000) this.sourceCache.delete(k);
    const hit = this.sourceCache.get(key);
    if (hit) {
      this.log.info(`[bot] original de «${src.channel}» ya enviado: no se repite`);
      return hit.sent;
    }
    const sent = this.sendSourceNow(src);
    this.sourceCache.set(key, { at: now, sent });
    return sent;
  }

  private async sendSourceNow(src: SourceMessage): Promise<string | undefined> {
    if (!this.adminChatId) return undefined;
    const caption = sourceCaption(src);
    const photos = src.photos.slice(0, 10);
    if (!photos.length) return this.send(caption);
    const blob = (p: SourceMessage['photos'][number]) => new Blob([new Uint8Array(p.data)], { type: p.mediaType });
    const fileName = (p: SourceMessage['photos'][number], i: number) => `pick-${i + 1}.${p.mediaType === 'image/png' ? 'png' : 'jpg'}`;
    const form = new FormData();
    form.set('chat_id', this.adminChatId);
    if (photos.length === 1) {
      form.set('photo', blob(photos[0]!), fileName(photos[0]!, 0));
      form.set('caption', caption);
      form.set('parse_mode', 'HTML');
      const r = await this.apiForm<{ message_id: number }>('sendPhoto', form);
      return String(r.message_id);
    }
    form.set('media', JSON.stringify(photos.map((f, i) => ({ type: 'photo', media: `attach://p${i}`, ...(i === 0 ? { caption, parse_mode: 'HTML' } : {}) }))));
    photos.forEach((p, i) => form.set(`p${i}`, blob(p), fileName(p, i)));
    const r = await this.apiForm<Array<{ message_id: number }>>('sendMediaGroup', form);
    return r[0] ? String(r[0].message_id) : undefined;
  }

  async send(html: string, buttons?: Button[][], opts?: SendOptions): Promise<string | undefined> {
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
      ...BotApiNotifier.reply(opts),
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
