/**
 * Telegram chat folders ("Principal", "Tipsters"…) — READ ONLY: definitions come from
 * messages.GetDialogFilters and membership is computed locally against the dialogs list, exactly
 * like the Telegram apps do (explicit peers first, then the type rules and exclusions).
 */
export interface FolderRule {
  id: number;
  title: string;
  /** Explicit chat ids (marked: -100… for channels). */
  include: string[];
  exclude: string[];
  flags: { contacts?: boolean; nonContacts?: boolean; groups?: boolean; broadcasts?: boolean; bots?: boolean; excludeMuted?: boolean; excludeRead?: boolean; excludeArchived?: boolean };
}

export interface FolderDialog {
  chatId: string;
  type: 'channel' | 'group' | 'user' | 'bot';
  contact?: boolean;
  archived?: boolean;
  muted?: boolean;
  unread?: boolean;
}

export function inFolder(f: FolderRule, d: FolderDialog): boolean {
  if (f.include.includes(d.chatId)) return true;
  if (f.exclude.includes(d.chatId)) return false;
  const byType =
    (d.type === 'channel' && !!f.flags.broadcasts) ||
    (d.type === 'group' && !!f.flags.groups) ||
    (d.type === 'bot' && !!f.flags.bots) ||
    (d.type === 'user' && (d.contact ? !!f.flags.contacts : !!f.flags.nonContacts));
  if (!byType) return false;
  if (f.flags.excludeArchived && d.archived) return false;
  if (f.flags.excludeMuted && d.muted) return false;
  if (f.flags.excludeRead && !d.unread) return false;
  return true;
}

const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** Folder by exact (accent/case-insensitive) title, else by unique prefix. */
export function findFolder(folders: FolderRule[], name: string): FolderRule | undefined {
  const q = fold(name);
  return folders.find((f) => fold(f.title) === q) ?? (folders.filter((f) => fold(f.title).startsWith(q)).length === 1 ? folders.find((f) => fold(f.title).startsWith(q)) : undefined);
}

/**
 * What to change so the monitored set equals the folder: enable its channels/groups, disable monitored
 * chats that left it (unless pinned by TG_CHANNELS). Local flags only — Telegram itself is untouched.
 */
export function folderSyncPlan(folderIds: Iterable<string>, chats: Array<{ chat_id: string; username?: string | null; type?: string | null; enabled?: number | boolean | null }>, keep: Iterable<string> = []): { enable: string[]; disable: string[] } {
  const inFolder = new Set(folderIds);
  const pinned = new Set([...keep].map((k) => k.replace(/^@/, '')));
  const isPinned = (c: { chat_id: string; username?: string | null }) => pinned.has(c.chat_id) || (!!c.username && pinned.has(c.username));
  const watchable = (c: { type?: string | null }) => c.type === 'channel' || c.type === 'group';
  return {
    enable: chats.filter((c) => inFolder.has(c.chat_id) && watchable(c) && !c.enabled).map((c) => c.chat_id),
    disable: chats.filter((c) => c.enabled && !inFolder.has(c.chat_id) && !isPinned(c)).map((c) => c.chat_id),
  };
}
