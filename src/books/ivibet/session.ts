/**
 * NOT used for odds: dry-run resolution goes over the public REST feed (feed.ts, engine.ts). Kept for the
 * future real cupón (F3), which will need a browser session.
 *
 * On-demand browser session for Ivibet, over the user's REAL Brave profile (not a dedicated Playwright
 * profile — a blank one trips Cloudflare's bot check, see docs/casas-de-apuestas.md §1.2). Unlike
 * Playdoit's `BrowserSession` (one persistent process, open for the engine's whole lifetime), this one
 * opens right before a resolution/slip action and closes right after: Brave must be fully quit
 * (Cmd+Q) by the user first, because Chromium profiles lock with a `SingletonLock` file and refuse a
 * second process on the same profile dir.
 *
 * Deny-by-default for every non-GET request, always — even in `dryRun`/read mode, as a safety net:
 * nothing in this module should ever need to mutate the account, so if it ever tries, that's a bug,
 * not a feature to allow.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import type { IvibetConfig } from './config.js';

export interface BlockedRequest {
  method: string;
  url: string;
  at: string;
}

export class IvibetSession {
  context?: BrowserContext;
  page?: Page;
  readonly blocked: BlockedRequest[] = [];

  constructor(private readonly cfg: IvibetConfig, private readonly log: Logger = silentLogger) {}

  private assertProfileFree(): void {
    const lock = path.join(this.cfg.braveProfileDir, 'SingletonLock');
    if (fs.existsSync(lock)) {
      throw new EngineError('ACCESS_BLOCKED', 'Brave está abierto — ciérralo por completo (Cmd+Q) antes de continuar', { stage: 'ivibet.session', retryable: true });
    }
  }

  async open(): Promise<void> {
    this.assertProfileFree();
    this.context = await chromium.launchPersistentContext(this.cfg.braveProfileDir, {
      headless: this.cfg.headless,
      executablePath: this.cfg.braveExecutable,
      viewport: { width: 1440, height: 900 },
      locale: 'es-MX',
      timezoneId: 'America/Mexico_City',
    });
    await this.context.route('**/*', (route) => {
      const req = route.request();
      const method = req.method();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.continue();
      this.blocked.push({ method, url: req.url(), at: new Date().toISOString() });
      this.log.warn(`[ivibet] BLOCKED ${method} ${req.url()}`);
      return route.abort('blockedbyclient');
    });
    this.page = this.context.pages().find((p) => /ivibet/i.test(p.url())) ?? this.context.pages()[0] ?? (await this.context.newPage());
    await this.page.goto(this.cfg.baseUrl, { waitUntil: 'domcontentloaded', timeout: this.cfg.navTimeoutMs });
    // the SPA keeps hydrating well after domcontentloaded; the search box isn't interactive yet
    await this.page.waitForTimeout(2500);
  }

  requirePage(): Page {
    if (!this.page || this.page.isClosed()) throw new EngineError('ENGINE_NOT_READY', 'ivibet session not open', { stage: 'ivibet.session' });
    return this.page;
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    this.context = undefined;
    this.page = undefined;
  }
}

/** Open, run `fn`, always close — even on error. One profile lock window per call, as short as possible. */
export async function withIvibetSession<T>(cfg: IvibetConfig, log: Logger, fn: (s: IvibetSession) => Promise<T>): Promise<T> {
  const session = new IvibetSession(cfg, log);
  await session.open();
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}
