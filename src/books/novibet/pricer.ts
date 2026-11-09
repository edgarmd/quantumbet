/**
 * Real Bet Builder price in Novibet BEFORE arming anything (2026-10-22). Novibet does not price a same-match combo with a
 * read call: the price lives in the server betslip after `toggleitem` (each leg) + `mergeBetContextSelections` («Crear Bet
 * Builder»). So this uses its OWN anonymous betslip in a hidden window with its own profile (`.profile-novibet-pricer`), never
 * the user's Novibet window: it creates the betslip, adds the legs, merges each match, reads the price and empties it.
 *
 * Network guard: only GET, and POST to exactly getorcreate / toggleitem / mergeBetContextSelections / clear under
 * /spt/betslips/betslip/ (no amounts, no placement — there is no stake, nothing can be placed). Everything else is aborted.
 * Recon: the app sends the `x-gw-*` headers below on every betslip call (without them Novibet answers 400).
 */
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Logger } from '../../observability/logger.js';
import { silentLogger } from '../../observability/logger.js';
import { profileHolderPid } from './profile.js';

const BASE_URL = 'https://www.novibet.mx';
const ALLOWED = /^\/spt\/betslips\/betslip\/(getorcreate|toggleitem|mergeBetContextSelections|clear)$/i;
const HEADERS = {
  accept: 'application/json, text/plain, */*', 'content-type': 'application/json',
  'x-gw-application-name': 'NoviMX', 'x-gw-channel': 'WebPC', 'x-gw-client-layout': 'Desktop', 'x-gw-client-timezone': 'America/Mexico_City',
  'x-gw-cms-key': '_MX', 'x-gw-country-sysname': 'MX', 'x-gw-currency-sysname': 'MXN', 'x-gw-domain-key': '_MX', 'x-gw-language-sysname': 'es-MX',
  'x-gw-odds-representation': 'Moneyline', 'x-gw-state-sysname': '',
};
const HEADLESS_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

export interface PricerLeg {
  eventId: number;
  betInstanceId: string;
  marketInstanceId: number;
  price: number;
}

interface BetslipModel {
  id?: string;
  state?: { $type?: string; selections?: Array<{ $type?: string; errors?: unknown[] }>; combinations?: Array<{ $type?: string; prices?: { current?: { value?: number } }; errors?: unknown[] }> };
}

const IDLE_CLOSE_MS = 5 * 60_000;

export class NovibetBuilderPricer {
  private ctx?: BrowserContext;
  private page?: Page;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly log: Logger;

  constructor(private readonly o: { profileDir?: string; executablePath?: string; headless?: boolean; log?: Logger } = {}) {
    this.log = o.log ?? silentLogger;
  }

  get profileDir(): string {
    return path.resolve(this.o.profileDir ?? '.profile-novibet-pricer');
  }

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    const holder = profileHolderPid(this.profileDir);
    if (holder) throw new Error(`el perfil ${this.profileDir} está en uso (pid ${holder})`);
    const headless = this.o.headless ?? true;
    this.ctx = await chromium.launchPersistentContext(this.profileDir, {
      headless,
      executablePath: this.o.executablePath ?? process.env.QB_NOVIBET_BRAVE_EXECUTABLE ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      viewport: { width: 1440, height: 900 }, locale: 'es-MX', timezoneId: 'America/Mexico_City',
      ...(headless ? { userAgent: HEADLESS_UA, args: ['--headless=new', '--disable-blink-features=AutomationControlled'] } : {}),
    });
    await this.ctx.route('**/*', (route) => {
      const r = route.request();
      const m = r.method();
      if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
      const u = new URL(r.url());
      if (/(^|\.)novibet\.mx$/i.test(u.hostname) && ALLOWED.test(u.pathname)) return route.continue();
      return route.abort('blockedbyclient');
    });
    try {
      this.page = this.ctx.pages()[0] ?? (await this.ctx.newPage());
      const res = await this.page.goto(`${BASE_URL}/apuestas-deportivas`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (res && res.status() >= 400) throw new Error(`Novibet respondió ${res.status()} al abrir el cotizador (Cloudflare): ábrelo una vez con ventana`);
      await this.page.waitForTimeout(1500);
      return this.page;
    } catch (e) {
      await this.close(); // no dejar el navegador huérfano
      throw e;
    }
  }

  private async post(p: string, body: unknown): Promise<BetslipModel> {
    const page = await this.open();
    const r = await page.evaluate(async ([url, b, h]) => {
      const res = await fetch(url as string, { method: 'POST', credentials: 'include', headers: h as Record<string, string>, body: JSON.stringify(b) });
      return { s: res.status, t: await res.text() };
    }, [p, body, HEADERS] as const);
    if (r.s >= 400) throw new Error(`Novibet ${r.s} en ${p.replace(/\?.*/, '')}`);
    return r.t ? (JSON.parse(r.t) as BetslipModel) : {};
  }

  /**
   * The house's price for these legs together (each match with ≥2 legs merged into its Bet Builder; legs of different matches
   * as a parlay). Undefined when Novibet does not combine them (errors in the betslip) or the window cannot be opened.
   */
  price(legs: PricerLeg[]): Promise<number | undefined> {
    if (this.idle) { clearTimeout(this.idle); this.idle = undefined; }
    const run = this.queue.then(() => this.priceNow(legs));
    this.queue = run.catch(() => undefined);
    // sin uso 5 min → se cierra (estaba abierto días enteros gastando ~30 % de un núcleo, 2026-11-06 → 09); se reabre con el próximo parlay
    void this.queue.then(() => {
      if (this.idle) clearTimeout(this.idle);
      this.idle = setTimeout(() => { this.idle = undefined; void this.close(); }, IDLE_CLOSE_MS);
      this.idle.unref?.();
    });
    return run;
  }
  private idle?: ReturnType<typeof setTimeout>;

  private async priceNow(legs: PricerLeg[]): Promise<number | undefined> {
    try {
      const slip = await this.post('/spt/betslips/betslip/getorcreate', {});
      const id = slip.id;
      if (!id) return undefined;
      const q = `?betslipId=${id}`;
      await this.post(`/spt/betslips/betslip/clear${q}`, {});
      let model: BetslipModel = {};
      for (const l of legs) model = await this.post(`/spt/betslips/betslip/toggleitem${q}`, { betContextId: String(l.eventId), betInstanceId: l.betInstanceId, marketInstanceId: String(l.marketInstanceId), price: l.price });
      const perEvent = new Map<number, number>();
      for (const l of legs) perEvent.set(l.eventId, (perEvent.get(l.eventId) ?? 0) + 1);
      for (const [eventId, n] of perEvent) if (n >= 2) model = await this.post(`/spt/betslips/betslip/mergeBetContextSelections${q}`, { betContextId: eventId, primarySelectionId: null });
      const combos = model.state?.combinations ?? [];
      const errors = [...(model.state?.selections ?? []).flatMap((s) => s.errors ?? []), ...combos.flatMap((c) => c.errors ?? [])];
      // one ticket (a single Bet Builder, or a parlay of everything) is what the user would place
      const whole = combos.length === 1 ? combos[0] : combos.find((c) => /parlay|multiple|accumul/i.test(c.$type ?? ''));
      const value = whole?.prices?.current?.value;
      await this.post(`/spt/betslips/betslip/clear${q}`, {}).catch(() => undefined);
      if (errors.length || !value || value <= 1) return undefined;
      return value;
    } catch (e) {
      this.log.warn(`[novibet] cotizador del Bet Builder: ${e instanceof Error ? e.message : e}`);
      return undefined;
    }
  }

  async close(): Promise<void> {
    await this.ctx?.close().catch(() => undefined);
    this.ctx = undefined;
    this.page = undefined;
  }
}
