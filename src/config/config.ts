import path from 'node:path';
import type { PricePolicy } from '../engine/price-policy.js';

export interface EngineConfig {
  baseUrl: string;
  profileDir: string;
  browserExecutable?: string;
  headless: boolean;
  /** Abort placement/account endpoints in the automation browser (default true). */
  blockPlacement: boolean;
  blockThirdParty: boolean;
  requireLogin: boolean;
  /** Use toggleSelections fast path (internal WSDK contract) before set({oddIds}). */
  useToggle: boolean;
  uiFallback: boolean;
  expandBetslip: boolean;
  /** Add+remove a real selection at start so the lazily loaded betslip panel is ready (~900 ms saved on the first bet). */
  warmBetslip: boolean;
  /** Add from index data in parallel with the fresh price snapshot (READY only after verification). */
  optimisticAdd: boolean;
  /** Same-event parlays as one «Crear apuesta» (Bet Builder) ticket in Playdoit. */
  betBuilder: boolean;
  /** Clear the betslip when a preparation fails after touching it. */
  clearOnFailure: boolean;
  api: { baseUrl: string; integration: string; culture: string; timezoneOffset: number; countryCode: string; timeoutMs: number };
  index: { leagues: string[]; champIds: number[]; sportIds: number[]; leagueRefreshMs: number; liveRefreshMs: number; upcomingRefreshMs: number };
  resolver: { minTeamScore: number; minSingleTeamScore: number; ambiguityMargin: number };
  pricePolicy: PricePolicy;
  betslipStepTimeoutMs: number;
  /** A READY bet keeps the betslip until the human places/dismisses it, or this long (0 = no hold). */
  slipHoldMs: number;
  slipPollMs: number;
  /** Event-details cache TTL for resolution (prematch / live). */
  detailsTtlMs: number;
  liveDetailsTtlMs: number;
  prepareTimeoutMs: number;
  readyTimeoutMs: number;
  healthIntervalMs: number;
  keepAliveMs: number;
  logDir: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  http: { host: string; port: number; token?: string };
}

export const DEFAULT_LEAGUES = [
  'Liga MX',
  'Liga de Expansión MX',
  'Liga MX Femenil',
  'Premier League',
  'LaLiga',
  'Serie A',
  'Bundesliga',
  'Ligue 1',
  'UEFA Champions League',
  'UEFA Europa League',
  'Conference League',
  'MLS',
  'Copa Libertadores',
  'Copa Sudamericana',
  'Partidos Amistosos Internacionales',
  'NFL',
  'NCAAF',
  'NBA',
  'Euroliga',
  'MLB',
  'NHL',
];

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));
const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const list = (v: string | undefined) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
// sin esto, Playwright lanza su propio Chromium («Chrome for Testing») en vez de Brave cuando nadie puso QB_BROWSER_EXECUTABLE a
// mano — pasaba en cada arranque del servicio (p. ej. tras reiniciar el equipo), a diferencia de Novibet/Betway/Ivibet, que ya
// traían este mismo valor por omisión (src/books/*/session.ts, src/books/*/slip.ts).
const DEFAULT_BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<EngineConfig> = {}): EngineConfig {
  const policyMode = (env.QB_PRICE_POLICY as PricePolicy['mode']) || 'any';
  const cfg: EngineConfig = {
    baseUrl: env.QB_BASE_URL || 'https://www.playdoit.mx/',
    profileDir: path.resolve(env.QB_PROFILE_DIR || '.profile'),
    browserExecutable: env.QB_BROWSER_EXECUTABLE || env.CHROME_PATH || DEFAULT_BRAVE,
    headless: bool(env.QB_HEADLESS, false),
    blockPlacement: bool(env.QB_BLOCK_PLACEMENT, true),
    blockThirdParty: bool(env.QB_BLOCK_THIRD_PARTY, false),
    requireLogin: bool(env.QB_REQUIRE_LOGIN, false),
    useToggle: bool(env.QB_USE_TOGGLE, true),
    uiFallback: bool(env.QB_UI_FALLBACK, true),
    expandBetslip: bool(env.QB_EXPAND_BETSLIP, true),
    warmBetslip: bool(env.QB_WARM_BETSLIP, true),
    optimisticAdd: bool(env.QB_OPTIMISTIC_ADD, true),
    betBuilder: bool(env.QB_BET_BUILDER, true),
    clearOnFailure: bool(env.QB_CLEAR_ON_FAILURE, true),
    api: {
      baseUrl: env.QB_API_BASE || 'https://sb2frontend-altenar2.biahosted.com/api/',
      integration: env.QB_INTEGRATION || 'playdoit2',
      culture: env.QB_CULTURE || 'es-ES',
      timezoneOffset: num(env.QB_TZ_OFFSET, 360),
      countryCode: env.QB_COUNTRY || 'MX',
      timeoutMs: num(env.QB_API_TIMEOUT_MS, 4000),
    },
    index: {
      leagues: list(env.QB_INDEX_LEAGUES) ?? DEFAULT_LEAGUES,
      champIds: (list(env.QB_INDEX_CHAMP_IDS) ?? []).map(Number).filter(Boolean),
      sportIds: (list(env.QB_INDEX_SPORT_IDS) ?? ['66', '67', '75', '76', '70', '68']).map(Number),
      // modo ligero (2026-11-17): antes ~85 000 peticiones/día a Altenar (en vivo cada 10 s, 20 ligas cada minuto) y el 10-nov
      // Cloudflare empezó a dar 403; ahora ~8 500/día. Los partidos que falten se buscan al momento (SearchEvents) como siempre.
      leagueRefreshMs: num(env.QB_INDEX_LEAGUE_REFRESH_MS, 15 * 60_000),
      liveRefreshMs: num(env.QB_INDEX_LIVE_REFRESH_MS, 90_000),
      upcomingRefreshMs: num(env.QB_INDEX_UPCOMING_REFRESH_MS, 15 * 60_000),
    },
    resolver: {
      minTeamScore: num(env.QB_MIN_TEAM_SCORE, 0.62),
      minSingleTeamScore: num(env.QB_MIN_SINGLE_TEAM_SCORE, 0.8),
      ambiguityMargin: num(env.QB_AMBIGUITY_MARGIN, 0.06),
    },
    pricePolicy: policyMode === 'any' ? { mode: 'any' } : { mode: policyMode, value: num(env.QB_PRICE_POLICY_VALUE, 0) },
    betslipStepTimeoutMs: num(env.QB_BETSLIP_TIMEOUT_MS, 3000),
    slipHoldMs: num(env.QB_SLIP_HOLD_MS, 120_000),
    slipPollMs: num(env.QB_SLIP_POLL_MS, 500),
    detailsTtlMs: num(env.QB_DETAILS_TTL_MS, 3000),
    liveDetailsTtlMs: num(env.QB_LIVE_DETAILS_TTL_MS, 1000),
    prepareTimeoutMs: num(env.QB_PREPARE_TIMEOUT_MS, 10_000),
    readyTimeoutMs: num(env.QB_READY_TIMEOUT_MS, 45_000),
    healthIntervalMs: num(env.QB_HEALTH_INTERVAL_MS, 30_000),
    keepAliveMs: num(env.QB_KEEPALIVE_MS, 60_000),
    logDir: path.resolve(env.QB_LOG_DIR || 'logs'),
    logLevel: (env.QB_LOG_LEVEL as EngineConfig['logLevel']) || 'info',
    http: { host: env.QB_HTTP_HOST || '127.0.0.1', port: num(env.QB_HTTP_PORT, 8787), token: env.QB_HTTP_TOKEN || undefined },
  };
  return { ...cfg, ...overrides };
}
