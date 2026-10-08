/**
 * Betway's cupón, prepared in a visible browser — selections ONLY, never placed.
 *
 * Betway keeps the cupón in the page, so "preparing" means opening the event page and clicking the odds
 * buttons (`button[data-outcomeid]`) exactly as a person would; the cupón then survives navigating between
 * events, so a parlay across matches is built one event at a time. The window stays open for the user to
 * review and press "Apostar" themselves. Nothing here logs in, types credentials or presses that button.
 *
 * Runs on a DEDICATED persistent profile (`.profile-betway`, like Ivibet's): the user logs in there once,
 * by hand, if they want to bet from this window. Network guard while automating (deny by default): the
 * only non-GET request that may leave betway.mx under `/betting/` is `generatebets` (what a click on an
 * odds button sends to price the cupón); any other bet-related POST is aborted. `release()` lifts the
 * guard so the user's own final click works.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';

const SITE = 'https://betway.mx/mx/es-mx';
/** Under /betting/ only this call may go out while automating (it prices the cupón; it does not place). */
const ALLOWED_BETTING = /\/betting\/.*\/generatebets$/i;
/** Anything that smells like placing/cash-out/deposit is refused outright while automating. */
const DENIED = /(place|confirm|submit)bet|\/bets?\/(place|make)|cashout|withdraw|deposit|\/payments?\//i;

/**
 * The network guard, as a pure function (tests/unit/betway-slip-guard.test.ts). Deny by default for
 * everything that can act on the account: any non-GET under `/betting/` other than `generatebets`, and any
 * path that looks like placing, confirming, cash-out, deposits or withdrawals. GETs, the content API and
 * analytics pass. Applies only to betway.mx hosts.
 */
export function betwayRequestBlocked(method: string, hostname: string, pathname: string): boolean {
  if (!/(^|\.)betway\.mx$/i.test(hostname)) return false;
  if (DENIED.test(pathname)) return true;
  return /\/betting\//i.test(pathname) && method.toUpperCase() !== 'GET' && !ALLOWED_BETTING.test(pathname);
}

export interface BetwaySlipOptions {
  profileDir?: string;
  executablePath?: string;
  headless?: boolean;
  log?: Logger;
}

export interface BetwayPick {
  eventId: number;
  outcomeId: number;
}

export interface BetwaySlipView {
  /** Outcome ids that are selected (pressed) in the cupón. */
  selected: number[];
  /** Text of the cupón panel as the user sees it (selections, odds, stake). */
  text: string;
}

export class BetwaySlip {
  private ctx?: BrowserContext;
  private page?: Page;
  private opening?: Promise<Page>;
  private guard = true;
  private readonly added = new Set<number>();
  private readonly log: Logger;
  readonly blocked: string[] = [];

  constructor(private readonly o: BetwaySlipOptions = {}) {
    this.log = o.log ?? silentLogger;
  }

  get profileDir(): string {
    return path.resolve(this.o.profileDir ?? '.profile-betway');
  }

  private executable(): string | undefined {
    const exe = this.o.executablePath ?? process.env.BETWAY_BROWSER_EXECUTABLE ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    return fs.existsSync(exe) ? exe : undefined;
  }

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    this.opening ??= (async () => {
      this.ctx = await chromium.launchPersistentContext(this.profileDir, { headless: this.o.headless ?? false, executablePath: this.executable(), locale: 'es-MX', timezoneId: 'America/Mexico_City', viewport: { width: 1360, height: 900 } });
      await this.ctx.route('**/*', (route) => {
        const req = route.request();
        const u = new URL(req.url());
        if (this.guard && betwayRequestBlocked(req.method(), u.hostname, u.pathname)) {
          this.blocked.push(`${req.method()} ${u.pathname}`);
          if (this.blocked.length > 50) this.blocked.shift();
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      const page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
      this.page = page;
      this.ctx.on('close', () => { this.page = undefined; this.ctx = undefined; });
      return page;
    })().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  /** Cookie banner and the promotions tutorial cover the page and swallow clicks; they appear late and in turn. */
  private async clearOverlays(page: Page): Promise<void> {
    let quiet = 0;
    for (let i = 0; i < 8 && quiet < 2; i++) {
      let clicked = false;
      for (const text of ['Aceptar', 'Entendido']) {
        const el = page.getByText(text, { exact: true });
        if (await el.count().catch(() => 0)) {
          clicked = (await el.first().click({ timeout: 2500 }).then(() => true).catch(() => false)) || clicked;
          await page.waitForTimeout(700);
        }
      }
      quiet = clicked ? 0 : quiet + 1;
      if (!clicked) await page.waitForTimeout(600);
    }
  }

  private async goToEvent(page: Page, eventId: number): Promise<void> {
    if (!page.url().includes(`/sports/event/${eventId}`)) {
      await page.goto(`${SITE}/sports/event/${eventId}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    }
    await page.waitForSelector('button[data-outcomeid]', { timeout: 20_000 }).catch(() => undefined);
    await this.clearOverlays(page);
  }

  /** Adds each selection (idempotent: a selection already pressed is left alone). Throws if one cannot be pressed. */
  async add(picks: BetwayPick[]): Promise<BetwaySlipView> {
    const page = await this.open();
    this.guard = true;
    for (const p of picks) {
      await this.goToEvent(page, p.eventId);
      const btn = page.locator(`button[data-outcomeid="${p.outcomeId}"]`).first();
      if (!(await btn.count())) throw new EngineError('SELECTION_NOT_FOUND', `Betway: la cuota ${p.outcomeId} no aparece en el partido ${p.eventId} (¿cambió o se cerró?)`, { stage: 'betway.slip', retryable: true });
      await btn.scrollIntoViewIfNeeded();
      if ((await btn.getAttribute('aria-pressed')) !== 'true') {
        await clickWithOverlayRetry(page, btn, () => this.clearOverlays(page));
        await page.waitForTimeout(1500);
      }
      if ((await btn.getAttribute('aria-pressed')) !== 'true') throw new EngineError('SELECTION_NOT_FOUND', `Betway: no se pudo seleccionar la cuota ${p.outcomeId}`, { stage: 'betway.slip', retryable: true });
      this.added.add(p.outcomeId);
      this.log.info(`[betway] cupón: +${p.outcomeId} (evento ${p.eventId})`);
    }
    return this.view();
  }

  /**
   * Types the stake into the cupón: a single goes in the "Individual" tab, a parlay in "Múltiples" (typing
   * in the default view would stake the first selection alone). The field is a custom control, not an
   * <input>; the user still confirms. Returns the amount the cupón shows afterwards.
   */
  async setStake(amount: number, mode: 'single' | 'parlay'): Promise<boolean> {
    const page = await this.open();
    await this.clearOverlays(page); // the promotions tutorial pops up again once the cupón has a selection
    // the panel opens when the stake field is touched; the tabs live inside it
    let tab = page.getByText(mode === 'parlay' ? 'Múltiples' : 'Individual', { exact: true }).first();
    if (!(await tab.count())) {
      await page.locator('[data-testid="wager-field"]').first().click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(800);
      await this.clearOverlays(page);
      tab = page.getByText(mode === 'parlay' ? 'Múltiples' : 'Individual', { exact: true }).first();
    }
    if (await tab.count()) { await tab.click({ timeout: 4000 }).catch(() => undefined); await page.waitForTimeout(800); }
    const field = page.locator('[data-testid="wager-field"]:visible').first();
    if (!(await field.count())) return false;
    await field.click({ timeout: 5000 }).catch(() => undefined);
    await page.keyboard.press('Meta+A').catch(() => undefined);
    await page.keyboard.type(String(amount), { delay: 40 });
    await page.waitForTimeout(600);
    const shown = (await field.locator('[role="textbox"]').innerText().catch(() => '')).replace(/[^\d.]/g, '');
    return Number(shown) === amount;
  }

  /** The cupón panel as the user sees it: header ("Doble @ +238"), selections and the stake box. */
  async view(): Promise<BetwaySlipView> {
    const page = await this.open();
    const vt = page.getByText('Ver Todo', { exact: true });
    if (await vt.count().catch(() => 0)) await vt.first().click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(600);
    const text = await page.evaluate(() => {
      const t = document.body.innerText;
      const i = t.search(/Apuesta \(x\d+\)/);
      return i >= 0 ? t.slice(Math.max(0, i - 600), i + 120) : '';
    }).catch(() => '');
    return { selected: [...this.added], text: text.replace(/\n+/g, ' · ') };
  }

  /** Visible text of the whole cupón area (to detect "Conéctate para hacer tu apuesta" = not logged in). */
  async panelText(): Promise<string> {
    const page = await this.open();
    return page.evaluate(() => document.body.innerText).catch(() => '');
  }

  /** Lifts the network guard so the user's own final click on "Apostar" is not blocked. */
  release(): void {
    this.guard = false;
  }

  /** Un-presses these selections (navigates to each event; used when the user backs out). */
  async remove(picks: BetwayPick[]): Promise<void> {
    const page = await this.open();
    this.guard = true;
    for (const p of picks) {
      await this.goToEvent(page, p.eventId);
      const btn = page.locator(`button[data-outcomeid="${p.outcomeId}"][aria-pressed="true"]`).first();
      if (await btn.count()) await clickWithOverlayRetry(page, btn, () => this.clearOverlays(page)).catch(() => undefined);
      this.added.delete(p.outcomeId);
    }
  }

  async close(): Promise<void> {
    await this.ctx?.close().catch(() => undefined);
  }
}

async function clickWithOverlayRetry(page: Page, el: ReturnType<Page['locator']>, clear: () => Promise<void>): Promise<void> {
  try {
    await el.click({ timeout: 6000 });
  } catch {
    await clear();
    await el.click({ timeout: 8000 });
  }
  void page;
}
