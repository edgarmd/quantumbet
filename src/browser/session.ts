import fs from 'node:fs';
import { KEEP_LOGIN_EVERY_MS, sessionCookiesToKeep } from './keep-login.js';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { EngineConfig } from '../config/config.js';
import { EngineError } from '../engine/errors.js';
import type { Logger } from '../observability/logger.js';
import type { PageHealth } from '../betslip/driver.js';
import { PAGE_HELPER } from './page-helper.js';
import { SafetyGuard } from './safety.js';

/** Cada cuánto se consulta la sesión de Playdoit (y con eso se mantiene viva del lado del servidor). */
/** Cada cuánto se pregunta a Playdoit si la sesión sigue (/api/player/initDetails). 5 min (antes 1: 1 440 llamadas/día). */
export const LOGIN_PING_MS = 5 * 60_000;
const THIRD_PARTY = /(googletagmanager|google-analytics|doubleclick|googleadservices|optimove|d2wzl9lnvjz3bh\.cloudfront|branch\.io|app\.link|fanplayr|freshchat|sentry\.io|tm\.ads\.sportradar|inpref\.com|facebook|tiktok|hotjar|clarity\.ms)/i;

interface Probe {
  blocked: boolean;
  challenge: boolean;
  widgetError: boolean;
  modals: Array<{ text: string }>;
  inactive: boolean;
  counters: { connectionError: number; signOut: number; tokenExpired: number; signIn: number };
}

/**
 * Owns the long-lived, headed, persistent-profile browser with Playdoit loaded and the SDK warm.
 * The user logs in manually once (npm run login); the profile keeps the session.
 */
export class BrowserSession {
  context?: BrowserContext;
  page?: Page;
  readonly safety: SafetyGuard;
  private healthCache?: PageHealth;
  private loggedInCache?: { value: boolean | undefined; at: number };
  private lastLoginOkAt?: number;
  private lastLoginState?: boolean;
  /** Momentos en que la propia página pidió /logout (para saber quién cerró la sesión). */
  private readonly logoutCalls: number[] = [];
  private timers: NodeJS.Timeout[] = [];
  /** Last page errors (console errors, uncaught exceptions, failed Playdoit/Altenar requests). */
  readonly recentErrors: string[] = [];

  constructor(private readonly cfg: EngineConfig, private readonly log: Logger) {
    this.safety = new SafetyGuard(cfg.blockPlacement, log);
  }

  get isOpen(): boolean {
    return !!this.page && !this.page.isClosed();
  }

  async start(opts: { waitReady?: boolean } = {}): Promise<void> {
    if (this.cfg.headless) this.log.warn('headless mode requested: Cloudflare blocks headless Chromium on www.playdoit.mx (403)');
    fs.mkdirSync(this.cfg.profileDir, { recursive: true });
    this.context = await chromium.launchPersistentContext(this.cfg.profileDir, {
      headless: this.cfg.headless,
      executablePath: this.cfg.browserExecutable,
      viewport: { width: 1440, height: 900 },
      locale: 'es-MX',
      timezoneId: 'America/Mexico_City',
      // requests served by a Service Worker would bypass context.route (and thus the placement block)
      serviceWorkers: 'block',
    });
    await this.context.addInitScript({ content: PAGE_HELPER });
    await this.safety.install(this.context);
    if (this.cfg.blockThirdParty) {
      await this.context.route((u) => THIRD_PARTY.test(u.hostname), (r) => r.abort('blockedbyclient'));
    }
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
    // pestañas restauradas de la sesión anterior: fuera (solo trabaja la primera)
    for (const extra of this.context.pages().slice(1)) await extra.close().catch(() => undefined);
    this.page.on('crash', () => this.log.error('page crashed'));
    this.page.on('pageerror', (e) => this.remember(`pageerror: ${e.message}`));
    this.page.on('console', (m) => { if (m.type() === 'error') this.remember(`console: ${m.text()}`); });
    this.page.on('request', (r) => {
      if (/playdoit\.mx\/.*\/logout\b/i.test(r.url())) { this.logoutCalls.push(Date.now()); this.log.warn(`[login] la página de Playdoit pidió ${r.method()} /logout`); }
    });
    // «Error desconocido» al entrar (2026-11-17): se anota QUÉ respondió Playdoit a llamadas que no son GET (login incluido) cuando
    // fallan: ruta, código HTTP, cf-mitigated y el código/mensaje de error de la respuesta. Nunca el cuerpo de la petición (contraseña).
    this.page.on('response', (res) => {
      const req = res.request();
      const u = new URL(res.url());
      if (!/playdoit\.mx$/i.test(u.hostname) || req.method() === 'GET' || res.status() < 400) return;
      const cf = res.headers()['cf-mitigated'];
      void res.text().then((t) => {
        const code = t.match(/"(?:errorCode|code|error|message|errorMessage)"\s*:\s*"?([^",}]{1,80})/i)?.[1];
        const html = /^\s*</.test(t) ? (/cloudflare|cf-chl|just a moment/i.test(t) ? ' (página de Cloudflare)' : ' (HTML)') : '';
        this.log.warn(`[login] Playdoit respondió ${req.method()} ${u.pathname} → ${res.status()}${cf ? ` cf-mitigated: ${cf}` : ''}${code ? ` · ${code}` : ''}${html}`);
      }).catch(() => this.log.warn(`[login] Playdoit respondió ${req.method()} ${u.pathname} → ${res.status()}`));
    });
    this.page.on('requestfailed', (r) => { if (/playdoit\.mx|biahosted/.test(r.url())) this.remember(`requestfailed: ${r.url().split('?')[0]} ${r.failure()?.errorText ?? ''}`); });
    await this.gotoHome();
    if (opts.waitReady !== false) {
      try {
        // normal mount takes ~2 s; if nothing after 12 s the shell gave up mounting → reload once
        await this.waitReady(Math.min(12_000, this.cfg.readyTimeoutMs));
      } catch (e) {
        if (!(e instanceof EngineError) || e.code !== 'PAGE_NOT_READY') throw e;
        this.log.warn('sportsbook did not mount; reloading once', { recentErrors: this.recentErrors.slice(-8) });
        await this.gotoHome();
        await this.waitReady();
      }
      await this.health({ force: true }).catch(() => undefined); // prime the cache used by preflight
    }
    this.timers.push(setInterval(() => void this.health({ force: true }).catch(() => {}), this.cfg.healthIntervalMs));
    this.timers.push(setInterval(() => void this.keepAlive().catch(() => {}), this.cfg.keepAliveMs));
    // the login is a session cookie (JSESSIONID) the browser drops on its next start: keep it in the profile (src/browser/keep-login.ts)
    this.timers.push(setInterval(() => void this.keepLogin(), KEEP_LOGIN_EVERY_MS));
    for (const t of this.timers) t.unref();
  }

  private remember(line: string) {
    this.recentErrors.push(`${new Date().toISOString().slice(11, 23)} ${line.slice(0, 300)}`);
    if (this.recentErrors.length > 50) this.recentErrors.shift();
  }

  requirePage(): Page {
    if (!this.page || this.page.isClosed()) throw new EngineError('ENGINE_NOT_READY', 'browser page is not open');
    return this.page;
  }

  async gotoHome(): Promise<void> {
    const page = this.requirePage();
    const res = await page.goto(this.cfg.baseUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch((e) => {
      throw new EngineError('PAGE_NOT_READY', `navigation failed: ${e instanceof Error ? e.message : e}`);
    });
    if (res && res.status() === 403) {
      const title = await page.title().catch(() => '');
      throw new EngineError('ACCESS_BLOCKED', `Playdoit returned 403 (${title})`, { retryable: false });
    }
  }

  /** Wait until the WSDK public API, the shadow root and sportsbook content are present. */
  async waitReady(timeoutMs = this.cfg.readyTimeoutMs): Promise<void> {
    const page = this.requirePage();
    const start = Date.now();
    let last: unknown;
    while (Date.now() - start < timeoutMs) {
      const [ready, probe] = await Promise.all([
        page.evaluate(() => (window as unknown as { __qb?: { ready(): unknown } }).__qb?.ready() ?? null).catch(() => null),
        this.probe().catch(() => null),
      ]);
      last = ready;
      if (probe?.blocked) throw new EngineError('ACCESS_BLOCKED', 'Cloudflare "Acceso bloqueado" page', { retryable: false });
      if (probe?.challenge) throw new EngineError('CAPTCHA_OR_CHALLENGE', 'Cloudflare challenge shown — resolve it manually in the browser window', { retryable: false });
      const r = ready as { wsdk: boolean; shadow: boolean; content: boolean; sportsbookReady: boolean } | null;
      if (r?.wsdk && r.shadow && (r.content || r.sportsbookReady)) {
        this.log.info(`sportsbook ready in ${Date.now() - start} ms`);
        return;
      }
      await page.waitForTimeout(100);
    }
    throw new EngineError('PAGE_NOT_READY', `sportsbook not ready after ${timeoutMs} ms`, { details: { ready: last, recentErrors: this.recentErrors.slice(-10) } });
  }

  async probe(): Promise<Probe | null> {
    const page = this.requirePage();
    return page.evaluate(() => (window as unknown as { __qb?: { probe(): unknown } }).__qb?.probe() ?? null) as Promise<Probe | null>;
  }

  /** Session check via the shell's own endpoint (same origin, cookies). Cached 5 min unless forced. */
  async loggedIn(force = false): Promise<boolean | undefined> {
    const now = Date.now();
    // cada ~1 min (antes 5): esta consulta es lo único que le dice al servidor de Playdoit que la sesión sigue en uso. Con 5 min
    // la sesión se caía sola 6–16 min después de iniciarla (2026-11-09, tres veces en un día)
    if (!force && this.loggedInCache && now - this.loggedInCache.at < LOGIN_PING_MS) return this.loggedInCache.value;
    const page = this.requirePage();
    const res = await page
      .evaluate(async () => {
        try {
          const r = await fetch('/api/player/initDetails', { credentials: 'include' });
          const j = await r.json();
          const ok = !(j && (j.error === 'NoAvailableSessionException' || j.errorCode === 115));
          // lo justo para saber POR QUÉ se cerró (sin datos de la cuenta): estado HTTP, error y qué cookies de sesión quedan
          const names = document.cookie.split(';').map((c) => c.split('=')[0]!.trim()).filter((n) => /sess|auth|token|jsession/i.test(n));
          return { ok, why: `HTTP ${r.status} · ${j?.error ?? j?.errorCode ?? 'ok'} · cookies visibles: ${names.join(',') || 'ninguna'}` };
        } catch (e) {
          return { ok: null, why: String(e) };
        }
      })
      .catch(() => ({ ok: null, why: 'la página no respondió' }));
    const value = res.ok;
    // al cambiar de iniciada a cerrada, al log el motivo (2026-11-09: se cerró 6 min después de iniciar y no se sabía por qué)
    // el estado anterior va aparte: invalidateLogin() borra la caché en cada revisión cuando la página ya vio un signOut, y con la
    // caché vacía el cambio iniciada→cerrada nunca se anotaba (2026-11-10 11:12)
    const before = this.lastLoginState;
    if (value === true || value === false) this.lastLoginState = value;
    if (before === true && value === false) {
      // si la página misma pidió /logout es un cierre del lado del navegador; si no, la cerró el servidor (otra sesión con tu cuenta
      // —celular, otra Mac— o vencimiento). «última OK hace N s» separa las dos: con N≈60 no fue por falta de uso
      const okAgo = this.lastLoginOkAt ? Math.round((now - this.lastLoginOkAt) / 1000) : undefined;
      const lo = this.logoutCalls.filter((t) => now - t < 10 * 60_000).length;
      this.log.warn(`[login] Playdoit cerró la sesión: ${res.why} · última comprobación OK hace ${okAgo ?? '?'} s · ${lo ? `la página pidió /logout ${lo} vez/veces` : 'la página NO pidió /logout (la cerró el servidor: ¿sesión abierta en otro lado?)'}`);
      // lo que el widget de apuestas avisó antes (token vencido, salida, actividad), con la hora: dice qué pasó primero
      const evs = await page
        .evaluate(() => ((window as unknown as { __qb?: { events: Array<{ t: number; ev: string; d: string | null }> } }).__qb?.events ?? [])
          .filter((e) => /SignIn|SignOut|TokenExpiration|ActivityChange/.test(e.ev)).slice(-8))
        .catch(() => [] as Array<{ t: number; ev: string; d: string | null }>);
      const errs = this.recentErrors.filter((l) => !/googletag|analytics|facebook|tiktok/i.test(l)).slice(-5);
      if (errs.length) this.log.warn(`[login] últimos errores de la página: ${errs.join(' · ')}`);
      if (evs.length) this.log.warn(`[login] avisos del widget antes del cierre: ${evs.map((e) => `${new Date(e.t).toLocaleTimeString('es-MX', { hour12: false })} ${e.ev.replace(/^onUser/, '')}${e.d && e.d !== 'null' ? ` ${e.d.slice(0, 60)}` : ''}`).join(' · ')}`);
    }
    if (value === true) this.lastLoginOkAt = now;
    this.loggedInCache = { value: value ?? undefined, at: now };
    return value ?? undefined;
  }

  invalidateLogin(): void {
    this.loggedInCache = undefined;
  }

  async health(opts: { force?: boolean; maxAgeMs?: number } = {}): Promise<PageHealth> {
    const now = Date.now();
    // the background timer refreshes every healthIntervalMs; allow 2× so preflight never races it
    const maxAge = opts.maxAgeMs ?? this.cfg.healthIntervalMs * 2;
    if (!opts.force && this.healthCache && now - this.healthCache.checkedAt < maxAge) return this.healthCache;
    if (!this.isOpen) {
      return { ready: false, wsdk: false, shadow: false, blocked: false, challenge: false, widgetError: false, inactive: false, modals: [], connectionErrors: 0, placementBlocked: this.safety.blocked, checkedAt: now };
    }
    const page = this.requirePage();
    const [ready, probe] = await Promise.all([
      page.evaluate(() => (window as unknown as { __qb?: { ready(): unknown } }).__qb?.ready() ?? null).catch(() => null) as Promise<{ wsdk: boolean; shadow: boolean; content: boolean; sportsbookReady: boolean } | null>,
      this.probe().catch(() => null),
    ]);
    const prev = this.healthCache;
    if (probe && prev && (probe.counters.signOut > 0 || probe.counters.tokenExpired > 0)) this.invalidateLogin();
    const loggedIn = await this.loggedIn();
    this.healthCache = {
      ready: !!(ready?.wsdk && ready.shadow),
      wsdk: !!ready?.wsdk,
      shadow: !!ready?.shadow,
      blocked: !!probe?.blocked,
      challenge: !!probe?.challenge,
      widgetError: !!probe?.widgetError,
      inactive: !!probe?.inactive,
      modals: probe?.modals ?? [],
      loggedIn,
      connectionErrors: probe?.counters.connectionError ?? 0,
      placementBlocked: this.safety.blocked,
      checkedAt: now,
    };
    return this.healthCache;
  }

  /**
   * Keep the SDK polling alive in a long-lived page (inactivity timer defaults to 2700 s), and look «in use» to the page itself:
   * nadie mueve el mouse en esta ventana, así que se simula actividad (sin clics: un movimiento y una tecla neutra sobre el documento).
   */
  async keepAlive(): Promise<void> {
    const page = this.requirePage();
    await page.evaluate(() => {
      const w = (window as unknown as { altenarWSDK?: { resumeActivity?: () => void } }).altenarWSDK;
      w?.resumeActivity?.();
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }));
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Shift' }));
    });
  }

  async recover(): Promise<void> {
    this.log.warn('recovering page (reload)');
    this.healthCache = undefined;
    await this.gotoHome();
    await this.waitReady();
  }

  async screenshot(name: string): Promise<string | undefined> {
    if (!this.isOpen) return undefined;
    const dir = path.join(this.cfg.logDir, 'screens');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${name.replace(/[^a-z0-9_-]/gi, '_')}.png`);
    await this.requirePage().screenshot({ path: file, timeout: 5000, animations: 'disabled' }).catch(() => undefined);
    return file;
  }

  private async keepLogin(): Promise<void> {
    const ctx = this.context;
    if (!ctx) return;
    const keep = sessionCookiesToKeep(await ctx.cookies().catch(() => []), /(?:^|\.)playdoit\.mx$/i, Math.floor(Date.now() / 1000));
    if (keep.length) await ctx.addCookies(keep).catch(() => undefined);
  }

  async close(): Promise<void> {
    await this.keepLogin(); // a login from the last few seconds
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.page = undefined;
  }
}
