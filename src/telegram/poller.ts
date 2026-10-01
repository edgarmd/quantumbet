/**
 * Safety net for live reading: Telegram's pushed updates for channels are not guaranteed (GramJS does
 * not recover per-channel update gaps; on 2026-10-01 four picks in a monitored channel never arrived by
 * push while the process ran). Every `intervalMs` the poller asks each watched chat for the messages
 * newer than the last one it saw — `messages.GetHistory` with `min_id`, READ-ONLY and already paced at
 * ≤ 1 request/s by GramjsSource. The pipeline de-duplicates, so push and poll can both deliver a message.
 */
import type { Logger } from '../observability/logger.js';
import { silentLogger } from '../observability/logger.js';
import type { TgMessage } from './model.js';
import type { HistoryOptions } from './source.js';

export interface PollerDeps {
  history: (chatId: string, opts: HistoryOptions) => Promise<TgMessage[]>;
  /** Chats to read now (changes when the folder sync adds/removes channels). */
  chats: () => string[];
  /** Last message already processed for a chat (store), if any. */
  lastId: (chatId: string) => number | undefined;
  push: (m: TgMessage) => Promise<void>;
  intervalMs?: number;
  log?: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface PollerStats {
  cycles: number;
  fetched: number;
  errors: number;
  lastCycleAt?: number;
  lastOkAt?: number;
  lastError?: string;
}

export class TelegramPoller {
  readonly stats: PollerStats = { cycles: 0, fetched: 0, errors: 0 };
  private readonly last = new Map<string, number>();
  private running = false;
  private readonly intervalMs: number;
  private readonly log: Logger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly d: PollerDeps) {
    this.intervalMs = d.intervalMs ?? 20_000;
    this.log = d.log ?? silentLogger;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.()));
    this.now = d.now ?? Date.now;
  }

  /** One pass over every watched chat. Never throws: a failing chat is logged and retried next cycle. */
  async tick(): Promise<number> {
    let fetched = 0;
    let failed = 0;
    for (const chat of this.d.chats()) {
      try {
        if (!this.last.has(chat)) {
          const known = this.d.lastId(chat);
          if (known !== undefined) this.last.set(chat, known);
          else {
            // a chat never read before (just added to the folder): start from its newest message, so old
            // history is not re-processed (and never paid for with LLM calls)
            const newest = await this.d.history(chat, { limit: 1 });
            this.last.set(chat, newest.at(-1)?.messageId ?? 0);
            continue;
          }
        }
        const msgs = await this.d.history(chat, { limit: 100, minId: this.last.get(chat) });
        for (const m of msgs) {
          await this.d.push(m);
          if (m.messageId > (this.last.get(chat) ?? 0)) this.last.set(chat, m.messageId);
        }
        fetched += msgs.length;
      } catch (e) {
        failed++;
        this.stats.errors++;
        this.stats.lastError = `${chat}: ${e instanceof Error ? e.message : e}`;
        this.log.warn(`[telegram] poll ${chat} failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.stats.cycles++;
    this.stats.fetched += fetched;
    this.stats.lastCycleAt = this.now();
    if (!failed) this.stats.lastOkAt = this.stats.lastCycleAt;
    if (fetched) this.log.info(`[telegram] poll: ${fetched} new message(s)`);
    return fetched;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void (async () => {
      while (this.running) {
        const t0 = this.now();
        await this.tick();
        await this.sleep(Math.max(1000, this.intervalMs - (this.now() - t0)));
      }
    })();
  }

  /** Stops after the current pass (does not wait for the pause between passes). */
  stop(): void {
    this.running = false;
  }
}
