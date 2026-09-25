/**
 * Internal message model. Telegram is only one source of `TgMessage`s: fixtures, saved messages
 * or mocks produce the same shape, so the whole pipeline can be tested without touching Telegram.
 */
export interface TgMedia {
  kind: 'photo' | 'document' | 'webpage' | 'other';
  mime?: string;
  width?: number;
  height?: number;
  size?: number;
  /** Fixtures: path of the image relative to the fixture file. */
  file?: string;
}

export interface TgMessage {
  chatId: string;
  chatTitle?: string;
  messageId: number;
  /** ISO time the message was posted. */
  date: string;
  editDate?: string;
  senderId?: string;
  text: string;
  groupedId?: string;
  replyToId?: number;
  forwarded: boolean;
  media?: TgMedia;
  urls: string[];
  /** Other message ids merged into this one (album parts). */
  parts?: number[];
  /** Every photo of an album (first one also in `media`). */
  photos?: Array<{ messageId: number; media: TgMedia }>;
}

export interface TgChat {
  chatId: string;
  title: string;
  username?: string;
  type: 'channel' | 'group' | 'user' | 'bot';
  /** Only meaningful for dialogs listing (unread counters are NOT changed by reading). */
  lastMessageAt?: string;
}

const isImage = (x?: TgMedia) => x?.kind === 'photo' || (x?.kind === 'document' && /^image\//.test(x.mime ?? ''));
export const hasPhoto = (m: TgMessage) => isImage(m.media) || !!m.photos?.length;
/** All photos of a message (album-aware). */
export const photosOf = (m: TgMessage): Array<{ messageId: number; media: TgMedia }> => m.photos?.length ? m.photos : isImage(m.media) ? [{ messageId: m.messageId, media: m.media! }] : [];

const URL_RE = /\b(?:https?:\/\/|t\.me\/|wa\.me\/|bit\.ly\/)[^\s)]+/gi;
export const extractUrls = (text: string) => [...text.matchAll(URL_RE)].map((m) => m[0]);

/** Album parts (same groupedId) → one message: texts joined, first photo kept, part ids listed. */
export function mergeAlbum(parts: TgMessage[]): TgMessage {
  const sorted = [...parts].sort((a, b) => a.messageId - b.messageId);
  const first = sorted[0]!;
  const text = sorted.map((p) => p.text).filter(Boolean).join('\n');
  const photos = sorted.flatMap((p) => photosOf(p));
  return { ...first, text, urls: sorted.flatMap((p) => p.urls), parts: sorted.map((p) => p.messageId), media: sorted.find((p) => p.media)?.media ?? first.media, photos };
}
