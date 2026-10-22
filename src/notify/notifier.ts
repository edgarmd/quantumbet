/** Admin channel contract: send cards, receive commands and button presses. */
export interface Button {
  text: string;
  data: string;
}

export interface CommandContext {
  command: string;
  args: string[];
  reply(text: string): Promise<void>;
}

export interface ButtonContext {
  data: string;
  answer(text: string): Promise<void>;
  reply(text: string): Promise<void>;
}

export interface TextContext {
  text: string;
  reply(text: string): Promise<void>;
}

/** Options of a single message: `replyTo` = id of a message this notifier sent (the card hangs from the tipster's original). */
export interface SendOptions {
  replyTo?: string;
}

/** The tipster's original message, as it arrived (text without OCR, and the pick's photos). */
export interface SourceMessage {
  channel: string;
  text?: string;
  /** The pick's photos as the Telegram pipeline downloaded them (kept in memory, never written to disk). */
  photos: Array<{ data: Buffer; mediaType: string }>;
}

export interface Notifier {
  readonly kind: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** `html` = Telegram HTML subset (<b>, <i>, <code>, <pre>). Returns the sent message's id (for a
   * later `edit`), or undefined where that isn't available (e.g. no admin chat configured). */
  send(html: string, buttons?: Button[][], opts?: SendOptions): Promise<string | undefined>;
  /** Re-sends the tipster's original (photo(s) + caption, or the text quoted). Optional: without it only the card is sent. */
  sendSource?(src: SourceMessage): Promise<string | undefined>;
  /** Re-edits a message this notifier sent (its id came back from `send`). Used by the ticket flow to
   * turn an expired proposal into a "🔄 Regenerar" button in place, instead of sending a new message. */
  edit(messageId: string, html: string, buttons?: Button[][]): Promise<void>;
  onCommand(fn: (c: CommandContext) => Promise<void> | void): void;
  onButton(fn: (b: ButtonContext) => Promise<void> | void): void;
  /** Free text from the admin that is NOT a `/command` — e.g. a custom stake amount after "Otro
   * monto". Only called when a handler is registered; otherwise such text is ignored as before. */
  onText(fn: (t: TextContext) => Promise<void> | void): void;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Caption of the tipster's original: who sent it, and its text quoted (collapsed when long). Telegram caps captions at 1024. */
export function sourceCaption(src: SourceMessage, max = 1000): string {
  const head = `📨 <b>${escapeHtml(src.channel)}</b>`;
  const body = (src.text ?? '').trim();
  if (!body) return head;
  const room = max - head.length - 60;
  const t = body.length > room ? `${body.slice(0, room - 1)}…` : body;
  return `${head}\n<blockquote${t.length > 300 ? ' expandable' : ''}>${escapeHtml(t)}</blockquote>`;
}

export const stripHtml = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Logs only (qb serve / no Telegram configured). */
export class ConsoleNotifier implements Notifier {
  readonly kind = 'console';
  private seq = 0;
  constructor(private readonly write: (s: string) => void = (s) => process.stdout.write(`${s}\n`)) {}
  async start() {}
  async stop() {}
  async send(html: string) {
    this.write(stripHtml(html));
    return String(++this.seq);
  }
  async edit(messageId: string, html: string) {
    this.write(`[editado ${messageId}] ${stripHtml(html)}`);
  }
  onCommand() {}
  onButton() {}
  onText() {}
}

/** Records what would be sent (tests). */
export class MemoryNotifier implements Notifier {
  readonly kind = 'memory';
  sent: Array<{ id: string; text: string; buttons?: Button[][]; replyTo?: string; photos?: number }> = [];
  private seq = 0;
  private cmd?: (c: CommandContext) => Promise<void> | void;
  private btn?: (b: ButtonContext) => Promise<void> | void;
  private txt?: (t: TextContext) => Promise<void> | void;
  async start() {}
  async stop() {}
  async send(html: string, buttons?: Button[][], opts?: SendOptions) {
    const id = String(++this.seq);
    this.sent.push({ id, text: stripHtml(html), buttons, ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}) });
    return id;
  }
  async sendSource(src: SourceMessage) {
    const id = String(++this.seq);
    this.sent.push({ id, text: stripHtml(sourceCaption(src)), photos: src.photos.length });
    return id;
  }
  async edit(messageId: string, html: string, buttons?: Button[][]) {
    const row = this.sent.find((s) => s.id === messageId);
    if (row) {
      row.text = stripHtml(html);
      row.buttons = buttons;
    } else {
      this.sent.push({ id: messageId, text: stripHtml(html), buttons });
    }
  }
  onCommand(fn: (c: CommandContext) => Promise<void> | void) {
    this.cmd = fn;
  }
  onButton(fn: (b: ButtonContext) => Promise<void> | void) {
    this.btn = fn;
  }
  onText(fn: (t: TextContext) => Promise<void> | void) {
    this.txt = fn;
  }
  async command(line: string) {
    const [c, ...args] = line.trim().split(/\s+/);
    await this.cmd?.({ command: c!.replace(/^\//, '').toLowerCase(), args, reply: async (t) => { await this.send(t); } });
  }
  async press(data: string) {
    await this.btn?.({ data, answer: async () => {}, reply: async (t) => { await this.send(t); } });
  }
  /** Simulates free text from the admin (e.g. typing a custom stake). No-op if nothing registered. */
  async text(line: string) {
    await this.txt?.({ text: line, reply: async (t) => { await this.send(t); } });
  }
  last(): string {
    return this.sent[this.sent.length - 1]?.text ?? '';
  }
  byId(id: string) {
    return this.sent.find((s) => s.id === id);
  }
}
