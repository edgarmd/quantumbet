/**
 * Novibet's cupón ("Boleto"), prepared in a visible browser — selections and stake ONLY, never placed.
 *
 * Same idea as Betway's: open the match page, press the odds buttons exactly as a person would, type the stake;
 * the window stays open for the user to review and press "Apostar" themselves. Nothing here logs in, types
 * credentials or presses that button (NOVIBET_PLACE_TEXT is checked before every click).
 *
 * Observed live 2026-10-16 (tools/research/novibet_betslip_click_probe.mjs, novibet_tabs_probe.mjs):
 *  - Cloudflare lets a DEDICATED profile through (`.profile-novibet`, no need for the user's real Brave); the cupón
 *    works anonymously — the user logs in on that window, by hand, only to bet.
 *  - Match page: `/apuestas-deportivas/matches/<slug>/e<eventId>`. Markets live in tabs (Goles, Córners, Tarjetas…,
 *    = the feed's filterAlias). Each market is `app-event-marketview#<marketId>`; markets with several lines (goals,
 *    corners, cards, team totals) are ONE view whose id concatenates every line's marketId and which lists all the
 *    lines' buttons, so no line selector is needed. A button is `sb-market-bet-item.marketDisplay_item` with a
 *    `.marketBetItem_caption` ("Más de 2.5", a team name) and, once chosen, `.marketBetItem.selected`.
 *  - Pressing a button calls `toggleitem`, which ALTERNATES: pressing a chosen one removes it → `add()` checks state.
 *  - The cupón starts collapsed ("Boleto N" bottom right); its stake box is `input.betslipInput_display`. Each key
 *    fires a `saveamounts` whose response re-renders the field: digits are typed one by one, awaiting each response
 *    (`fill()` shows the number without saving it — the "Apostar" button stays disabled).
 *
 * Network guard while automating: `novibetRequestBlocked` (guard.ts) — deny by default, only open/toggle/saveamounts
 * may leave under /spt/betslips/. `release()` lifts it so the user's own final click works.
 *
 * Placement by the bot (`place`, 2026-11-06): only after the user's «Apostar» + 2FA in Telegram, only with
 * QB_ALLOW_PLACEMENT=1, only for the cupón this bot armed for THAT pick (`claim`), and only if the cupón still shows the
 * approved amount. The guard goes back ON and arms a ONE-SHOT permission: the first request it would block (a Novibet
 * write that is not account/payments/cash-out) leaves once and is logged — the placing call has never been captured, so
 * its exact path is learned here and should then be named in guard.ts. The cupón is `oddsChangeStrategy: Reject`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Cookie, type Locator, type Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import type { FeedSession, MarketFilterAlias } from './feed.js';
import { americanToDecimal } from '../../altenar/odds.js';
import { NOVIBET_PLACE_TEXT, novibetPlacementCandidate, novibetRequestBlocked } from './guard.js';
import { profileHolderPid } from './profile.js';
import { KEEP_LOGIN_EVERY_MS, sessionCookiesToKeep } from '../../browser/keep-login.js';

/** Tab label(s) of the match page per feed category (soccer confirmed 2026-10-16 on a Liga MX match; basketball 2026-10-22 on NBA). */
export const TAB_BY_ALIAS: Record<MarketFilterAlias, string[]> = {
  MAIN: ['Apuestas Principales'],
  GOALS: ['Goles'],
  HALVES: ['Mitades', 'Apuestas a la mitad'],
  PLAYERS: ['Jugadores'],
  PLAYER_SPECIALS: ['Especiales para jugadores'],
  CORNERS: ['Córners'],
  CARDS: ['Tarjetas'],
  STATS: ['Estadísticas'],
  SPECIALS: ['Especiales'],
  ASIAN: ['Lineas Asiáticas'],
  TEAMS: ['Apuestas al equipo'],
  PERIODS: ['Apuestas al cuarto'],
};

export interface NovibetSlipOptions {
  profileDir?: string;
  executablePath?: string;
  headless?: boolean;
  log?: Logger;
  /**
   * Text of a yellow tag shown at the top of every page of this window, so the person knows WHICH agent owns it when
   * several windows are open (e.g. «AGENTE «JORNADA»»). Visual only: it ignores clicks and never changes the page.
   */
  banner?: string;
  /**
   * This program calls `close()` on SIGINT, SIGTERM and SIGHUP. Without it Playwright also reacts to them and its exit handler
   * kills the browser before the cookies reach the disk, which loses a login from the last 30 s.
   */
  closesOnSignals?: boolean;
  /**
   * Modo ligero (2026-11-17, tras el bloqueo de Cloudflare): recarga de mantenimiento cada 45 min (no 8), la ventana se cierra
   * sola tras 15 min sin uso y, al primer reto de Cloudflare, Novibet se pausa 24 h sin mandar ni una petición más.
   */
  light?: boolean;
  /** Aviso hacia fuera (bot) cuando Novibet se pausa sola por Cloudflare. */
  onPaused?: (until: Date, why: string) => void;
}

export interface NovibetPick {
  eventId: number;
  /** Match page (engine.ts `matchUrl`). */
  url: string;
  marketId: number;
  /** Selection text as the page shows it (NovibetRef.caption). */
  caption: string;
  /** Tab to open first (NovibetRef.alias); the others are tried if the market is not there. */
  alias?: MarketFilterAlias;
  /** Title of the market. Only for a match being played: its page has no marketId in the DOM (see `buttonFor`). */
  market?: string;
}

/** Verdict of the bot's single «Apostar» click in Novibet (same words as Playdoit's PlaceOutcome). */
export interface NovibetPlaceOutcome {
  outcome: 'accepted' | 'rejected' | 'odds_changed' | 'insufficient' | 'not_logged_in' | 'mismatch' | 'not_held' | 'unknown';
  detail?: string;
  /** The request the one-shot permission let out (method + path), to document the placing call. */
  call?: string;
}

/** What the cupón says after the click. Pure (tests/unit/novibet-place.test.ts). */
export function placeVerdict(status: number | undefined, text: string): NovibetPlaceOutcome['outcome'] {
  const t = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/saldo insuficiente|fondos insuficientes|insufficient/.test(t)) return 'insufficient';
  if (/cambi(o|aron) (la cuota|las cuotas|el momio|los momios)|aceptar cambios|cuotas? (ha|han) cambiado|odds? (have )?changed/.test(t)) return 'odds_changed';
  if (status !== undefined && status >= 400) return 'rejected';
  if (/rechazad|no se pudo (realizar|colocar)|suspendid|no esta disponible|error al/.test(t)) return 'rejected';
  if (/(apuesta|boleto|jugada)s? (realizad|aceptad|colocad|confirmad)|(realizad|aceptad|colocad|confirmad)[ao]s? (con exito|correctamente)|exito|ticket|recibo|codigo de (la )?apuesta|id de (la )?apuesta/.test(t)) return 'accepted';
  return status !== undefined && status < 300 ? 'accepted' : 'unknown';
}

export interface NovibetSlipView {
  /** Picks that are chosen in the cupón. */
  selected: NovibetPick[];
  /** Text of the cupón panel as the user sees it (selections, odds, stake). */
  text: string;
  /**
   * false when the cupón says "Selecciones no combinables" (two selections of the same match cannot be a normal
   * parlay: no "Parley" box appears, only singles, and a "Crear Bet Builder" button for that match).
   */
  combinable: boolean;
  /** "Creador de apuestas" blocks in the cupón (one per match whose legs were merged), as the house shows them. */
  betBuilders: Array<{ legs: number; american: string; decimal?: number }>;
  /** The combined parlay odds the cupón shows ("Parley +663"), American. */
  parleyAmerican?: string;
  /** The same, decimal (exact when the page shows decimal odds). */
  parleyDecimal?: number;
  /**
   * true when the house says it will drop a redundant leg of a Bet Builder («Esta opción será eliminada… no aumenta el
   * momio total… Eliminar selecciones innecesarias»): e.g. corners over 9.5 already includes over 7.5. The combo is then
   * priced WITHOUT that leg (3 legs goals+1.5, corners+7.5, corners+9.5 paid 1.87, not the 2.26 product).
   */
  redundant?: boolean;
}

/**
 * Odds as the page shows them: American («+188», «-105») or DECIMAL («1.95») — it is a preference of the page and it
 * changes (a decimal window made the American-only reader miss the Parley and type the stake in the wrong box).
 */
const ODDS = String.raw`([+-]\d{2,5}|\d{1,3}\.\d{1,3})`;
function oddsOf(tok: string): { american: string; decimal: number } {
  if (/^[+-]/.test(tok)) return { american: tok, decimal: americanToDecimal(Number(tok)) };
  const d = Number(tok);
  const a = d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
  return { american: `${a > 0 ? '+' : ''}${a}`, decimal: d };
}

/**
 * Reads what the cupón text says about combos. Spellings seen live: «Creador de apuestas · 2selecciones · +420»,
 * «Creador de apuestas (2/12) +130»; the parlay line is «Parley · +663». The odds come as American or decimal; they are
 * always returned as American strings (so `Number(american)` is safe for callers) plus the exact decimal when known.
 * Pure (tests/unit/novibet-engine.test.ts).
 */
export function parseSlipText(text: string): Pick<NovibetSlipView, 'combinable' | 'betBuilders' | 'parleyAmerican' | 'parleyDecimal' | 'redundant'> {
  const betBuilders = [...text.matchAll(new RegExp(String.raw`Creador de apuestas\s*(?:·\s*)?(?:\((\d+)\/\d+\)|(\d+)\s*selecciones?)\s*(?:·\s*)?` + ODDS, 'gi'))].map((m) => ({ legs: Number(m[1] ?? m[2]), ...oddsOf(m[3]!) }));
  const parley = text.match(new RegExp(String.raw`Parley\s*(?:·\s*)?` + ODDS, 'i'))?.[1];
  const p = parley ? oddsOf(parley) : undefined;
  return { combinable: !/no combinables/i.test(text), betBuilders, redundant: /ser[aá] eliminada|selecciones innecesarias/i.test(text), ...(p ? { parleyAmerican: p.american, parleyDecimal: p.decimal } : {}) };
}

export { profileHolderPid };

/**
 * Novibet's login is a session cookie (`.AspNet.SharedAuth`, seen 2026-10-30), which the browser deletes on its next start
 * (`--restore-last-session` does not keep it either). Given a date it stays in the profile; the password is never stored, the
 * house still decides how long a login lasts, and logging out deletes the cookie as usual.
 */
export function loginCookiesToKeep(cookies: Cookie[], nowSec: number): Cookie[] {
  return sessionCookiesToKeep(cookies, /(?:^|\.)novibet\.mx$/i, nowSec);
}

/** Reload cadence to keep Novibet's login alive (its idle cut seemed to be < 40 min). */
const KEEP_SESSION_ALIVE_MS = 8 * 60_000;
/** Modo ligero: mantenimiento cada 45 min, cierre tras 15 min sin uso, pausa de 24 h ante un reto de Cloudflare. */
const LIGHT_KEEP_ALIVE_MS = 45 * 60_000;
const LIGHT_IDLE_CLOSE_MS = 15 * 60_000;
const LIGHT_PAUSE_MS = 24 * 3_600_000;

const pickKey = (p: NovibetPick) => `${p.eventId}:${p.marketId}:${p.caption}`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class NovibetSlip {
  private ctx?: BrowserContext;
  private page?: Page;
  private opening?: Promise<Page>;
  private guard = true;
  private readonly added = new Map<string, NovibetPick>();
  private readonly log: Logger;
  private queue: Promise<unknown> = Promise.resolve();
  private lastFeedAt = 0;
  /** Pick (bet requestId) the cupón was armed for; any other change to the cupón drops it, so a click never places someone else's cupón. */
  private owner?: string;
  /** One-shot permission for the placing request (see `place`). */
  private allowOne = false;
  /** Last time the cupón was touched (add/stake/place…): the keep-alive reload never runs right after. */
  private lastCuponAt = 0;
  private onAllowed?: (call: { url: string; method: string }) => void;
  /** pid of the Brave this instance launched (it can outlive its last window on macOS). */
  private launchedPid?: number;
  readonly blocked: string[] = [];
  /**
   * Desde cuándo Novibet (Cloudflare) responde 403 a esta ventana; undefined = respondiendo bien. 2026-11-17: tras 29 h de Mac
   * dormida, 403 en cada lectura del feed y la página quieta en el logo, mientras el log decía «sesión mantenida» cada 8 min.
   */
  blockedSince?: number;
  /** Últimas respuestas ≥400 de Novibet vistas por la página (método, ruta, estado, cf-mitigated): para saber QUÉ bloquea Cloudflare. */
  readonly pageFailures: string[] = [];
  private lastBlockReportAt = 0;
  private lastBlockRelaunchAt = 0;
  /** Modo ligero: Novibet en pausa hasta este momento (ms) tras un reto de Cloudflare; mientras, ni una petición. */
  pausedUntil?: number;
  private lastUseAt = Date.now();

  constructor(private readonly o: NovibetSlipOptions = {}) {
    this.log = o.log ?? silentLogger;
  }

  /** One browser operation at a time: the feed reads (`fetchJson`) and the cupón work share the same window. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  get profileDir(): string {
    return path.resolve(this.o.profileDir ?? '.profile-novibet');
  }

  private executable(): string | undefined {
    const exe = this.o.executablePath ?? process.env.NOVIBET_BROWSER_EXECUTABLE ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    return fs.existsSync(exe) ? exe : undefined;
  }

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    this.opening ??= (async () => {
      const holder = profileHolderPid(this.profileDir);
      if (holder && holder === this.launchedPid) {
        // the user closed the last window: on macOS Brave stays alive holding the profile and a relaunch would fail
        // with "Target page, context or browser has been closed". It is the one WE started: end it and relaunch.
        try { process.kill(holder, 'SIGTERM'); } catch { /* already gone */ }
        for (let i = 0; i < 40 && profileHolderPid(this.profileDir); i++) await new Promise((r) => setTimeout(r, 250));
      } else if (holder) {
        throw new EngineError('ACCESS_BLOCKED', `Novibet: el perfil ${this.profileDir} lo tiene abierto otro proceso (pid ${holder}); ciérralo o usa otro perfil`, { stage: 'novibet.slip', retryable: false });
      }
      // viewport: null = la página usa el tamaño REAL de la ventana. Con uno fijo (1440×900) en una pantalla distinta la página
      // quedaba encogida en una esquina; además se maximiza la ventana (ver maximizeWindow).
      this.ctx = await chromium.launchPersistentContext(this.profileDir, { headless: this.o.headless ?? false, executablePath: this.executable(), locale: 'es-MX', timezoneId: 'America/Mexico_City', viewport: null, args: ['--start-maximized'], ...(this.o.closesOnSignals ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {}) });
      if (this.o.banner) await this.ctx.addInitScript({ content: bannerScriptSource(this.o.banner) });
      await this.ctx.route('**/*', (route) => {
        const req = route.request();
        const u = new URL(req.url());
        if (this.guard && novibetRequestBlocked(req.method(), u.hostname, u.pathname)) {
          if (this.allowOne && novibetPlacementCandidate(req.method(), u.hostname, u.pathname)) {
            this.allowOne = false; // consumed: the next one is blocked again
            this.log.warn(`[novibet] ALLOWED one placement request (colocación aprobada): ${req.method()} ${u.pathname}`);
            this.onAllowed?.({ url: req.url(), method: req.method() });
            return route.continue();
          }
          this.blocked.push(`${req.method()} ${u.hostname}${u.pathname}`);
          if (this.blocked.length > 50) this.blocked.shift();
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      this.launchedPid = profileHolderPid(this.profileDir);
      const page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
      // Brave restaura las pestañas de la sesión anterior: cada reapertura sumaba otra «Novibet» cargando (3 vistas el 17-nov)
      for (const extra of this.ctx.pages().slice(1)) await extra.close().catch(() => undefined);
      await maximizeWindow(this.ctx, page);
      // cupón calls that fail (stale betslipId, odds changed…) would otherwise look like a click that did nothing
      page.on('response', (res) => {
        const u = new URL(res.url());
        if (/novibet\.mx$/i.test(u.hostname) && /\/spt\/betslips\//i.test(u.pathname) && res.request().method() !== 'GET' && res.status() >= 400) {
          void res.text().then((t) => this.log.warn(`[novibet] cupón: ${res.request().method()} ${u.pathname} → ${res.status()} ${t.slice(0, 300)}`)).catch(() => undefined);
        }
      });
      page.on('response', (res) => {
        const u = new URL(res.url());
        if (!/novibet\.mx$/i.test(u.hostname) || res.status() < 400) return;
        const cf = res.headers()['cf-mitigated'];
        this.pageFailures.push(`${new Date().toISOString().slice(11, 19)} ${res.request().method()} ${u.pathname.slice(0, 80)} → ${res.status()}${cf ? ` (cf-mitigated: ${cf})` : ''}`);
        if (this.pageFailures.length > 30) this.pageFailures.shift();
      });
      this.page = page;
      const keeping = setInterval(() => void this.keepLogin(), KEEP_LOGIN_EVERY_MS);
      keeping.unref();
      // Novibet closes an idle login on its side (2026-11-06: logged in 10:24, bet 10:48, logged out by 11:29 with only feed
      // reads in between). While logged in, reload the page now and then like a person using it — never mid-cupón.
      const alive = setInterval(() => void this.keepSessionAlive(), this.o.light ? LIGHT_KEEP_ALIVE_MS : KEEP_SESSION_ALIVE_MS);
      if (this.o.light) {
        const idle = setInterval(() => void this.closeIfIdle(), 60_000);
        idle.unref();
        this.ctx.on('close', () => clearInterval(idle));
      }
      alive.unref();
      this.ctx.on('close', () => { clearInterval(keeping); clearInterval(alive); this.page = undefined; this.ctx = undefined; });
      return page;
    })().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  /** Lectura ligera del feed (menú, ~2.5 KB) para saber si Novibet responde de verdad a esta ventana. */
  private async probeFeed(page: Page): Promise<{ status: number; cf?: string; html?: boolean; error?: string }> {
    return page.evaluate(async () => {
      try {
        const res = await fetch('/spt/feed/navigation/menu/4323?lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX', { credentials: 'include' });
        const text = await res.text();
        return { status: res.status, cf: res.headers.get('cf-mitigated') ?? undefined, html: /^\s*</.test(text) };
      } catch (e) {
        return { status: 0, error: String(e).slice(0, 120) };
      }
    }).catch((e: unknown) => ({ status: 0, error: e instanceof Error ? e.message.split('\n')[0] : String(e) }));
  }

  private markOk(): void {
    if (this.blockedSince) this.log.info(`[novibet] Novibet vuelve a responder (bloqueada desde ${new Date(this.blockedSince).toISOString().slice(11, 16)} UTC)`);
    this.blockedSince = undefined;
  }

  /**
   * 403 de Cloudflare: se anota desde cuándo y, cada 30 min como mucho, QUÉ está rechazando (para distinguir un reto que se resuelve
   * en la ventana de un bloqueo del API). Si sigue bloqueada más de 30 min se cierra la ventana (máx. una vez cada 2 h, nunca con un
   * cupón en uso): la siguiente lectura abre un navegador nuevo con el mismo perfil (misma sesión de la cuenta).
   */
  private markBlocked(r: { cf?: string; html?: boolean }): void {
    const now = Date.now();
    this.blockedSince ??= now;
    if (now - this.lastBlockReportAt >= 30 * 60_000) {
      this.lastBlockReportAt = now;
      const kind = r.cf ? `reto de Cloudflare (cf-mitigated: ${r.cf})` : r.html ? 'página HTML de Cloudflare' : 'respuesta 403 sin reto';
      this.log.warn(`[novibet] bloqueo: ${kind} · la página vio: ${this.pageFailures.slice(-8).join(' | ') || '(nada fallido en la página)'}`);
    }
    if (this.o.light && r.cf && !this.pausedUntil) {
      this.pausedUntil = now + LIGHT_PAUSE_MS;
      const until = new Date(this.pausedUntil);
      this.log.warn(`[novibet] Cloudflare reta la ventana (cf-mitigated: ${r.cf}): pauso Novibet hasta ${until.toISOString()} sin mandar más peticiones`);
      try { this.o.onPaused?.(until, `cf-mitigated: ${r.cf}`); } catch { /* el aviso nunca rompe la ventana */ }
      setTimeout(() => void this.serial(async () => { if (!this.owner) await this.ctx?.close().catch(() => undefined); }).catch(() => undefined), 0).unref?.();
      return;
    }
    const idle = !this.owner && now - this.lastCuponAt > 5 * 60_000;
    if (!this.o.light && now - this.blockedSince >= 30 * 60_000 && now - this.lastBlockRelaunchAt >= 2 * 3_600_000 && idle) {
      this.lastBlockRelaunchAt = now;
      setTimeout(() => void this.serial(async () => {
        if (!this.ctx || this.owner) return;
        this.log.warn('[novibet] sigue bloqueada más de 30 min: cierro la ventana; la siguiente lectura abre un navegador nuevo con el mismo perfil');
        await this.ctx.close().catch(() => undefined);
      }).catch(() => undefined), 0).unref?.();
    }
  }

  /** Modo ligero: sin lecturas ni cupón en 15 min → se cierra la ventana (la sesión queda en el perfil; se reabre al usarla). */
  private async closeIfIdle(): Promise<void> {
    const now = Date.now();
    if (!this.ctx || this.owner || now - Math.max(this.lastUseAt, this.lastCuponAt) < LIGHT_IDLE_CLOSE_MS) return;
    await this.serial(async () => {
      if (!this.ctx || this.owner || Date.now() - Math.max(this.lastUseAt, this.lastCuponAt) < LIGHT_IDLE_CLOSE_MS) return;
      await this.keepLogin().catch(() => undefined);
      this.log.info('[novibet] 15 min sin uso: cierro la ventana (modo ligero; se reabre al necesitarla)');
      await this.ctx.close().catch(() => undefined);
    }).catch(() => undefined);
  }

  private async keepSessionAlive(): Promise<void> {
    if (!this.page || this.page.isClosed() || Date.now() - this.lastCuponAt < 5 * 60_000) return;
    if (!(await this.loggedIn())) return;
    await this.serial(async () => {
      const page = this.page;
      if (!page || page.isClosed() || Date.now() - this.lastCuponAt < 5 * 60_000) return;
      // solo se dice «mantenida» si la recarga respondió (sin red se escribía igual y parecía que todo iba bien, 2026-11-07)
      // 20 s como mucho: la recarga va dentro de la fila de la ventana y una colgada (45 s, visto seguido) frenaba las apuestas
      const res = await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch((e: unknown) => e);
      if (res instanceof Error) { this.log.warn(`[novibet] no pude recargar para mantener la sesión: ${res.message.split('\n')[0]}`); return; }
      await page.waitForTimeout(2500);
      await this.clearOverlays(page).catch(() => undefined);
      // «mantenida» solo si Novibet de verdad responde: una lectura ligera del feed (antes se escribía aunque todo diera 403)
      const probe = await this.probeFeed(page);
      if (probe.status === 403) {
        this.markBlocked(probe);
        this.log.warn(`[novibet] recargué la ventana pero Novibet sigue bloqueando (403${probe.cf ? `, cf-mitigated: ${probe.cf}` : ''}) desde ${new Date(this.blockedSince!).toLocaleTimeString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit' })}`);
        return;
      }
      if (probe.status !== 200) { this.log.warn(`[novibet] recargué la ventana pero el feed respondió ${probe.status}${probe.error ? ` (${probe.error})` : ''}`); return; }
      this.markOk();
      this.log.info(`[novibet] sesión mantenida (recarga cada ${(this.o.light ? LIGHT_KEEP_ALIVE_MS : KEEP_SESSION_ALIVE_MS) / 60_000} min)`);
    }).catch(() => undefined);
  }

  private async keepLogin(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const keep = loginCookiesToKeep(await ctx.cookies().catch(() => []), Math.floor(Date.now() / 1000));
    if (keep.length) await ctx.addCookies(keep).catch(() => undefined);
  }

  /** Cookie banner ("Aceptar") and the push-notification prompt ("No, gracias" — never "¡Sí!") cover the cupón. */
  private async clearOverlays(page: Page): Promise<void> {
    const cookies = page.getByRole('button', { name: 'Aceptar', exact: true });
    if (await cookies.count().catch(() => 0)) await cookies.first().click({ timeout: 2500 }).catch(() => undefined);
    const push = page.getByText('No, gracias', { exact: true });
    if (await push.count().catch(() => 0)) await push.first().click({ timeout: 2500 }).catch(() => undefined);
  }

  private async goToEvent(page: Page, pick: NovibetPick): Promise<void> {
    if (!new RegExp(`/e${pick.eventId}(?:[/?#]|$)`).test(page.url())) {
      const res = await page.goto(pick.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (res && res.status() === 403) throw new EngineError('ACCESS_BLOCKED', 'Novibet respondió 403 (Cloudflare): abre la ventana y resuelve el reto a mano', { stage: 'novibet.slip', retryable: false });
    }
    await page.waitForSelector('app-event-marketview', { timeout: 25_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    await this.clearOverlays(page);
  }

  /** The button of a pick in the market view that holds it, or undefined if that view / caption is not on screen. */
  private async buttonFor(page: Page, pick: NovibetPick): Promise<Locator | undefined> {
    // the view id concatenates the marketIds of every line it groups, so match by substring
    let view = page.locator(`app-event-marketview[id*="${pick.marketId}"]`);
    if (!(await view.count())) {
      // live page (seen 2026-10-30): the views carry no id, so the market is recognized by its title («Ganador 🚀»; a «CA» badge follows it, outside app-bet-title)
      const title = pick.market?.replace(/[^\p{L}\p{N})]+$/u, '').replace(/^[^\p{L}\p{N}(]+/u, '');
      if (!title) return undefined;
      view = page.locator('app-event-marketview-item').filter({ has: page.locator('.eventMarketviewItem_title app-bet-title').filter({ hasText: new RegExp(`^[^\\p{L}\\p{N}]*${escapeRe(title)}[^\\p{L}\\p{N}]*$`, 'u') }) });
      if (!(await view.count())) return undefined;
    }
    const btn = view.first().locator('sb-market-bet-item.marketDisplay_item').filter({ has: page.locator('.marketBetItem_caption').filter({ hasText: new RegExp(`^\\s*${escapeRe(pick.caption)}\\s*$`) }) });
    return (await btn.count()) ? btn.first() : undefined;
  }

  /** Opens tabs (the pick's own first) until the market is rendered. */
  private async locate(page: Page, pick: NovibetPick): Promise<Locator | undefined> {
    const first = await this.buttonFor(page, pick);
    if (first) return first;
    const order = [...(pick.alias ? [pick.alias] : []), ...(Object.keys(TAB_BY_ALIAS) as MarketFilterAlias[]).filter((a) => a !== pick.alias)];
    for (const alias of order) {
      const tab = page.locator('.marketCategories_carouselItem').filter({ hasText: new RegExp(`^\\s*(?:${TAB_BY_ALIAS[alias].map(escapeRe).join('|')})\\s*$`) });
      if (!(await tab.count())) continue;
      await tab.first().click({ timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      const btn = await this.buttonFor(page, pick);
      if (btn) return btn;
    }
    return undefined;
  }

  private isSelected = async (btn: Locator): Promise<boolean> => (await btn.locator('.marketBetItem.selected').count().catch(() => 0)) > 0;

  /** Adds each selection (idempotent: `toggleitem` alternates, so a chosen one is left alone). Throws if one cannot be pressed. */
  add(picks: NovibetPick[]): Promise<NovibetSlipView> {
    return this.serial(() => this.addNow(picks));
  }

  private async addNow(picks: NovibetPick[]): Promise<NovibetSlipView> {
    const page = await this.open();
    this.lastCuponAt = Date.now();
    this.guard = true;
    this.owner = undefined;
    for (const p of picks) {
      await this.goToEvent(page, p);
      const btn = await this.locate(page, p);
      if (!btn) throw new EngineError('SELECTION_NOT_FOUND', `Novibet: «${p.caption}» no aparece en el mercado ${p.marketId} del partido ${p.eventId} (¿cambió o se cerró?)`, { stage: 'novibet.slip', retryable: true });
      const label = ((await btn.innerText().catch(() => '')) || p.caption).replace(/\s+/g, ' ');
      if (NOVIBET_PLACE_TEXT.test(label)) throw new EngineError('INTERNAL', `Novibet: el botón «${label}» parece de colocar apuesta; no se pulsa`, { stage: 'novibet.slip', retryable: false });
      await btn.scrollIntoViewIfNeeded();
      // up to two presses, each only if the button is still NOT chosen (toggleitem alternates, never press a chosen one)
      for (let attempt = 0; attempt < 2 && !(await this.isSelected(btn)); attempt++) {
        await clickWithOverlayRetry(btn, () => this.clearOverlays(page));
        for (let i = 0; i < 8 && !(await this.isSelected(btn)); i++) await page.waitForTimeout(500);
      }
      if (!(await this.isSelected(btn))) throw new EngineError('BETSLIP_ADD_FAILED', `Novibet: no se pudo seleccionar «${p.caption}» (mercado ${p.marketId})`, { stage: 'novibet.slip', retryable: true });
      this.added.set(pickKey(p), p);
      this.log.info(`[novibet] cupón: +${p.caption} (mercado ${p.marketId}, evento ${p.eventId})`);
    }
    return this.viewNow();
  }

  /** Expands the cupón (it starts collapsed) by its title — not the trash can nor the close arrow. */
  private async expand(page: Page): Promise<void> {
    if (await page.locator('app-betslip .betslip.opened').count().catch(() => 0)) return;
    const title = page.locator('app-betslip .betslipHeader_titleCaptionContainer').first();
    if (await title.count().catch(() => 0)) {
      await title.click({ timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
    }
  }

  /**
   * The combined box of a parlay: the input inside the block titled "Parley" (the singles each have their own box,
   * the parlay's is the last one — but only when the cupón is combinable; otherwise there is no such block and
   * typing in the last box would stake a single by mistake).
   */
  private async parlayField(page: Page): Promise<Locator | undefined> {
    const marked = await page.evaluate(() => {
      const root = document.querySelector('app-betslip');
      if (!root) return false;
      // the header's collapsed summary also says "Parley" (hidden, no box): only the visible one in the content counts
      const leaves = Array.from(root.querySelectorAll('*')).filter((e) => e.children.length === 0 && /^\s*Parley\s*$/i.test(e.textContent ?? '') && !e.closest('app-betslip-header') && e.getBoundingClientRect().width > 0);
      for (const leaf of leaves) {
        for (let el = leaf.parentElement; el && el !== root; el = el.parentElement) {
          const inputs = el.querySelectorAll('input.betslipInput_display');
          if (inputs.length === 1) { inputs[0]!.setAttribute('data-qb-parlay', '1'); return true; }
          if (inputs.length > 1) break;
        }
      }
      return false;
    });
    return marked ? page.locator('app-betslip input[data-qb-parlay="1"]').first() : undefined;
  }

  /**
   * Types the stake into the cupón's box, one digit at a time awaiting each `saveamounts` (see the header). Returns
   * whether the box ends up showing the amount. A single goes in the first box; a parlay in the "Parley" box, and
   * returns false (types nothing) when the cupón has none (selections of the same match). The user confirms either way.
   */
  setStake(amount: number, mode: 'single' | 'parlay'): Promise<boolean> {
    return this.serial(() => this.setStakeNow(amount, mode));
  }

  private async setStakeNow(amount: number, mode: 'single' | 'parlay'): Promise<boolean> {
    const page = await this.open();
    this.lastCuponAt = Date.now();
    await this.clearOverlays(page);
    await this.expand(page);
    const field = mode === 'parlay' ? await this.parlayField(page) : page.locator('app-betslip input.betslipInput_display:visible').first();
    if (!field || !(await field.count())) return false;
    await field.click({ timeout: 5000 }).catch(() => undefined);
    await page.keyboard.press('Meta+A').catch(() => undefined);
    for (const ch of String(amount)) {
      const saved = page.waitForResponse((r) => /\/spt\/betslips\/betslip\/saveamounts/.test(r.url()), { timeout: 6000 }).catch(() => null);
      await page.keyboard.press(ch);
      await saved;
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(800);
    const after = mode === 'parlay' ? await this.parlayField(page) : field; // Angular may have replaced the input
    const shown = ((await after?.inputValue().catch(() => '')) ?? '').replace(/[^\d.]/g, '');
    return Number(shown) === amount;
  }

  /** The cupón panel as the user sees it: header ("Boleto 2"), selections, stake and the "Apostar" box. */
  view(): Promise<NovibetSlipView> {
    return this.serial(() => this.viewNow());
  }

  private async viewNow(): Promise<NovibetSlipView> {
    const page = await this.open();
    await this.expand(page);
    const text = await page.evaluate(() => ((document.querySelector('app-betslip') as HTMLElement | null)?.innerText ?? '').replace(/\n+/g, ' · ').trim().slice(0, 800)).catch(() => '');
    return { selected: [...this.added.values()], text, ...parseSlipText(text) };
  }

  /**
   * "Crear Bet Builder": with ≥2 selections of the SAME match the cupón says "Selecciones no combinables" and offers
   * this button (`mergeBetContextSelections`); pressed, the legs become one selection priced by the house
   * ("Creador de apuestas (N/12) +130", N = legs; the server accepts 2–12 legs of one match). Presses ONE button.
   * Throws if there is none. The stake then goes in the cupón's box as for a single (`setStake(amount, 'single')`).
   */
  createBetBuilder(): Promise<NovibetSlipView> {
    return this.serial(() => this.betBuildersNow(1));
  }

  /** Presses «Crear Bet Builder» once per match that has ≥2 selections in the cupón (there is one button per match). */
  createBetBuilders(): Promise<NovibetSlipView> {
    return this.serial(() => this.betBuildersNow(6));
  }

  private async betBuildersNow(max: number): Promise<NovibetSlipView> {
    const page = await this.open();
    this.lastCuponAt = Date.now();
    this.guard = true;
    await this.expand(page);
    const btn = page.locator('app-betslip').getByText('Crear Bet Builder', { exact: true });
    if (!(await btn.count())) throw new EngineError('BETSLIP_ADD_FAILED', 'Novibet: no hay «Crear Bet Builder» en el cupón (hacen falta ≥2 selecciones del mismo partido)', { stage: 'novibet.slip', retryable: false });
    for (let i = 0; i < max && (await btn.count()); i++) {
      const before = await btn.count();
      await clickWithOverlayRetry(btn.first(), () => this.clearOverlays(page));
      for (let w = 0; w < 10 && (await btn.count()) >= before; w++) await page.waitForTimeout(500);
      // each merge removes its own button; if none went away nothing was created: stop instead of pressing again
      if ((await btn.count()) >= before) throw new EngineError('BETSLIP_ADD_FAILED', 'Novibet: «Crear Bet Builder» no creó el combo (¿alguna pierna no es combinable?)', { stage: 'novibet.slip', retryable: false });
      this.log.info('[novibet] cupón: Bet Builder creado');
    }
    return this.viewNow();
  }

  /**
   * Reads a Novibet feed path (GET, same origin, through THIS window — Cloudflare only trusts a real browser). Only
   * `/spt/feed/…` is allowed: the cupón's own calls go through the page, never through here.
   */
  fetchJson<T>(pathAndQuery: string): Promise<T> {
    if (!/^\/spt\/feed\//.test(pathAndQuery)) return Promise.reject(new EngineError('INVALID_REQUEST', `Novibet: solo se leen rutas /spt/feed/ (pedida: ${pathAndQuery})`, { stage: 'novibet.feed', retryable: false }));
    if (this.pausedUntil && Date.now() < this.pausedUntil) return Promise.reject(new EngineError('ACCESS_BLOCKED', `Novibet en pausa por Cloudflare hasta ${new Date(this.pausedUntil).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' })}`, { stage: 'novibet.feed', retryable: false }));
    if (this.pausedUntil) { this.pausedUntil = undefined; this.blockedSince = undefined; }
    this.lastUseAt = Date.now();
    return this.serial(async () => {
      const page = await this.open();
      if (!/^https:\/\/www\.novibet\.mx\//.test(page.url())) {
        const res = await page.goto('https://www.novibet.mx/apuestas-deportivas', { waitUntil: 'domcontentloaded', timeout: 45_000 });
        if (res && res.status() === 403) throw new EngineError('ACCESS_BLOCKED', 'Novibet respondió 403 (Cloudflare): resuelve el reto a mano en la ventana y repite', { stage: 'novibet.feed', retryable: false });
        await page.waitForTimeout(2500);
        await this.clearOverlays(page);
      }
      let last: unknown;
      for (let i = 0; i < 3; i++) {
        const wait = 250 - (Date.now() - this.lastFeedAt);
        if (wait > 0) await page.waitForTimeout(wait);
        this.lastFeedAt = Date.now();
        try {
          const r = await page.evaluate(async (u) => {
            const ctrl = new AbortController();
            const id = setTimeout(() => ctrl.abort(), 8000);
            try {
              const res = await fetch(u, { credentials: 'include', signal: ctrl.signal });
              const text = await res.text();
              return { status: res.status, text, cf: res.headers.get('cf-mitigated') ?? undefined, html: /^\s*</.test(text) };
            } finally {
              clearTimeout(id);
            }
          }, pathAndQuery);
          if (r.status === 403) {
            this.markBlocked(r);
            throw new EngineError('ACCESS_BLOCKED', `Novibet 403: ${pathAndQuery}`, { stage: 'novibet.feed', retryable: false });
          }
          if (r.status === 200) this.markOk();
          if (r.status >= 400) throw new EngineError('NETWORK_ERROR', `Novibet HTTP ${r.status}: ${pathAndQuery}`, { stage: 'novibet.feed' });
          return JSON.parse(r.text) as T;
        } catch (e) {
          last = e;
          if (e instanceof EngineError && !e.retryable) throw e;
          await page.waitForTimeout(800 * (i + 1)); // the page may be navigating (context destroyed): wait and retry
        }
      }
      throw last instanceof EngineError ? last : new EngineError('NETWORK_ERROR', `Novibet: no se pudo leer ${pathAndQuery}: ${last instanceof Error ? last.message : last}`, { stage: 'novibet.feed' });
    });
  }

  /** Visible text of the whole page (to detect "Iniciar sesión" = not logged in). */
  panelText(): Promise<string> {
    return this.serial(async () => {
      const page = await this.open();
      return page.evaluate(() => document.body.innerText).catch(() => '');
    });
  }

  /**
   * Is the user logged in? By the login cookie (`.AspNet.SharedAuth`), without touching the page: undefined while the window
   * is not open (it opens with the first pick).
   */
  async loggedIn(): Promise<boolean | undefined> {
    if (!this.ctx) return undefined;
    const cookies = await this.ctx.cookies('https://www.novibet.mx').catch(() => undefined);
    return cookies ? cookies.some((c) => c.name === '.AspNet.SharedAuth' && !!c.value) : undefined;
  }

  /** The cupón now armed belongs to this pick (bet requestId): only `place(id)` with that id may press «Apostar». */
  claim(requestId: string): void {
    this.owner = requestId;
  }

  /**
   * The ONE real click on «Apostar» for the cupón armed for `requestId` (see the header). Checks first, clicks once, never
   * retries, never accepts odds changes: login, owner, number of selections, the stake shown, and a visible enabled button.
   */
  place(requestId: string, expect: { amount: number; legs: number }): Promise<NovibetPlaceOutcome> {
    return this.serial(() => this.placeNow(requestId, expect));
  }

  private async placeNow(requestId: string, expect: { amount: number; legs: number }): Promise<NovibetPlaceOutcome> {
    if (process.env.QB_ALLOW_PLACEMENT !== '1') return { outcome: 'not_held', detail: 'colocación desactivada (QB_ALLOW_PLACEMENT≠1)' };
    this.lastCuponAt = Date.now();
    if (this.owner !== requestId) return { outcome: 'not_held', detail: 'el cupón de Novibet ya no es el de esta apuesta (se armó otra después): vuelve a elegir casa y monto' };
    if (this.added.size !== expect.legs) return { outcome: 'mismatch', detail: `el cupón tiene ${this.added.size} selecciones y la apuesta ${expect.legs}` };
    const page = await this.open();
    await this.clearOverlays(page);
    await this.expand(page);
    const body = await page.evaluate(() => document.body.innerText).catch(() => '');
    const slip = page.locator('app-betslip').first();
    const slipText = (await slip.innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (/Iniciar sesi[oó]n|Reg[ií]strate/i.test(slipText) || (/Iniciar sesi[oó]n/i.test(body) && !/Mi cuenta|Saldo|Depositar/i.test(body))) return { outcome: 'not_logged_in', detail: 'inicia sesión en la ventana de Novibet' };
    const amounts = await slip.locator('input.betslipInput_display').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)).catch(() => [] as string[]);
    const nums = amounts.map((v) => Number(v.replace(/[^\d.]/g, ''))).filter((n) => n > 0);
    if (!nums.length || nums.some((n) => n !== expect.amount)) return { outcome: 'mismatch', detail: `el cupón muestra ${nums.length ? nums.map((n) => `$${n}`).join(' + ') : 'sin monto'}, lo aprobado es $${expect.amount}` };
    const btn = slip.locator('button, [role="button"], .betslipFooter_button, [class*="placeBet"], [class*="submit"]').filter({ hasText: /^\s*Apostar\b/i }).filter({ visible: true }).last();
    if (!(await btn.count().catch(() => 0))) return { outcome: 'mismatch', detail: 'no encontré el botón «Apostar» del cupón' };
    const label = (await btn.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (await btn.isDisabled().catch(() => false)) return { outcome: 'mismatch', detail: `el botón «${label}» está desactivado` };
    if (!NOVIBET_PLACE_TEXT.test(label.split(/\s+\$|\s+\d/)[0] ?? label)) return { outcome: 'mismatch', detail: `el botón dice «${label}», no «Apostar»` };

    const shots = path.resolve('logs/screens');
    fs.mkdirSync(shots, { recursive: true });
    const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-novibet-${requestId}`;
    await page.screenshot({ path: path.join(shots, `${stamp}-antes.png`), timeout: 10_000 }).catch(() => undefined);

    const responses = new Map<string, number>();
    const onResponse = (res: import('playwright').Response) => { responses.set(res.url(), res.status()); };
    page.on('response', onResponse);
    let call: { url: string; method: string } | undefined;
    const allowed = new Promise<{ url: string; method: string }>((resolve) => { this.onAllowed = resolve; });
    this.guard = true;
    this.allowOne = true;
    try {
      this.log.warn(`[novibet] clic en «${label}» para ${requestId} ($${expect.amount}, ${expect.legs} selección(es))`);
      await btn.click({ timeout: 6000 });
      call = await Promise.race([allowed, new Promise<undefined>((r) => setTimeout(() => r(undefined), 15_000))]);
      let status: number | undefined;
      if (call) for (let i = 0; i < 40 && status === undefined; i++) { status = responses.get(call.url); if (status === undefined) await page.waitForTimeout(500); }
      await page.waitForTimeout(2500);
      const after = (await slip.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const dialog = (await page.locator('[role="dialog"], .modal, .cdk-overlay-container').allInnerTexts().catch(() => [] as string[])).join(' ').replace(/\s+/g, ' ');
      await page.screenshot({ path: path.join(shots, `${stamp}-despues.png`), timeout: 10_000 }).catch(() => undefined);
      const callTxt = call ? `${call.method} ${new URL(call.url).pathname}` : undefined;
      if (!call) return { outcome: 'unknown', detail: `el clic no envió ninguna apuesta (¿pidió confirmar algo?). Revisa la ventana: ${(dialog || after).slice(0, 200)}` };
      const outcome = placeVerdict(status, `${after} ${dialog}`);
      this.log.warn(`[novibet] colocación ${requestId}: ${outcome} · ${callTxt} → ${status ?? 'sin respuesta'}`);
      if (outcome === 'accepted') { this.added.clear(); this.owner = undefined; }
      return { outcome, call: callTxt, detail: outcome === 'accepted' ? undefined : `${callTxt} → ${status ?? 'sin respuesta'} · ${(dialog || after).slice(0, 200)}` };
    } finally {
      this.allowOne = false;
      this.onAllowed = undefined;
      page.off('response', onResponse);
    }
  }

  /** Lifts the network guard so the user's own final click on "Apostar" is not blocked. */
  release(): void {
    this.guard = false;
  }

  /** Un-presses these selections (navigates to each event; used when the user backs out). */
  remove(picks: NovibetPick[]): Promise<void> {
    return this.serial(() => this.removeNow(picks));
  }

  private async removeNow(picks: NovibetPick[]): Promise<void> {
    const page = await this.open();
    this.lastCuponAt = Date.now();
    this.guard = true;
    this.owner = undefined;
    for (const p of picks) {
      await this.goToEvent(page, p);
      const btn = await this.locate(page, p);
      if (btn && (await this.isSelected(btn))) await clickWithOverlayRetry(btn, () => this.clearOverlays(page)).catch(() => undefined);
      await page.waitForTimeout(800);
      this.added.delete(pickKey(p));
    }
  }

  /** Empties the cupón with its own trash can (also drops selections left over from an earlier run). */
  clear(): Promise<void> {
    return this.serial(() => this.clearNow());
  }

  private async clearNow(): Promise<void> {
    const page = await this.open();
    this.lastCuponAt = Date.now();
    this.guard = true;
    this.owner = undefined;
    const trash = page.locator('app-betslip .betslipHeader_clear').first();
    if (await trash.count().catch(() => 0)) {
      await trash.click({ timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
    }
    this.added.clear();
  }

  /** Screenshot of the window (diagnostics for tools/research smoke runs). */
  screenshot(file: string): Promise<void> {
    return this.serial(async () => {
      const page = await this.open();
      await page.screenshot({ path: file, timeout: 15_000 }).catch(() => undefined);
    });
  }

  async close(): Promise<void> {
    await this.keepLogin(); // a login from the last few seconds
    await this.ctx?.close().catch(() => undefined);
  }
}

/** Maximiza la ventana (CDP). Best effort: si no se puede, queda con el tamaño que dé el navegador. */
async function maximizeWindow(ctx: BrowserContext, page: Page): Promise<void> {
  try {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    await cdp.detach();
  } catch {
    /* sin CDP o sin ventana: se deja como está */
  }
}

async function clickWithOverlayRetry(el: Locator, clear: () => Promise<void>): Promise<void> {
  try {
    await el.click({ timeout: 6000 });
  } catch {
    await clear();
    await el.click({ timeout: 8000 });
  }
}

/**
 * Script for every page of the window (top frame only): a yellow pill at the top center, click-through, put back if the
 * app re-renders the body. It is PLAIN TEXT on purpose: a function passed to the browser gets esbuild/tsx helpers
 * (`__name`) injected that do not exist there, and it fails silently.
 */
export const bannerScriptSource = (text: string): string => `(() => {
  if (window.top !== window) return;
  const text = ${JSON.stringify(text)};
  const put = () => {
    if (document.getElementById('qb-agent-banner') || !document.body) return;
    const b = document.createElement('div');
    b.id = 'qb-agent-banner';
    b.textContent = text;
    b.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;background:#ffd400;color:#111;font:700 12px/22px system-ui,sans-serif;padding:0 16px;border-radius:0 0 10px 10px;box-shadow:0 1px 5px rgba(0,0,0,.45);pointer-events:none;white-space:nowrap;letter-spacing:.2px';
    document.body.appendChild(b);
  };
  const start = () => { put(); new MutationObserver(put).observe(document.documentElement, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();`;
