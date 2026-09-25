/**
 * Fallback admin channel without a bot: notifications and text commands in the user's own
 * Saved Messages (/ok <id>, /no <id>, /hoy, /siguiente…). No buttons (user accounts cannot send them).
 */
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import type { TelegramClient } from 'telegram';
import type { Button, ButtonContext, CommandContext, Notifier } from './notifier.js';
import { stripHtml } from './notifier.js';

export class SavedMessagesNotifier implements Notifier {
  readonly kind = 'saved-messages';
  private cmd?: (c: CommandContext) => Promise<void> | void;
  private btn?: (b: ButtonContext) => Promise<void> | void;

  constructor(private readonly client: TelegramClient, private readonly chat = 'me') {}

  async start(): Promise<void> {
    const me = await this.client.getMe();
    this.client.addEventHandler(async (e: NewMessageEvent) => {
      const text = e.message.message?.trim() ?? '';
      if (!text.startsWith('/')) return;
      const [c, ...args] = text.split(/\s+/);
      const command = c!.slice(1).toLowerCase();
      // "/ok <id>" and "/no <id>" stand in for the buttons
      if ((command === 'ok' || command === 'no') && args[0]) {
        await this.btn?.({ data: `${command === 'ok' ? 'prep' : 'drop'}:${args[0]}`, answer: async () => {}, reply: (t) => this.send(t) });
        return;
      }
      await this.cmd?.({ command, args, reply: (t) => this.send(t) });
    }, new NewMessage({ chats: [me.id], outgoing: true }));
  }

  async stop(): Promise<void> {}

  async send(html: string, buttons?: Button[][]): Promise<void> {
    const hints = buttons?.flat().map((b) => `${b.text}: /${b.data.startsWith('prep') ? 'ok' : 'no'} ${b.data.split(':')[1]}`).join('\n');
    await this.client.sendMessage(this.chat, { message: stripHtml(html) + (hints ? `\n\n${hints}` : '') });
  }

  onCommand(fn: (c: CommandContext) => Promise<void> | void): void {
    this.cmd = fn;
  }

  onButton(fn: (b: ButtonContext) => Promise<void> | void): void {
    this.btn = fn;
  }
}
