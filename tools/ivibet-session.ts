/**
 * Ivibet in a DEDICATED browser profile (.profile-ivibet, never the personal Brave profile).
 *   npx tsx tools/ivibet-session.ts            open it: log in once, by hand (there is a captcha)
 *
 * While it is open every non-GET request to Ivibet is written to logs/ivibet-capture.jsonl (method, path,
 * body, non-secret headers) so the cupón calls (add / remove / clear / stake) can be identified. Anything
 * that looks like placing, money movement or account changes is ABORTED before it leaves the browser:
 * placing a bet is impossible from this window. Close the window (or Ctrl+C) to finish.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const PROFILE = path.resolve('.profile-ivibet');
const OUT = path.resolve('logs/ivibet-capture.jsonl');
const BRAVE = process.env.IVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
/** Never allowed from this window (placement, cash, account). Matched against the path. */
const DENY = /(^|\/)(bet|bets|place|make|confirm|accept|cashout|cash-out|withdraw|deposit|payment|cashier|transfer|bonus|promo|freebet|settings|password|limits?)([/_-]|$)/i;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const log = (o: Record<string, unknown>) => fs.appendFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: fs.existsSync(BRAVE) ? BRAVE : undefined,
  viewport: null,
  locale: 'es-MX',
  timezoneId: 'America/Mexico_City',
  serviceWorkers: 'block',
});
await ctx.route('**/*', async (route) => {
  const req = route.request();
  const m = req.method();
  const u = new URL(req.url());
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    if (/ivibet/i.test(u.hostname) && /coupon|betslip|bet-slip/i.test(u.pathname)) log({ method: m, host: u.hostname, path: u.pathname, query: u.search });
    return route.continue();
  }
  const ivibet = /ivibet/i.test(u.hostname);
  if (!ivibet) return route.continue(); // analytics etc. — not Ivibet's API
  const headers = Object.fromEntries(Object.entries(req.headers()).filter(([k]) => !/cookie|authorization|token/i.test(k)));
  const authHeaders = Object.keys(req.headers()).filter((k) => /authorization|token/i.test(k));
  const denied = DENY.test(u.pathname);
  log({ method: m, host: u.hostname, path: u.pathname, query: u.search, body: (req.postData() ?? '').slice(0, 2000), headers, authHeaders, denied });
  if (denied) {
    console.log(`BLOQUEADO ${m} ${u.pathname}`);
    return route.abort('blockedbyclient');
  }
  console.log(`${m} ${u.pathname}`);
  return route.continue();
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto('https://ivibettnow.com/mx/prematch', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
console.log(`Ventana dedicada de Ivibet abierta (perfil ${PROFILE}). Registro: ${OUT}. Ciérrala para terminar.`);
await new Promise<void>((r) => ctx.on('close', () => r()));
console.log('cerrado');
