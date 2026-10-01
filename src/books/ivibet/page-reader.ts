/**
 * NOT used for odds any more (REST feed: feed.ts/engine.ts). Kept for the future real cupón (F3).
 *
 * DOM reading for ivibettnow.com — the live odds feed is pushed over a binary WebSocket (Centrifugo),
 * not plain REST (confirmed 2026-10-01, see docs/casas-de-apuestas.md §1.1.1), so resolution reads the
 * already-rendered page instead, the same way a human would. Read-only: nothing here clicks an odds
 * box (that would add it to the real cupón) — every value needed is already visible as text before any
 * click.
 */
import type { Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';

/** Opens the search overlay and types `query`. Throws EVENT_NOT_FOUND if ivibet itself says so. */
export async function searchFor(page: Page, query: string, timeoutMs = 8000): Promise<void> {
  await page.getByPlaceholder('Buscar', { exact: false }).first().click({ timeout: timeoutMs });
  // clicking the sidebar box morphs it into a full overlay with a NEW input element; typing before
  // that swap settles loses most keystrokes (verified live 2026-10-01). Re-focus after it settles.
  await page.waitForTimeout(1800);
  await page.getByPlaceholder('Buscar', { exact: false }).last().click({ timeout: timeoutMs }).catch(() => undefined);
  await page.keyboard.type(query, { delay: 80 });
  await page.waitForTimeout(1800);
  if (await page.getByText('Sin resultados', { exact: true }).count()) {
    throw new EngineError('EVENT_NOT_FOUND', `ivibet: sin resultados para "${query}"`, { stage: 'ivibet.search' });
  }
}

/** Robust row locator by the two team names — works on the search overlay, a league listing, or the
 * event page itself. `.last()` because nested ancestor divs also match; the deepest (last in document
 * order) is consistently the row-sized container in practice (verified live 2026-10-01). */
export function rowByTeams(page: Page, home: string, away: string) {
  return page.locator('div').filter({ hasText: home }).filter({ hasText: away }).last();
}

/** Clicks a row (the team-name area, never an odds box) to navigate into the full event page. Returns
 * the resulting URL, which embeds the numeric eventId (`/prematch/<sport>/<league>/<eventId>-<slug>`). */
export async function openEventPage(page: Page, home: string, away: string, timeoutMs = 10_000): Promise<string> {
  const row = rowByTeams(page, home, away);
  await row.scrollIntoViewIfNeeded({ timeout: timeoutMs });
  await row.click({ timeout: timeoutMs });
  await page.waitForURL(/\/prematch\/.+\/\d+-/, { timeout: timeoutMs }).catch(() => undefined);
  await page.waitForTimeout(3000); // the event page keeps hydrating its markets well after the URL changes
  return page.url();
}

export const EVENT_ID_FROM_URL = /\/(\d+)-[^/]*$/;

export interface MarketLine {
  /** Raw label as rendered: a competitor name, or "más de X" / "menos de X". */
  label: string;
  priceDecimal: number;
}

/**
 * Reads a named market section (e.g. "Ganador", "Partidos totales", "Hándicap de juego") from the
 * current page. Parses the section's own `innerText` line-by-line rather than walking the DOM tree,
 * because the exact element nesting is an implementation detail that shifts between the inline
 * (league-listing) and full-page views, while the rendered text order does not. Returns undefined when
 * the section isn't present at all (market not currently offered for this event) — never throws for
 * that, matching how MarketResolver treats "not offered" everywhere else in this project.
 */
export async function readMarketSection(page: Page, marketName: string, timeoutMs = 6000): Promise<MarketLine[] | undefined> {
  const header = page.getByText(marketName, { exact: true }).first();
  if ((await header.count()) === 0) return undefined;
  await header.scrollIntoViewIfNeeded({ timeout: timeoutMs }).catch(() => undefined);

  const text = await header.evaluate((h, name) => {
    // walk up from the header until the container's innerText contains more than just the header
    // itself (a handful of ancestor levels is always enough in practice), then stop at the next
    // sibling market header so we don't pull in unrelated sections below.
    let el: Element | null = h;
    for (let i = 0; i < 6 && el; i++) {
      const t = (el as HTMLElement).innerText ?? '';
      if (t.length > name.length + 10) break;
      el = el.parentElement;
    }
    return el ? (el as HTMLElement).innerText : '';
  }, marketName);

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const startIdx = lines.findIndex((l) => l === marketName);
  const relevant = startIdx >= 0 ? lines.slice(startIdx + 1) : lines;

  const out: MarketLine[] = [];
  let pendingLabel: string | undefined;
  for (const line of relevant) {
    // stop at the next section header: a short line immediately followed by a label/price pattern we
    // don't recognise isn't reliably detectable, so instead we just stop once we've seen a price and
    // then hit two non-price lines in a row (a new header + its first label).
    const price = /^\d+(\.\d+)?$/.test(line) && Number(line) > 1 ? Number(line) : undefined;
    if (price !== undefined && pendingLabel) {
      out.push({ label: pendingLabel, priceDecimal: price });
      pendingLabel = undefined;
    } else if (price === undefined) {
      if (pendingLabel && out.length) break; // two labels in a row with no price between: new section
      pendingLabel = line;
    }
  }
  return out;
}
