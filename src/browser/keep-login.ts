import type { Cookie } from 'playwright';

/**
 * Logins that live in SESSION cookies (Playdoit's `JSESSIONID`, Novibet's `.AspNet.SharedAuth`) are deleted by the browser
 * on its next start: every restart of the service (or of the Mac) logged the user out. Given an expiry they stay in the
 * profile. Only cookies of `domain` that have no expiry are touched; the password is never stored, the house still decides
 * how long a login lasts on its side, and logging out deletes the cookie as usual. Pure (tests/unit/keep-login.test.ts).
 */
export const KEEP_LOGIN_EVERY_MS = 10_000;
export const KEEP_LOGIN_DAYS = 30;

export function sessionCookiesToKeep(cookies: Cookie[], domain: RegExp, nowSec: number, days = KEEP_LOGIN_DAYS): Cookie[] {
  return cookies.filter((c) => c.expires === -1 && domain.test(c.domain.replace(/^\./, ''))).map((c) => ({ ...c, expires: nowSec + days * 86_400 }));
}
