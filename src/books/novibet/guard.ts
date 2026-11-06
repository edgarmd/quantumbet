/**
 * Network guard for the Novibet cupón (the pure part; the browser wiring lives in slip.ts once the add-selection
 * flow is captured — docs/novibet.md §8.3, slip.ts uses it). Same shape as `betwayRequestBlocked`: deny by default for everything
 * that can act on the account, applied only to Novibet hosts.
 *
 *  - Anything that smells like placing / confirming / cash-out / payments / account / logout is refused outright.
 *  - Under `/spt/betslips/` only the calls in ALLOWED_BETSLIP may leave with a non-GET method: open the cupón, add
 *    or remove a selection, store the stake, empty it, build a Bet Builder. Anything else there — including the (never observed) call that
 *    places the bet — is refused. New calls are added by exact name once observed, never by loosening the pattern.
 *  - GETs always pass (feed, content, analytics).
 *  - Hosts that are not Novibet pass (Cloudflare's challenge and analytics need to POST), unless the caller asks
 *    to block foreign writes — advisable on the user's real browser profile, where other tabs get restored (the
 *    recon of 2026-10-08 saw a `claude.ai` logout POST that this stops, docs/novibet.md §6).
 */

/**
 * Non-GET calls under /spt/betslips/ that may go out while automating. Extend only with calls actually observed
 * (tools/research/novibet_betslip_click_probe.mjs, 2026-10-16), by exact name:
 *   getorcreate  POST ?betslipId=…   opens an empty cupón (the page fires it on its own)
 *   toggleitem   POST ?betslipId=…   body {betContextId, betInstanceId, marketInstanceId, price}: adds a selection
 *                                    — and REMOVES it if it was already there (not idempotent: check state first)
 *   saveamounts  POST ?betslipId=…   body [{combinationId, amount}]: stores the typed stake in the cupón
 *   clear        POST ?betslipId=…   the cupón's own trash can: empties it
 * Bet Builder (same match, the house prices the combo) — observed by the Bet Builder probe, tools/research/
 * novibet_betbuilder_probe.mjs, same day:
 *   mergeBetContextSelections  POST  body {betContextId: <number>, primarySelectionId: null}: the "Crear Bet Builder"
 *                                    button, shown when the cupón has ≥2 selections of the same match
 *   togglebetbuilder           POST  body {betContextId}: the "CA / Creador de apuestas" switch (alternates)
 * Placing the bet is a different call that has NOT been observed and is never allowed.
 */
export const ALLOWED_BETSLIP: readonly RegExp[] = [/\/spt\/betslips\/betslip\/(getorcreate|toggleitem|saveamounts|clear|mergeBetContextSelections|togglebetbuilder)$/i];

/** Smells like placing, confirming, paying or touching the account — refused on any method but GET. */
const DENIED = /(place|confirm|submit|accept)[-_/]?bets?|\/bets?\/(place|make|confirm)|checkout|cashout|withdraw|deposit|\/payments?\/|logout|signout|password|\/account(-api)?\/|change(email|password)/i;

/** Visible text of buttons that place the bet: the interaction layer never clicks these (mirrors PLACE_TEXT in src/browser/safety.ts). */
export const NOVIBET_PLACE_TEXT = /realizar apuesta|apostar ahora|^apostar$|place bet|aceptar\s*(&|y)\s*realizar|confirmar apuesta|confirm bet|hacer apuesta/i;

const isNovibetHost = (hostname: string) => /(^|\.)novibet\.mx$/i.test(hostname);

/**
 * The placing call, for the bot's ONE approved click (slip.ts `place`): a Novibet write that the guard blocks and that is
 * not account / payments / cash-out / logout. Its exact path has never been captured; the first one is logged when it leaves.
 */
export function novibetPlacementCandidate(method: string, hostname: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || !isNovibetHost(hostname)) return false;
  return !/cashout|cash-out|withdraw|deposit|\/payments?\/|logout|signout|password|\/account(-api)?\/|change(email|password)|bonus|limits?\b/i.test(pathname);
}

export function novibetRequestBlocked(method: string, hostname: string, pathname: string, opts: { blockForeignWrites?: boolean } = {}): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false;
  if (!isNovibetHost(hostname)) return opts.blockForeignWrites === true;
  if (DENIED.test(pathname)) return true;
  if (/\/spt\/betslips\//i.test(pathname)) return !ALLOWED_BETSLIP.some((re) => re.test(pathname));
  return false;
}
