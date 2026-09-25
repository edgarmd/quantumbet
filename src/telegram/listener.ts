/**
 * 24/7 Telegram channel monitor (ported from betbot/telegram_listener.py, GramJS instead of Telethon).
 * Transport only: new messages → de-duplicated, albums grouped, photos downloaded to memory →
 * `TipUnit` for the orchestrator. It never interprets content.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TelegramClient, Api } from 'telegram';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { StringSession } from 'telegram/sessions/index.js';
import type { AppConfig } from '../config/app-config.js';
import type { TipImage } from '../interpret/interpreter.js';
import type { Logger } from '../observability/logger.js';
import type { MessageStore } from '../store/messages.js';
import { AlbumBuffer } from './album-buffer.js';

export interface TipUnit {
  channelId: string;
  channelName?: string;
  messageIds: number[];
  text?: string;
  images: TipImage[];
  imagePaths: string[];
  receivedAt: string;
}

interface Part {
  id: number;
  text?: string;
  image?: TipImage;
  imagePath?: string;
  at: string;
  channelId: string;
  channelName?: string;
}

export function readSession(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function writeSession(file: string, s: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, s, { mode: 0o600 });
}

export class TelegramListener {
  readonly client: TelegramClient;
  private readonly albums: AlbumBuffer<Part>;
  private connected = false;
  lastMessageAt?: string;

  constructor(
    private readonly cfg: AppConfig['telegram'],
    private readonly imagesDir: string,
    private readonly messages: MessageStore,
    private readonly onUnit: (u: TipUnit) => void,
    private readonly log: Logger,
  ) {
    if (!cfg.apiId || !cfg.apiHash) throw new Error('TG_API_ID / TG_API_HASH not configured');
    this.client = new TelegramClient(new StringSession(readSession(cfg.sessionFile)), cfg.apiId, cfg.apiHash, { connectionRetries: 1_000_000, autoReconnect: true, retryDelay: 2000 });
    this.client.setLogLevel('error' as never);
    this.albums = new AlbumBuffer<Part>((_g, parts) => this.emit(parts), cfg.albumDebounceMs, cfg.albumMaxWaitMs);
  }

  get isConnected(): boolean {
    return this.connected && !!this.client.connected;
  }

  async start(): Promise<void> {
    if (!readSession(this.cfg.sessionFile)) throw new Error(`no Telegram session in ${this.cfg.sessionFile} — run \`qb telegram login\` first`);
    await this.client.connect();
    if (!(await this.client.checkAuthorization())) throw new Error('Telegram session expired — run `qb telegram login` again');
    const me = await this.client.getMe();
    this.connected = true;
    this.log.info(`[telegram] connected as ${(me as Api.User).username ?? (me as Api.User).id}`);
    const chats: string[] = [];
    for (const c of this.cfg.channels) {
      try {
        const e = await this.client.getEntity(c);
        chats.push(c);
        this.log.info(`[telegram] watching ${c} (${(e as { title?: string }).title ?? e.id})`);
      } catch (err) {
        this.log.error(`[telegram] cannot resolve channel ${c}: ${err instanceof Error ? err.message : err} — join it from the Telegram app with this account first`);
      }
    }
    if (!chats.length) this.log.warn('[telegram] no channels to watch (TG_CHANNELS)');
    this.client.addEventHandler((e: NewMessageEvent) => { void this.handle(e).catch((err) => this.log.error(`[telegram] message handling failed: ${err}`)); }, new NewMessage({ chats }));
  }

  private async handle(e: NewMessageEvent): Promise<void> {
    const m = e.message;
    const channelId = String(m.chatId ?? m.peerId);
    const groupId = m.groupedId ? String(m.groupedId) : undefined;
    if (!this.messages.claim(channelId, m.id, groupId)) return;
    const at = new Date((m.date ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
    this.lastMessageAt = at;
    const part: Part = { id: m.id, text: m.message || undefined, at, channelId, channelName: (e.chat as { title?: string } | undefined)?.title };
    if (m.photo) {
      const buf = (await this.client.downloadMedia(m, {})) as Buffer | undefined;
      if (buf?.length) {
        part.image = { data: buf, mediaType: 'image/jpeg' };
        part.imagePath = path.join(this.imagesDir, `${channelId}_${m.id}.jpg`);
        // audit copy written off the critical path
        const p = part.imagePath;
        fs.promises.mkdir(this.imagesDir, { recursive: true }).then(() => fs.promises.writeFile(p, buf)).catch(() => undefined);
      }
    }
    if (groupId) this.albums.add(groupId, part);
    else this.emit([part]);
  }

  private emit(parts: Part[]): void {
    parts.sort((a, b) => a.id - b.id);
    const text = parts.map((p) => p.text).filter(Boolean).join('\n') || undefined;
    this.onUnit({
      channelId: parts[0]!.channelId,
      channelName: parts[0]!.channelName,
      messageIds: parts.map((p) => p.id),
      text,
      images: parts.map((p) => p.image).filter((x): x is TipImage => !!x),
      imagePaths: parts.map((p) => p.imagePath).filter((x): x is string => !!x),
      receivedAt: parts[0]!.at,
    });
  }

  /** Send a message with the user account (fallback admin channel when no bot token). */
  async sendToAdmin(text: string): Promise<void> {
    await this.client.sendMessage(this.cfg.adminChat, { message: text });
  }

  async stop(): Promise<void> {
    this.albums.flushAll();
    this.connected = false;
    await this.client.disconnect().catch(() => undefined);
  }
}

/** Interactive login (`qb telegram login`): saves the StringSession to TG_SESSION_FILE. */
export async function telegramLogin(cfg: AppConfig['telegram'], ask: (q: string) => Promise<string>): Promise<string> {
  if (!cfg.apiId || !cfg.apiHash) throw new Error('TG_API_ID / TG_API_HASH not configured (my.telegram.org → API development tools)');
  const session = new StringSession(readSession(cfg.sessionFile));
  const client = new TelegramClient(session, cfg.apiId, cfg.apiHash, { connectionRetries: 5 });
  await client.start({
    phoneNumber: async () => cfg.phone || (await ask('Teléfono (+52…): ')),
    phoneCode: async () => ask('Código recibido en Telegram: '),
    password: async () => ask('Contraseña de verificación en dos pasos: '),
    onError: (err) => { console.error(err.message); },
  });
  const s = client.session.save() as unknown as string;
  writeSession(cfg.sessionFile, s);
  const me = (await client.getMe()) as Api.User;
  await client.disconnect();
  return `${me.firstName ?? ''} (@${me.username ?? me.id})`;
}
