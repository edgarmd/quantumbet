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

export interface Notifier {
  readonly kind: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** `html` = Telegram HTML subset (<b>, <i>, <code>, <pre>). */
  send(html: string, buttons?: Button[][]): Promise<void>;
  onCommand(fn: (c: CommandContext) => Promise<void> | void): void;
  onButton(fn: (b: ButtonContext) => Promise<void> | void): void;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const stripHtml = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Logs only (qb serve / no Telegram configured). */
export class ConsoleNotifier implements Notifier {
  readonly kind = 'console';
  constructor(private readonly write: (s: string) => void = (s) => process.stdout.write(`${s}\n`)) {}
  async start() {}
  async stop() {}
  async send(html: string) {
    this.write(stripHtml(html));
  }
  onCommand() {}
  onButton() {}
}

/** Records what would be sent (tests). */
export class MemoryNotifier implements Notifier {
  readonly kind = 'memory';
  sent: Array<{ text: string; buttons?: Button[][] }> = [];
  private cmd?: (c: CommandContext) => Promise<void> | void;
  private btn?: (b: ButtonContext) => Promise<void> | void;
  async start() {}
  async stop() {}
  async send(html: string, buttons?: Button[][]) {
    this.sent.push({ text: stripHtml(html), buttons });
  }
  onCommand(fn: (c: CommandContext) => Promise<void> | void) {
    this.cmd = fn;
  }
  onButton(fn: (b: ButtonContext) => Promise<void> | void) {
    this.btn = fn;
  }
  async command(line: string) {
    const [c, ...args] = line.trim().split(/\s+/);
    await this.cmd?.({ command: c!.replace(/^\//, '').toLowerCase(), args, reply: async (t) => { this.sent.push({ text: stripHtml(t) }); } });
  }
  async press(data: string) {
    await this.btn?.({ data, answer: async () => {}, reply: async (t) => { this.sent.push({ text: stripHtml(t) }); } });
  }
  last(): string {
    return this.sent[this.sent.length - 1]?.text ?? '';
  }
}
