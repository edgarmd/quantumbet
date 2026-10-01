/**
 * Ivibet's cupón, prepared automatically (selections only — never placed). The cupón lives on Ivibet's
 * server, so what is added here also shows in the Ivibet app on the phone.
 *
 * Runs a background (headless) Brave over the DEDICATED profile `.profile-ivibet` where the user logged
 * in once (`npx tsx tools/ivibet-session.ts`). Requests are made from inside that page, with the page's
 * own session; the token never leaves the browser.
 *
 * Network guard (deny by default): every non-GET request is aborted except `POST /api/v2/coupon/add`, and
 * GETs that act on the account in Ivibet's code (one-click bet = GET coupon/add, /bet/…, gold bet,
 * freebets) are aborted too. The only state-changing GET used here is `coupon/del`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import type { IvibetOddRef } from './convert.js';

const API = 'https://platform.ivibettnow.com/api/';
const ALLOWED_POST = /^\/api\/v2\/coupon\/add$/;
/** GETs that act on the account in Ivibet's own code (one-click bet is a GET to coupon/add): never sent. */
const DENIED_GET = /\/coupon\/add|\/bet\/|\/bets?\/make|set-gold|freebet|cashout|withdraw|deposit/i;

export interface IvibetSlipOptions {
  profileDir?: string;
  executablePath?: string;
  headless?: boolean;
  log?: Logger;
}

export interface CouponView {
  count: number;
  eventIds: number[];
}

export class IvibetSlip {
  private ctx?: BrowserContext;
  private page?: Page;
  private opening?: Promise<Page>;
  private readonly log: Logger;
  readonly blocked: string[] = [];

  constructor(private readonly o: IvibetSlipOptions = {}) {
    this.log = o.log ?? silentLogger;
  }

  get profileDir(): string {
    return path.resolve(this.o.profileDir ?? '.profile-ivibet');
  }

  /** True when the dedicated profile exists (the user logged in at least once). */
  configured(): boolean {
    return fs.existsSync(this.profileDir);
  }

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    this.opening ??= (async () => {
      if (!this.configured()) throw new EngineError('ENGINE_NOT_READY', 'Ivibet: falta iniciar sesión una vez (npx tsx tools/ivibet-session.ts)', { stage: 'ivibet.slip', retryable: false });
      const exe = this.o.executablePath ?? process.env.IVIBET_BRAVE_EXECUTABLE ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
      this.ctx = await chromium.launchPersistentContext(this.profileDir, { headless: this.o.headless ?? true, executablePath: fs.existsSync(exe) ? exe : undefined, locale: 'es-MX', timezoneId: 'America/Mexico_City', serviceWorkers: 'block' });
      await this.ctx.route('**/*', (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const m = req.method();
        const ivibet = /ivibet/i.test(u.hostname);
        if ((m === 'GET' || m === 'HEAD' || m === 'OPTIONS') && !(ivibet && DENIED_GET.test(u.pathname))) return route.continue();
        if (ivibet && m === 'POST' && ALLOWED_POST.test(u.pathname)) return route.continue();
        this.blocked.push(`${m} ${u.hostname}${u.pathname}`);
        if (this.blocked.length > 50) this.blocked.shift();
        return route.abort('blockedbyclient');
      });
      const page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
      await page.goto('https://ivibettnow.com/mx/prematch', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      // the SPA redirects/re-renders right after loading: let it settle before running calls in it
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      this.page = page;
      this.ctx.on('close', () => { this.page = undefined; this.ctx = undefined; });
      return page;
    })().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  /** One API call from inside the logged-in page (Bearer token read there, never returned). */
  private async call(method: 'GET' | 'POST', route: string, params: Record<string, unknown> = {}, attempt = 0): Promise<{ status: number; body: { status?: string; data?: unknown; message?: string } }> {
    try {
      return await this.callOnce(method, route, params);
    } catch (e) {
      // a navigation of the SPA can interrupt the page context; reads are safe to retry, and an add is
      // retried only when it never reached the network (context destroyed before fetch resolved is ambiguous:
      // the cupón is read again by the caller, so a duplicate add would just be the same selection)
      if (attempt < 2 && /Execution context was destroyed|Target closed|navigat/i.test(String(e))) {
        await new Promise((r) => setTimeout(r, 1500));
        return this.call(method, route, params, attempt + 1);
      }
      throw e;
    }
  }

  private async callOnce(method: 'GET' | 'POST', route: string, params: Record<string, unknown>): Promise<{ status: number; body: { status?: string; data?: unknown; message?: string } }> {
    const page = await this.open();
    return page.evaluate(
      async ({ api, method, route, params }) => {
        const tok = (JSON.parse(localStorage.getItem('customer') || '{}') as { token?: string }).token;
        const headers: Record<string, string> = { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest', 'client-timezone': 'America/Mexico_City' };
        if (tok) headers.authorization = `Bearer ${tok}`;
        let url = `${api}${route}?_trlang=mx`;
        let body: string | undefined;
        if (method === 'GET') url += Object.entries(params).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('');
        else { headers['content-type'] = 'application/json'; body = JSON.stringify(params); }
        const r = await fetch(url, { method, headers, body });
        let parsed: unknown = null;
        try { parsed = await r.json(); } catch { /* not json */ }
        return { status: r.status, body: (parsed ?? {}) as { status?: string; data?: unknown; message?: string } };
      },
      { api: API, method, route, params },
    );
  }

  async loggedIn(): Promise<boolean> {
    const r = await this.call('GET', 'user/is-auth');
    return (r.body.data as { isAuth?: boolean } | undefined)?.isAuth === true;
  }

  async coupon(): Promise<CouponView> {
    const r = await this.call('GET', 'v4/coupon/get');
    const bets = ((r.body.data as { bets?: Array<{ eventId?: number }> } | undefined)?.bets ?? []);
    return { count: bets.length, eventIds: bets.map((b) => Number(b.eventId)).filter(Number.isFinite) };
  }

  /** Adds each selection to the cupón. Throws with Ivibet's message when one is refused. */
  async add(refs: IvibetOddRef[]): Promise<CouponView> {
    if (!(await this.loggedIn())) throw new EngineError('NOT_LOGGED_IN', 'Ivibet: la sesión del perfil dedicado no está iniciada (npx tsx tools/ivibet-session.ts)', { stage: 'ivibet.slip', retryable: false });
    for (const ref of refs) {
      const r = await this.call('POST', 'v2/coupon/add', { outcomeId: ref.outcomeId, eventId: ref.eventId, marketId: ref.marketId, specifiers: ref.specifiers ?? '', outcomeType: ref.outcomeType, eventType: 0, madeFrom: 1 });
      if (r.status !== 200 || r.body.status !== 'ok') throw new EngineError('SELECTION_NOT_FOUND', `Ivibet no aceptó la selección: ${r.body.message ?? r.status}`, { stage: 'ivibet.slip', details: r.body });
    }
    this.log.info(`[ivibet] cupón: +${refs.length} selección(es)`);
    return this.coupon();
  }

  /** Removes only these events from the cupón (the user's own selections stay). */
  async remove(eventIds: number[]): Promise<CouponView> {
    for (const eventId of [...new Set(eventIds)]) await this.call('GET', 'v2/coupon/del', { eventId, eventType: 0 });
    return this.coupon();
  }

  async close(): Promise<void> {
    await this.ctx?.close().catch(() => undefined);
  }
}
