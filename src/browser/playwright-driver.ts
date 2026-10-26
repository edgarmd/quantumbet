import type { BetslipDriver, InPagePrepareOptions, InPagePrepareResult, PageHealth, PlaceOutcome, SlipState, UiAddTarget } from '../betslip/driver.js';
import { EngineError } from '../engine/errors.js';
import type { BrowserSession } from './session.js';

type QbWindow = Window & {
  __qb?: {
    prepare(o: InPagePrepareOptions): Promise<InPagePrepareResult>;
    readSlip(): SlipState;
    clear(timeoutMs?: number): Promise<SlipState>;
    expand(timeoutMs?: number): Promise<boolean>;
    place?(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome>;
  };
  altenarWSDK?: { set(p: unknown): void };
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** BetslipDriver backed by the live Playdoit page (Playwright + in-page helper). */
export class PlaywrightBetslipDriver implements BetslipDriver {
  constructor(private readonly session: BrowserSession) {}

  private async helper<T>(fn: (arg: any) => Promise<T> | T, arg?: unknown): Promise<T> {
    const page = this.session.requirePage();
    const hasHelper = await page.evaluate(() => !!(window as QbWindow).__qb).catch(() => false);
    if (!hasHelper) throw new EngineError('STRUCTURE_CHANGED', 'in-page helper missing (page reloaded without init script?)');
    return page.evaluate(fn, arg);
  }

  prepare(opts: InPagePrepareOptions): Promise<InPagePrepareResult> {
    return this.helper((o: InPagePrepareOptions) => (window as QbWindow).__qb!.prepare(o), opts);
  }

  read(): Promise<SlipState> {
    return this.helper(() => (window as QbWindow).__qb!.readSlip());
  }

  clear(): Promise<SlipState> {
    return this.helper(() => (window as QbWindow).__qb!.clear(2000));
  }

  place(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome> {
    return this.helper((arg: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }) => (window as QbWindow).__qb!.place!(arg), o);
  }

  /** Last-resort path: navigate by hash to the event and click the odd button by its ARIA name. */
  async addViaUi(t: UiAddTarget): Promise<InPagePrepareResult> {
    const page = this.session.requirePage();
    const steps: InPagePrepareResult['steps'] = [];
    let s = performance.now();
    await this.clear();
    await page.evaluate(({ eventId, sportId, isLive }) => {
      location.hash = `#page=${isLive ? 'liveEvent' : 'event'}&eventId=${eventId}&sportId=${sportId}`;
    }, t);
    const sb = page.locator('#altenar');
    const box = sb.locator('[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])').filter({ hasText: t.marketName }).first();
    await box.waitFor({ state: 'visible', timeout: 8000 });
    steps.push({ name: 'ui.navigate', ms: performance.now() - s });
    s = performance.now();
    const btn = box.getByRole('button', { name: new RegExp(`^${escapeRe(t.selectionName.trim())}\\s+[+-]?\\d`) }).first();
    await this.session.safety.assertSafeTarget(btn);
    await btn.click({ timeout: 3000 });
    steps.push({ name: 'ui.click', ms: performance.now() - s });
    s = performance.now();
    const res = await this.prepare({ skipAdd: true, stake: t.stake, expand: true, clear: false, timeoutMs: 3000 });
    steps.push({ name: 'ui.stake+expand', ms: performance.now() - s }, ...res.steps.map((x) => ({ ...x, name: `ui.${x.name}` })));
    return { ...res, steps };
  }

  async expand(): Promise<SlipState> {
    const page = this.session.requirePage();
    const header = page.locator('#altenar [class*="BetSlipHeaderContainer"]').first();
    if (await header.count()) {
      await this.session.safety.assertSafeTarget(header);
      await header.click({ timeout: 2000 }).catch(() => undefined);
      await page.locator('#altenar [class*="BetSlipContainer-"] input[placeholder="Coloca apuesta"]').first().waitFor({ timeout: 2500 }).catch(() => undefined);
    }
    return this.read();
  }

  health(opts?: { force?: boolean; maxAgeMs?: number }): Promise<PageHealth> {
    return this.session.health(opts);
  }

  recover(): Promise<void> {
    return this.session.recover();
  }

  resume(): Promise<void> {
    return this.session.keepAlive();
  }

  screenshot(name: string): Promise<string | undefined> {
    return this.session.screenshot(name);
  }
}
