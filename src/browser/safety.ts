import type { BrowserContext, Locator } from 'playwright';
import { FORBIDDEN_ENDPOINT_PATTERNS } from '../altenar/enums.js';
import { EngineError } from '../engine/errors.js';
import type { Logger } from '../observability/logger.js';

const PLACE_TEXT = /realizar apuesta|apostar ahora|^apostar$|place bet|aceptar\s*(&|y)\s*realizar|confirmar apuesta/i;

/**
 * Guarantees the engine never places a bet:
 *  - network layer: aborts placement / account-mutating endpoints (unless explicitly disabled)
 *  - interaction layer: refuses to click anything inside the place-bet button or with placement text
 */
export class SafetyGuard {
  blocked = 0;
  readonly blockedUrls: string[] = [];

  constructor(private readonly blockPlacement: boolean, private readonly log: Logger) {}

  async install(context: BrowserContext): Promise<void> {
    if (!this.blockPlacement) {
      this.log.warn('placement blocking DISABLED (QB_BLOCK_PLACEMENT=0): a manual click could place a real bet');
      return;
    }
    // Every non-GET to the betting gateway host is blocked (placement, cashout, cancel, account settings),
    // plus known placement paths on any Altenar host. Service workers are blocked at context creation so
    // no request can bypass this route (see BrowserSession).
    const isGateway = (host: string) => /^sb2betgateway/i.test(host);
    await context.route(
      (url) => /\.biahosted\.com$/i.test(url.hostname) && (isGateway(url.hostname) || FORBIDDEN_ENDPOINT_PATTERNS.some((p) => p.test(url.pathname))),
      async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const forbidden = FORBIDDEN_ENDPOINT_PATTERNS.some((p) => p.test(u.pathname)) || (isGateway(u.hostname) && req.method() !== 'GET');
        if (!forbidden) return route.continue();
        this.blocked++;
        this.blockedUrls.push(`${req.method()} ${u.origin}${u.pathname}`);
        this.log.warn('BLOCKED placement/account request', { url: `${u.origin}${u.pathname}`, method: req.method() });
        await route.abort('blockedbyclient');
      },
    );
  }

  /** Throws if the locator targets the place-bet button (or anything inside it). */
  async assertSafeTarget(target: Locator): Promise<void> {
    const verdict = await target.evaluate((el) => {
      const inPlace = !!(el as Element).closest('[class*="PlaceBetButton"]');
      const text = ((el as HTMLElement).innerText || el.textContent || '').trim();
      return { inPlace, text };
    });
    if (verdict.inPlace || PLACE_TEXT.test(verdict.text)) {
      throw new EngineError('INTERNAL', `SafetyGuard refused to click a placement control ("${verdict.text}")`, { retryable: false });
    }
  }
}
