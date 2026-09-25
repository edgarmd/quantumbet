import type { Store } from './db.js';
import { nowIso } from './db.js';

/** Telegram message de-duplication (restarts, reconnections, edits never re-process a message). */
export class MessageStore {
  constructor(private readonly store: Store) {}

  /** Atomically claim a message; false when it was already processed. */
  claim(channelId: string, messageId: number, groupId?: string): boolean {
    const r = this.store.run('INSERT OR IGNORE INTO processed_messages (channel_id, message_id, group_id, processed_at) VALUES (?, ?, ?, ?)', channelId, messageId, groupId ?? null, nowIso());
    return Number(r.changes) > 0;
  }

  link(channelId: string, messageIds: number[], betId: string): void {
    this.store.defer(() => {
      for (const id of messageIds) this.store.run('UPDATE processed_messages SET bet_id = ? WHERE channel_id = ? AND message_id = ?', betId, channelId, id);
    });
  }
}
