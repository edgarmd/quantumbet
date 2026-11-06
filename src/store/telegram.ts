/**
 * Local Telegram state: which chats are monitored, a cache of the messages already read (so the
 * context builder never re-downloads history), how far each chat was processed, and tipster patterns.
 * Nothing here talks to Telegram.
 */
import type { TgChat, TgMessage } from '../telegram/model.js';
import type { Store } from './db.js';
import { nowIso } from './db.js';

export interface ChatRow {
  chat_id: string;
  title: string | null;
  username: string | null;
  type: string | null;
  enabled: number;
  last_message_id: number | null;
  last_message_at: string | null;
  messages_seen: number;
  bets_seen: number;
  profile_json: string | null;
}

export interface PatternRow {
  id: number;
  chat_id: string;
  signature: string;
  kind: string;
  example_json: string | null;
  count: number;
  status: 'detected' | 'validated' | 'rejected';
  first_seen: string;
  last_seen: string;
}

export interface MessageRow {
  chat_id: string;
  message_id: number;
  date: string;
  text: string | null;
  grouped_id: string | null;
  media_json: string | null;
  classification: string | null;
  class_score: number | null;
  class_reasons: string | null;
  context_id: string | null;
  bet_id: string | null;
  image_hash: string | null;
  ocr_text: string | null;
}

export class TelegramStore {
  constructor(private readonly store: Store) {}

  upsertChats(chats: TgChat[]): void {
    const now = nowIso();
    this.store.tx(() => {
      for (const c of chats) {
        this.store.run(
          `INSERT INTO tg_chats (chat_id, title, username, type, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, username = excluded.username, type = excluded.type, last_seen = excluded.last_seen`,
          c.chatId, c.title, c.username ?? null, c.type, now, now,
        );
      }
    });
  }

  /** Local flag only (never touches Telegram). */
  setEnabled(chatId: string, enabled: boolean): boolean {
    return Number(this.store.run('UPDATE tg_chats SET enabled = ? WHERE chat_id = ? OR username = ?', enabled ? 1 : 0, chatId, chatId.replace(/^@/, '')).changes) > 0;
  }

  chats(opts: { enabled?: boolean } = {}): ChatRow[] {
    return opts.enabled ? this.store.all<ChatRow>('SELECT * FROM tg_chats WHERE enabled = 1 ORDER BY title') : this.store.all<ChatRow>('SELECT * FROM tg_chats ORDER BY enabled DESC, last_message_at DESC, title');
  }

  chat(idOrUsername: string): ChatRow | undefined {
    return this.store.get<ChatRow>('SELECT * FROM tg_chats WHERE chat_id = ? OR username = ? OR title = ?', idOrUsername, idOrUsername.replace(/^@/, ''), idOrUsername);
  }

  /** Store a message; false when it was already stored (de-duplication across restarts / reconnects). */
  saveMessage(m: TgMessage, source: string): boolean {
    const r = this.store.run(
      `INSERT OR IGNORE INTO tg_messages (chat_id, message_id, date, edit_date, sender_id, text, grouped_id, reply_to_id, forwarded, media_json, source, stored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      m.chatId, m.messageId, m.date, m.editDate ?? null, m.senderId ?? null, m.text, m.groupedId ?? null, m.replyToId ?? null, m.forwarded,
      m.media || m.photos ? { media: m.media, photos: m.photos } : null, source, nowIso(),
    );
    const isNew = Number(r.changes) > 0;
    if (isNew) {
      this.store.run(
        `INSERT INTO tg_chats (chat_id, title, first_seen, last_seen, messages_seen, last_message_id, last_message_at) VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET messages_seen = messages_seen + 1, last_seen = excluded.last_seen,
           last_message_id = MAX(COALESCE(last_message_id, 0), excluded.last_message_id), last_message_at = MAX(COALESCE(last_message_at, ''), excluded.last_message_at), title = COALESCE(title, excluded.title)`,
        m.chatId, m.chatTitle ?? null, nowIso(), nowIso(), m.messageId, m.date,
      );
    }
    return isNew;
  }

  /** An edited message: keep the new text (tipsters fix odds/stakes by editing). */
  updateText(chatId: string, messageId: number, text: string, editDate?: string): void {
    this.store.run('UPDATE tg_messages SET text = ?, edit_date = ? WHERE chat_id = ? AND message_id = ?', text, editDate ?? nowIso(), chatId, messageId);
  }

  classify(chatId: string, messageId: number, c: { label: string; score: number; reasons: string[] }): void {
    this.store.run('UPDATE tg_messages SET classification = ?, class_score = ?, class_reasons = ? WHERE chat_id = ? AND message_id = ?', c.label, c.score, c.reasons.join('; '), chatId, messageId);
  }

  attach(chatId: string, messageIds: number[], contextId: string, betId?: string): void {
    for (const id of messageIds) this.store.run('UPDATE tg_messages SET context_id = ?, bet_id = COALESCE(?, bet_id) WHERE chat_id = ? AND message_id = ?', contextId, betId ?? null, chatId, id);
  }

  setOcr(chatId: string, messageId: number, hash: string, text: string): void {
    this.store.run('UPDATE tg_messages SET image_hash = ?, ocr_text = ? WHERE chat_id = ? AND message_id = ?', hash, text, chatId, messageId);
  }

  /** A previously seen identical image (same hash): re-posts are not re-processed. */
  imageSeen(hash: string): MessageRow | undefined {
    return this.store.get<MessageRow>('SELECT * FROM tg_messages WHERE image_hash = ? ORDER BY date LIMIT 1', hash);
  }

  /** Messages of a chat before `messageId` within `sinceIso` (local cache — no Telegram call). */
  recent(chatId: string, sinceIso: string, beforeId: number, limit = 12): MessageRow[] {
    return this.store.all<MessageRow>('SELECT * FROM tg_messages WHERE chat_id = ? AND date >= ? AND message_id < ? ORDER BY message_id DESC LIMIT ?', chatId, sinceIso, beforeId, limit).reverse();
  }

  /** Ids de los mensajes guardados desde `sinceIso`, por chat (para `/reenviar`: releer el día completo). */
  idsSince(sinceIso: string, chatIds: string[]): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const chatId of chatIds) {
      const rows = this.store.all<{ message_id: number }>('SELECT message_id FROM tg_messages WHERE chat_id = ? AND date >= ? ORDER BY message_id', chatId, sinceIso);
      if (rows.length) out.set(chatId, rows.map((r) => r.message_id));
    }
    return out;
  }

  lastMessageId(chatId: string): number | undefined {
    const r = this.store.get<{ last_message_id: number | null }>('SELECT last_message_id FROM tg_chats WHERE chat_id = ?', chatId);
    return r?.last_message_id ?? undefined;
  }

  markBet(chatId: string): void {
    this.store.run('UPDATE tg_chats SET bets_seen = bets_seen + 1 WHERE chat_id = ?', chatId);
  }

  // ── tipster patterns ──
  recordPattern(chatId: string, signature: string, kind: string, example: unknown): PatternRow {
    const now = nowIso();
    this.store.run(
      `INSERT INTO tg_patterns (chat_id, signature, kind, example_json, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(chat_id, signature) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen`,
      chatId, signature, kind, JSON.stringify(example), now, now,
    );
    return this.store.get<PatternRow>('SELECT * FROM tg_patterns WHERE chat_id = ? AND signature = ?', chatId, signature)!;
  }

  patterns(opts: { chatId?: string; status?: PatternRow['status'] } = {}): PatternRow[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.chatId) { where.push('chat_id = ?'); args.push(opts.chatId); }
    if (opts.status) { where.push('status = ?'); args.push(opts.status); }
    return this.store.all<PatternRow>(`SELECT * FROM tg_patterns ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY status = 'detected' DESC, count DESC`, ...args);
  }

  setPatternStatus(id: number, status: 'validated' | 'rejected'): boolean {
    return Number(this.store.run('UPDATE tg_patterns SET status = ?, last_seen = ? WHERE id = ?', status, nowIso(), id).changes) > 0;
  }

  validatedSignatures(chatId: string): Set<string> {
    return new Set(this.store.all<{ signature: string }>("SELECT signature FROM tg_patterns WHERE chat_id = ? AND status = 'validated'", chatId).map((r) => r.signature));
  }
}
