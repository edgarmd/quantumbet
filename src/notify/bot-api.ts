/**
 * Telegram Bot API notifier (plain fetch + long polling, no extra dependency). Inline buttons only
 * work from a bot, not from a user account — that is why betbot's confirmation buttons could not
 * work. Only the configured admin chat is obeyed; other chats are told their id and ignored.
 */
import { createHash } from 'node:crypto';
import type { Logger } from '../observability/logger.js';
import { sourceCaption, stripHtml, type Button, type ButtonContext, type CommandContext, type Notifier, type SendOptions, type SourceMessage, type TextContext } from './notifier.js';

interface Update {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type: string }; from?: { id: number; username?: string }; text?: string };
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { chat: { id: number } } };
}

/** A Bot API answer with `ok: false` (Telegram received the request and said no). */
export class BotApiError extends Error {
  constructor(method: string, readonly code: number | undefined, description: string | undefined, readonly retryAfterS?: number) {
    super(`Bot API ${method}: ${description}`);
    this.name = 'BotApiError';
  }
}

/**
 * Worth sending again: the request never got an answer (fetch failed, connection reset, DNS, timeout) or Telegram had a moment
 * (5xx, 429 flood control). A 400 («can't parse entities», message too long…) fails the same way every time: never retried.
 */
export function transientSendError(e: unknown): boolean {
  if (e instanceof BotApiError) return e.code === 429 || (e.code !== undefined && e.code >= 500);
  const m = `${e instanceof Error ? `${e.name} ${e.message} ${String((e as { cause?: unknown }).cause ?? '')}` : String(e)}`;
  return /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket|other side closed|TimeoutError|timed? ?out|aborted due to timeout/i.test(m);
}

/**
 * Seguro que Telegram NO lo recibió: no hubo conexión (DNS, conexión rechazada, sin red al conectar) o Telegram respondió con un
 * error (429 / 5xx). Un tiempo agotado o un corte a media respuesta son AMBIGUOS: Telegram pudo haberlo entregado — 2026-11-17
 * 13:27 una foto de MK BETS tardó >30 s, se dio por fallida, ya estaba entregada y el reintento la mandó DOBLE. Un envío nuevo
 * (mensaje, foto, álbum) solo se repite cuando es seguro que no llegó.
 */
export function surelyNotDelivered(e: unknown): boolean {
  if (e instanceof BotApiError) return e.code === 429 || (e.code !== undefined && e.code >= 500);
  const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
  const m = `${e instanceof Error ? `${e.name} ${e.message}` : String(e)} ${cause?.code ?? ''} ${cause?.message ?? ''}`;
  if (/aborted due to timeout|TimeoutError|other side closed|UND_ERR_SOCKET|ECONNRESET|EPIPE|UND_ERR_BODY_TIMEOUT|UND_ERR_HEADERS_TIMEOUT/i.test(m)) return false;
  return /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|ENETDOWN|fetch failed/i.test(m);
}

/** The `result` of a Bot API answer, or a BotApiError (a 502 page from a proxy is not JSON: it still counts as a 5xx). */
async function botResult<T>(method: string, res: Response): Promise<T> {
  const j = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status} (no JSON)` }))) as { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
  if (!j.ok) throw new BotApiError(method, j.error_code ?? (res.status >= 400 ? res.status : undefined), j.description, j.parameters?.retry_after);
  return j.result as T;
}

export class BotApiNotifier implements Notifier {
  readonly kind = 'bot';
  /** @usuario del bot (tras start), para leer su chat en auditorías. */
  username?: string;
  private offset = 0;
  private running = false;
  private abort?: AbortController;
  private cmd?: (c: CommandContext) => Promise<void> | void;
  private btn?: (b: ButtonContext) => Promise<void> | void;
  private txt?: (t: TextContext) => Promise<void> | void;

  /**
   * `retryDelaysMs`: waits between attempts of a send that failed by network (2026-11-16: «notification failed: fetch failed» lost
   * the card of #1412). One entry per retry; [] = no retries.
   */
  constructor(private readonly token: string, private adminChatId: string | undefined, private readonly log: Logger, private readonly fetchImpl: typeof fetch = fetch, private readonly retryDelaysMs: number[] = [2_000, 5_000, 15_000]) {}

  private async api<T = unknown>(method: string, body: Record<string, unknown>, timeoutMs = 10_000, signal?: AbortSignal): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    });
    return botResult<T>(method, res);
  }

  /**
   * Runs a send again when it failed by network / 5xx / 429, waiting `retryDelaysMs` (or Telegram's retry_after) in between.
   * `idempotent=false` (mensajes, fotos y álbumes NUEVOS): solo si es seguro que no llegó; si quedó en duda, no se repite (un duplicado
   * en el chat es peor que avisar del fallo en el log).
   */
  private async withRetry<T>(what: string, fn: () => Promise<T>, idempotent = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const delay = this.retryDelaysMs[attempt];
        if (delay === undefined || !(idempotent ? transientSendError(e) : surelyNotDelivered(e))) {
          if (!idempotent && transientSendError(e) && !surelyNotDelivered(e)) this.log.warn(`[bot] ${what}: sin respuesta de Telegram (${e instanceof Error ? e.message : e}); no lo repito porque pudo haber llegado`);
          throw e;
        }
        const wait = e instanceof BotApiError && e.retryAfterS ? Math.max(delay, e.retryAfterS * 1000) : delay;
        this.log.warn(`[bot] ${what} failed (${e instanceof Error ? e.message : e}): retry ${attempt + 1}/${this.retryDelaysMs.length} in ${Math.round(wait / 1000)} s`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async start(): Promise<void> {
    const me = await this.api<{ username: string }>('getMe', {});
    this.username = me.username;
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

  /**
   * Ids del chat del bot que ESTE proceso conoce (lo que mandó + lo que escribiste). Los ids de un chat son consecutivos: si entre
   * dos mensajes nuestros aparece un hueco que nadie de aquí ocupó, otro proceso con el mismo bot está mandando (2026-11-09: la otra
   * Mac, con código viejo, duplicaba cada foto y cada tarjeta sin hacer getUpdates, así que nunca hubo «Conflict» que lo delatara).
   */
  private readonly knownIds = new Set<number>();
  private maxKnown = 0;
  private gaps: Array<{ id: number; at: number }> = [];
  private foreign: number[] = [];
  private foreignWarned = 0;

  /** Un id del chat del bot visto por este proceso; revisa los huecos con un minuto de margen (tu mensaje puede llegar después). */
  private mark(id: number, now = Date.now()): void {
    if (!Number.isFinite(id) || id <= 0) return;
    this.knownIds.add(id);
    if (this.knownIds.size > 2000) this.knownIds.delete(this.knownIds.values().next().value!);
    if (this.maxKnown && id > this.maxKnown + 1) for (let g = this.maxKnown + 1; g < id && g - this.maxKnown <= 50; g++) this.gaps.push({ id: g, at: now });
    if (id > this.maxKnown) this.maxKnown = id;
    const due = this.gaps.filter((g) => now - g.at >= 60_000);
    if (!due.length) return;
    this.gaps = this.gaps.filter((g) => now - g.at < 60_000);
    this.foreign = [...this.foreign.filter((t) => now - t < 15 * 60_000), ...due.filter((g) => !this.knownIds.has(g.id)).map(() => now)];
    if (this.foreign.length >= 3 && now - this.foreignWarned > 60 * 60_000) {
      this.foreignWarned = now;
      this.log.warn(`[bot] OTRO proceso manda mensajes con este mismo bot (${this.foreign.length} mensajes ajenos en 15 min): por eso llegan fotos y tarjetas dobles`);
      void this.send('⚠️ <b>Otro equipo está mandando alertas con este mismo bot</b> (¿la otra Mac con QuantumBet prendido?). Por eso te llegan fotos y tarjetas DOBLES, y algunas con código viejo. Apaga QuantumBet en el otro equipo (o renueva el token del bot en BotFather y ponlo solo aquí).').catch(() => undefined);
    }
  }

  private async dispatch(u: Update): Promise<void> {
    if (u.message && this.isAdmin(u.message.chat.id)) this.mark(u.message.message_id);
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
  private async apiForm<T = unknown>(method: string, form: FormData, timeoutMs = 60_000): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
    return botResult<T>(method, res);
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
      const r = await this.withRetry('sendPhoto', () => this.apiForm<{ message_id: number }>('sendPhoto', form));
      this.mark(r.message_id);
      this.log.info(`[bot] → foto #${r.message_id} «${src.channel}»`);
      return String(r.message_id);
    }
    form.set('media', JSON.stringify(photos.map((f, i) => ({ type: 'photo', media: `attach://p${i}`, ...(i === 0 ? { caption, parse_mode: 'HTML' } : {}) }))));
    photos.forEach((p, i) => form.set(`p${i}`, blob(p), fileName(p, i)));
    const r = await this.withRetry('sendMediaGroup', () => this.apiForm<Array<{ message_id: number }>>('sendMediaGroup', form));
    r.forEach((x) => this.mark(x.message_id));
    this.log.info(`[bot] → álbum #${r.map((x) => x.message_id).join(',')} «${src.channel}»`);
    return r[0] ? String(r[0].message_id) : undefined;
  }

  async send(html: string, buttons?: Button[][], opts?: SendOptions): Promise<string | undefined> {
    if (!this.adminChatId) {
      this.log.warn('[bot] TG_ADMIN_CHAT_ID not set: notification not sent');
      return undefined;
    }
    const body = {
      chat_id: this.adminChatId,
      text: html.slice(0, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...this.markup(buttons),
      ...BotApiNotifier.reply(opts),
    };
    const result = await this.withRetry('sendMessage', () => this.api<{ message_id: number }>('sendMessage', body));
    this.mark(result.message_id);
    // una línea por mensaje enviado: así una auditoría ve qué salió dos veces y desde dónde
    this.log.info(`[bot] → #${result.message_id}${opts?.replyTo ? ` ↪${opts.replyTo}` : ''} ${stripHtml(html).replace(/\s+/g, ' ').slice(0, 90)}`);
    return String(result.message_id);
  }

  async edit(messageId: string, html: string, buttons?: Button[][]): Promise<void> {
    if (!this.adminChatId) {
      this.log.warn('[bot] TG_ADMIN_CHAT_ID not set: edit not sent');
      return;
    }
    const body = {
      chat_id: this.adminChatId,
      message_id: Number(messageId),
      text: html.slice(0, 4000),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...this.markup(buttons),
    };
    await this.withRetry('editMessageText', () => this.api('editMessageText', body), true);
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

/** Descripción corta del bot (su perfil): ahí se anota qué equipo tiene el mando (src/service/leader.ts). */
export function botShortDescription(token: string, fetchImpl: typeof fetch = fetch) {
  const call = async <T>(method: string, body: Record<string, unknown>): Promise<T> => {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    const j = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`Bot API ${method}: ${j.description}`);
    return j.result;
  };
  return {
    read: async () => (await call<{ short_description?: string }>('getMyShortDescription', {})).short_description || undefined,
    write: async (text: string) => { await call('setMyShortDescription', { short_description: text }); },
  };
}
