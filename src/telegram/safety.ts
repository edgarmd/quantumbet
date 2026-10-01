/**
 * Telegram Safety Boundary — the user account is a READ-ONLY data source.
 *
 * Every MTProto request of the GramJS client goes through `client.invoke` (sendMessage, getDialogs,
 * leave, delete… are all wrappers over it). `guardTelegramClient` replaces that single choke point
 * with an ALLOW-LIST: only requests that cannot change anything in the account, its chats or its
 * memberships are sent; anything else throws `TelegramSafetyViolation` BEFORE reaching the network.
 *
 * Deliberately an allow-list (not a deny-list): a request type we did not think about is refused.
 * Requests GramJS sends below `invoke` are protocol only (key exchange, ping, connection init, and
 * cross-DC authorization for file downloads). See docs/telegram.md → Safety Boundary.
 */
import { Api, type TelegramClient } from 'telegram';

/** Requests allowed in normal operation: all read-only. */
export const READ_ONLY_REQUESTS = new Set<string>([
  // session / connection bookkeeping (no account change)
  'help.GetConfig', 'help.GetNearestDc', 'help.GetCdnConfig', 'updates.GetState', 'updates.GetDifference', 'updates.GetChannelDifference',
  // identity and entity resolution
  'users.GetUsers', 'users.GetFullUser', 'contacts.ResolveUsername', 'messages.CheckChatInvite',
  'channels.GetChannels', 'channels.GetFullChannel', 'messages.GetChats', 'messages.GetFullChat',
  // reading chats and messages
  'messages.GetDialogs', 'messages.GetPeerDialogs', 'messages.GetDialogFilters', 'messages.GetHistory', 'messages.GetMessages', 'channels.GetMessages',
  'messages.Search', 'messages.GetReplies', 'messages.GetDiscussionMessage', 'channels.GetForumTopics',
  // downloading media (photos of tips)
  'upload.GetFile', 'upload.GetCdnFile', 'upload.GetFileHashes', 'upload.GetCdnFileHashes', 'upload.ReuploadCdnFile', 'auth.ExportAuthorization',
]);

/** Extra requests allowed ONLY inside `qb telegram login` (creating this app's own session). */
export const LOGIN_REQUESTS = new Set<string>(['auth.SendCode', 'auth.ResendCode', 'auth.SignIn', 'auth.CheckPassword', 'account.GetPassword']);

/** Explicitly documented as forbidden (they are refused anyway because they are not in the allow-list). */
export const FORBIDDEN_EXAMPLES = [
  'channels.LeaveChannel', 'channels.JoinChannel', 'messages.ImportChatInvite', 'messages.DeleteChatUser', 'channels.DeleteHistory', 'messages.DeleteHistory',
  'messages.DeleteMessages', 'channels.DeleteMessages', 'messages.SendMessage', 'messages.SendMedia', 'messages.ForwardMessages', 'messages.EditMessage',
  'messages.ReadHistory', 'channels.ReadHistory', 'messages.GetMessagesViews', 'messages.SendReaction', 'channels.EditBanned', 'contacts.Block',
  'contacts.DeleteContacts', 'messages.HideChatJoinRequest', 'folders.EditPeerFolders', 'account.UpdateNotifySettings', 'account.UpdateStatus', 'auth.LogOut', 'auth.ResetAuthorizations',
] as const;

export class TelegramSafetyViolation extends Error {
  constructor(readonly request: string) {
    super(`Telegram safety boundary: "${request}" is not a read-only operation and was NOT sent`);
    this.name = 'TelegramSafetyViolation';
  }
}

export type GuardMode = 'read' | 'login';

export function requestName(req: unknown): string {
  return String((req as { className?: string } | null)?.className ?? (req as object)?.constructor?.name ?? 'unknown');
}

export function isAllowed(name: string, mode: GuardMode): boolean {
  return READ_ONLY_REQUESTS.has(name) || (mode === 'login' && LOGIN_REQUESTS.has(name));
}

export interface GuardStats {
  allowed: Record<string, number>;
  refused: Record<string, number>;
}

/** Install the allow-list on a GramJS client (idempotent). Returns live counters. */
export function guardTelegramClient(client: TelegramClient, mode: GuardMode = 'read', onRefused?: (name: string) => void): GuardStats {
  const c = client as TelegramClient & { __qbGuard?: GuardStats };
  if (c.__qbGuard) return c.__qbGuard;
  const stats: GuardStats = { allowed: {}, refused: {} };
  const original = client.invoke.bind(client);
  (client as { invoke: typeof client.invoke }).invoke = (async (request: Parameters<typeof client.invoke>[0], ...rest: unknown[]) => {
    const name = requestName(request);
    if (!isAllowed(name, mode)) {
      stats.refused[name] = (stats.refused[name] ?? 0) + 1;
      onRefused?.(name);
      throw new TelegramSafetyViolation(name);
    }
    stats.allowed[name] = (stats.allowed[name] ?? 0) + 1;
    return (original as (...a: unknown[]) => Promise<unknown>)(request, ...rest);
  }) as typeof client.invoke;
  c.__qbGuard = stats;
  return stats;
}

/** Sanity check used by tests and at start-up: the allow-list must not contain any known write. */
export function assertBoundaryIntegrity(): void {
  for (const f of FORBIDDEN_EXAMPLES) if (READ_ONLY_REQUESTS.has(f) || LOGIN_REQUESTS.has(f)) throw new Error(`boundary broken: ${f} allowed`);
  // every allow-listed name must be a real TL request (typos would silently disable a read)
  for (const n of [...READ_ONLY_REQUESTS, ...LOGIN_REQUESTS]) {
    const [ns, cls] = n.split('.');
    const ctor = (Api as unknown as Record<string, Record<string, unknown>>)[ns!]?.[cls!];
    if (typeof ctor !== 'function') throw new Error(`unknown TL request in allow-list: ${n}`);
  }
}
