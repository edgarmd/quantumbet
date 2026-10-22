/**
 * Telegram session helpers and the unit handed to the orchestrator.
 *
 * The old betbot-style listener is gone: reading is done by `GramjsSource` (read-only boundary)
 * and `TelegramPipeline` (classification, context, OCR). The user account NEVER writes; admin
 * notifications go through a separate bot (Bot API).
 */
import fs from 'node:fs';
import path from 'node:path';
import { TelegramClient, type Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import type { AppConfig } from '../config/app-config.js';
import type { TipImage } from '../interpret/interpreter.js';
import { guardTelegramClient } from './safety.js';

export interface TipUnit {
  channelId: string;
  channelName?: string;
  messageIds: number[];
  text?: string;
  /** Conversation transcript (roles + OCR) built by the context window. */
  transcript?: string;
  images: TipImage[];
  imagePaths: string[];
  receivedAt: string;
  /** Already classified as a pick by the pipeline (skip the text pre-filter). */
  classified?: boolean;
  /** Re-interpretation of an existing bet (context supplemented with new fragments). */
  betId?: string;
  /** Never prepare automatically (stale catch-up / historical dry-run). */
  stale?: boolean;
  /** The messages as the channel sent them (text without OCR, the pick's photos): re-sent to the bot chat above the alert. */
  original?: { text?: string; photos: TipImage[] };
  /** Replay of an earlier pick (`/practicar`): same flow and cards, stored as `pr-…` (outside the statistics); ignored ones are shown too. */
  practice?: boolean;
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

/**
 * Interactive login (`qb telegram login`): creates THIS app's own session (a new device in
 * Settings → Devices, removable there at any time). Only the auth requests of the login flow are
 * allowed on top of the read-only boundary. It does not touch chats or memberships.
 */
export async function telegramLogin(cfg: AppConfig['telegram'], ask: (q: string) => Promise<string>): Promise<string> {
  if (!cfg.apiId || !cfg.apiHash) throw new Error('TG_API_ID / TG_API_HASH not configured (my.telegram.org → API development tools)');
  const session = new StringSession(readSession(cfg.sessionFile));
  const client = new TelegramClient(session, cfg.apiId, cfg.apiHash, { connectionRetries: 5, deviceModel: 'QuantumBet (read-only)', appVersion: '0.3' });
  guardTelegramClient(client, 'login');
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
