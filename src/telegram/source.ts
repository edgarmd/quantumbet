/**
 * Message sources. Telegram is ONE adapter; fixtures produce the same `TgMessage` stream so the
 * pipeline is tested thousands of times without touching Telegram.
 *
 * GramjsSource wraps the user's MTProto session behind the read-only Safety Boundary. Operations:
 *   dialogs()   messages.GetDialogs           (READ)
 *   folders()   messages.GetDialogFilters     (READ — folder definitions; membership computed locally)
 *   history()   messages.GetHistory (min_id)  (READ — incremental, never "all history")
 *   subscribe() server-pushed updates         (READ — no polling)
 *   image()     upload.GetFile                (READ)
 * There is no method to send, edit, delete, join, leave or mark as read — and the boundary would
 * refuse them anyway.
 */
import fs from 'node:fs';
import path from 'node:path';
import bigInt from 'big-integer';
import { Api, TelegramClient, utils } from 'telegram';
import { EditedMessage, type EditedMessageEvent } from 'telegram/events/EditedMessage.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { StringSession } from 'telegram/sessions/index.js';
import type { Logger } from '../observability/logger.js';
import { silentLogger } from '../observability/logger.js';
import { inFolder, type FolderDialog, type FolderRule } from './folders.js';
import { extractUrls, type TgChat, type TgMedia, type TgMessage } from './model.js';
import { assertBoundaryIntegrity, guardTelegramClient, type GuardStats } from './safety.js';

export interface HistoryOptions {
  limit: number;
  /** Only messages with id > minId (incremental catch-up). */
  minId?: number;
  /** Only messages newer than this ISO date. */
  since?: string;
}

export interface MessageSource {
  readonly kind: 'telegram' | 'fixtures';
  dialogs(limit?: number): Promise<TgChat[]>;
  /** Oldest → newest. */
  history(chatId: string, opts: HistoryOptions): Promise<TgMessage[]>;
  subscribe(chatIds: string[], onMessage: (m: TgMessage, edited: boolean) => void): Promise<void>;
  image(m: TgMessage, messageId?: number): Promise<Buffer | undefined>;
  close(): Promise<void>;
}

// ── GramJS ────────────────────────────────────────────────────────────────────

function mediaOf(msg: Api.Message): TgMedia | undefined {
  const md = msg.media;
  if (!md) return undefined;
  if (md instanceof Api.MessageMediaPhoto) {
    const ph = md.photo instanceof Api.Photo ? md.photo : undefined;
    const size = ph?.sizes.filter((x): x is Api.PhotoSize => x instanceof Api.PhotoSize).sort((a, b) => b.w - a.w)[0];
    return { kind: 'photo', width: size?.w, height: size?.h, size: size?.size };
  }
  if (md instanceof Api.MessageMediaDocument && md.document instanceof Api.Document) {
    return { kind: 'document', mime: md.document.mimeType, size: Number(md.document.size) };
  }
  if (md instanceof Api.MessageMediaWebPage) return { kind: 'webpage' };
  return { kind: 'other' };
}

export function toTgMessage(msg: Api.Message, chatTitle?: string): TgMessage {
  const text = msg.message ?? '';
  return {
    chatId: String(msg.chatId ?? utils.getPeerId(msg.peerId)),
    chatTitle,
    messageId: msg.id,
    date: new Date(msg.date * 1000).toISOString(),
    editDate: msg.editDate ? new Date(msg.editDate * 1000).toISOString() : undefined,
    senderId: msg.senderId ? String(msg.senderId) : undefined,
    text,
    groupedId: msg.groupedId ? String(msg.groupedId) : undefined,
    replyToId: msg.replyTo?.replyToMsgId,
    forwarded: !!msg.fwdFrom,
    media: mediaOf(msg),
    urls: [...extractUrls(text), ...((msg.entities ?? []).filter((e): e is Api.MessageEntityTextUrl => e instanceof Api.MessageEntityTextUrl).map((e) => e.url))],
  };
}

export class GramjsSource implements MessageSource {
  readonly kind = 'telegram' as const;
  readonly client: TelegramClient;
  readonly guard: GuardStats;
  /** Raw messages kept briefly so photos can be downloaded later (no re-fetch). */
  private raw = new Map<string, Api.Message>();
  private titles = new Map<string, string>();
  private lastHistoryAt = 0;

  constructor(session: string, apiId: number, apiHash: string, private readonly log: Logger = silentLogger) {
    assertBoundaryIntegrity();
    this.client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 1_000_000, autoReconnect: true, retryDelay: 2000, floodSleepThreshold: 120 });
    this.client.setLogLevel('error' as never);
    this.guard = guardTelegramClient(this.client, 'read', (name) => this.log.error(`[telegram] SAFETY: refused ${name}`));
  }

  async connect(): Promise<void> {
    await this.client.connect();
    if (!(await this.client.checkAuthorization())) throw new Error('Telegram session not authorized — run `qb telegram login`');
  }

  private remember(msg: Api.Message): void {
    const k = `${String(msg.chatId ?? utils.getPeerId(msg.peerId))}:${msg.id}`;
    this.raw.set(k, msg);
    if (this.raw.size > 2000) this.raw.delete(this.raw.keys().next().value!);
  }

  /** All dialogs by default (archived folder included): a channel is identified by its id, never by an invite link. */
  async dialogs(limit?: number): Promise<TgChat[]> {
    const ds = await this.client.getDialogs(limit ? { limit } : {});
    const out: TgChat[] = [];
    for (const d of ds) {
      const e = d.entity;
      const chatId = String(d.id);
      const type: TgChat['type'] = e instanceof Api.Channel ? (e.megagroup ? 'group' : 'channel') : e instanceof Api.Chat ? 'group' : e instanceof Api.User ? (e.bot ? 'bot' : 'user') : 'group';
      const title = d.title ?? d.name ?? chatId;
      this.titles.set(chatId, title);
      out.push({ chatId, title, username: (e as { username?: string } | undefined)?.username ?? undefined, type, lastMessageAt: d.message?.date ? new Date(d.message.date * 1000).toISOString() : undefined });
    }
    return out;
  }

  /** Chat folders with their member chat ids (archived dialogs included in the evaluation). */
  async folders(): Promise<Array<FolderRule & { chatIds: string[] }>> {
    const res = (await this.client.invoke(new Api.messages.GetDialogFilters())) as unknown;
    const list = (Array.isArray(res) ? res : ((res as { filters?: unknown[] }).filters ?? [])) as unknown[];
    const peerId = (p: Api.TypeInputPeer) => { try { return String(utils.getPeerId(p)); } catch { return ''; } };
    const rules: FolderRule[] = [];
    for (const f of list) {
      if (!(f instanceof Api.DialogFilter || f instanceof Api.DialogFilterChatlist)) continue; // DialogFilterDefault = "Todos"
      const raw = (f as { title: unknown }).title;
      const title = typeof raw === 'string' ? raw : String((raw as { text?: string })?.text ?? '');
      const include = [...f.pinnedPeers, ...f.includePeers].map(peerId).filter(Boolean);
      const exclude = f instanceof Api.DialogFilter ? f.excludePeers.map(peerId).filter(Boolean) : [];
      const flags = f instanceof Api.DialogFilter ? { contacts: f.contacts, nonContacts: f.nonContacts, groups: f.groups, broadcasts: f.broadcasts, bots: f.bots, excludeMuted: f.excludeMuted, excludeRead: f.excludeRead, excludeArchived: f.excludeArchived } : {};
      rules.push({ id: f.id, title, include, exclude, flags });
    }
    if (!rules.length) return [];
    const now = Math.floor(Date.now() / 1000);
    const dialogs: FolderDialog[] = (await this.client.getDialogs({})).map((d) => {
      const e = d.entity;
      const raw = d.dialog as Api.Dialog;
      return {
        chatId: String(d.id),
        type: e instanceof Api.Channel ? (e.megagroup ? 'group' : 'channel') : e instanceof Api.Chat ? 'group' : e instanceof Api.User ? (e.bot ? 'bot' : 'user') : 'group',
        contact: e instanceof Api.User ? !!e.contact : undefined,
        archived: d.archived,
        muted: (raw?.notifySettings?.muteUntil ?? 0) > now,
        unread: (d.unreadCount ?? 0) > 0 || !!raw?.unreadMark,
      };
    });
    return rules.map((r) => ({ ...r, chatIds: dialogs.filter((d) => inFolder(r, d)).map((d) => d.chatId) }));
  }

  async history(chatId: string, opts: HistoryOptions): Promise<TgMessage[]> {
    // gentle pacing: history is only read incrementally and never faster than 1 request / second
    const wait = this.lastHistoryAt + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastHistoryAt = Date.now();
    const peer = /^-?\d+$/.test(chatId) ? BigInt(chatId) : chatId;
    const msgs = await this.client.getMessages(peer as never, { limit: Math.min(opts.limit, 100), minId: opts.minId ?? 0 });
    const since = opts.since ? Date.parse(opts.since) : 0;
    const out: TgMessage[] = [];
    for (const msg of msgs) {
      if (!(msg instanceof Api.Message)) continue;
      if (msg.date * 1000 < since) continue;
      this.remember(msg);
      out.push(toTgMessage(msg, this.titles.get(chatId)));
    }
    return out.sort((a, b) => a.messageId - b.messageId);
  }

  /** Chats whose updates reach the pipeline; replaceable while running (folder sync) without re-subscribing. */
  private watched = new Set<string>();

  setWatched(chatIds: string[]): void {
    this.watched = new Set(chatIds);
  }

  watchedIds(): string[] {
    return [...this.watched];
  }

  async subscribe(chatIds: string[], onMessage: (m: TgMessage, edited: boolean) => void): Promise<void> {
    this.setWatched(chatIds);
    const handle = (edited: boolean) => (e: NewMessageEvent | EditedMessageEvent) => {
      const msg = e.message;
      if (!(msg instanceof Api.Message)) return;
      // filtered here (not with NewMessage({ chats })) so the set can change at runtime
      if (!this.watched.has(String(msg.chatId ?? utils.getPeerId(msg.peerId)))) return;
      this.remember(msg);
      onMessage(toTgMessage(msg, this.titles.get(String(msg.chatId))), edited);
    };
    // server-pushed updates over the persistent connection: no polling
    this.client.addEventHandler(handle(false), new NewMessage({}));
    this.client.addEventHandler(handle(true), new EditedMessage({}));
  }

  /** Specific messages by id (practice replays: `/practicar`); they are remembered so `image()` can download their photos. */
  async messages(chatId: string, ids: number[]): Promise<TgMessage[]> {
    const peer = /^-?\d+$/.test(chatId) ? BigInt(chatId) : chatId;
    const msgs = await this.client.getMessages(peer as never, { ids });
    const out: TgMessage[] = [];
    for (const msg of msgs) {
      if (!(msg instanceof Api.Message)) continue;
      this.remember(msg);
      out.push(toTgMessage(msg, this.titles.get(chatId)));
    }
    return out;
  }

  async image(m: TgMessage, messageId = m.messageId): Promise<Buffer | undefined> {
    const msg = this.raw.get(`${m.chatId}:${messageId}`);
    if (!msg) return undefined;
    const b = await this.client.downloadMedia(msg, {});
    return Buffer.isBuffer(b) ? b : undefined;
  }

  /** Equipos con tu cuenta de Telegram abierta (para cerrar la de un equipo que ya no debe leer los canales). */
  async sessions(): Promise<Array<{ hash: string; current: boolean; device: string; platform: string; system: string; app: string; ip: string; place: string; created: string; active: string }>> {
    const r = await this.client.invoke(new Api.account.GetAuthorizations());
    return r.authorizations.map((a) => ({
      hash: a.hash.toString(), current: !!a.current, device: a.deviceModel, platform: a.platform, system: a.systemVersion, app: `${a.appName} ${a.appVersion}`,
      ip: a.ip, place: [a.region, a.country].filter(Boolean).join(', '), created: new Date(a.dateCreated * 1000).toISOString(), active: new Date(a.dateActive * 1000).toISOString(),
    }));
  }

  /** Cierra UNA sesión de otro equipo (nunca la de este proceso). */
  async endSession(hash: string): Promise<void> {
    const mine = (await this.sessions()).find((x) => x.current);
    if (mine?.hash === hash) throw new Error('esa es la sesión de este equipo');
    await this.client.invoke(new Api.account.ResetAuthorization({ hash: bigInt(hash) }));
  }

  async me(): Promise<string> {
    const u = (await this.client.getMe()) as Api.User;
    return `${u.firstName ?? ''} ${u.username ? `@${u.username}` : ''}`.trim();
  }

  async close(): Promise<void> {
    await this.client.disconnect().catch(() => undefined);
  }
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

export interface FixtureFile {
  name: string;
  description?: string;
  chat: { id: string; title: string };
  messages: Array<Partial<TgMessage> & { id: number; text?: string; minutes?: number; photo?: string; photos?: string[] }>;
  /** Recorded interpreter output per context primary message id (offline replay of the LLM). */
  extractions?: Record<string, unknown>;
  expect?: {
    labels?: Record<string, string>;
    contexts?: Array<{ messages: number[]; status?: string; type?: string; legs?: number }>;
  };
}

export class FixtureSource implements MessageSource {
  readonly kind = 'fixtures' as const;
  readonly files: Array<{ file: string; data: FixtureFile }> = [];

  constructor(dirOrFile: string, private readonly baseDate = Date.now() - 60 * 60_000) {
    const walk = (p: string): string[] => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((f) => walk(path.join(p, f))) : p.endsWith('.json') ? [p] : []);
    for (const f of walk(dirOrFile)) this.files.push({ file: f, data: JSON.parse(fs.readFileSync(f, 'utf8')) as FixtureFile });
  }

  private messagesOf(fx: { file: string; data: FixtureFile }): TgMessage[] {
    const dir = path.dirname(fx.file);
    return fx.data.messages.map((m) => {
      const photos = [...(m.photo ? [m.photo] : []), ...(m.photos ?? [])];
      const text = m.text ?? '';
      return {
        chatId: fx.data.chat.id,
        chatTitle: fx.data.chat.title,
        messageId: m.id,
        date: m.date ?? new Date(this.baseDate + (m.minutes ?? 0) * 60_000).toISOString(),
        text,
        groupedId: m.groupedId,
        forwarded: !!m.forwarded,
        urls: extractUrls(text),
        media: photos[0] ? { kind: 'photo', file: path.resolve(dir, photos[0]) } : undefined,
        photos: photos.length > 1 ? photos.map((p, i) => ({ messageId: m.id * 100 + i, media: { kind: 'photo' as const, file: path.resolve(dir, p) } })) : undefined,
      } satisfies TgMessage;
    });
  }

  async dialogs(): Promise<TgChat[]> {
    return this.files.map((f) => ({ chatId: f.data.chat.id, title: f.data.chat.title, type: 'channel' }));
  }

  async history(chatId: string, opts: HistoryOptions): Promise<TgMessage[]> {
    return this.files.filter((f) => f.data.chat.id === chatId).flatMap((f) => this.messagesOf(f)).filter((m) => m.messageId > (opts.minId ?? 0)).slice(-opts.limit);
  }

  all(): Array<{ fixture: FixtureFile; file: string; messages: TgMessage[] }> {
    return this.files.map((f) => ({ fixture: f.data, file: f.file, messages: this.messagesOf(f) }));
  }

  async subscribe(): Promise<void> {}

  async image(m: TgMessage, messageId = m.messageId): Promise<Buffer | undefined> {
    const p = messageId === m.messageId ? m.media?.file : m.photos?.find((x) => x.messageId === messageId)?.media.file;
    return p && fs.existsSync(p) ? fs.readFileSync(p) : undefined;
  }

  async close(): Promise<void> {}
}
