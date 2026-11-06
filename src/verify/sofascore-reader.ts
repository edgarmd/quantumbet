/**
 * Abre el lector web de SofaScore para calificar picks: el mismo de FKG Scout (lista blanca, solo GET) sobre un navegador SIN
 * ventana con un perfil propio (.profile-sofascore). Antes reutilizaba NovibetSession, que primero navegaba a novibet.mx: cuando esa
 * página no contestaba, `qb picks verificar` se quedaba horas reintentando sin calificar nada. Ahora no toca ninguna casa.
 */
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { profileHolderPid } from '../books/novibet/profile.js';
import type { Logger } from '../observability/logger.js';
import { playwrightDriver, ScoutWeb } from '../service/scout-web.js';
import type { WebGet } from './pick-ledger.js';

const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

export async function openSofaScore(log: Logger): Promise<{ get: WebGet; close: () => Promise<void> }> {
  const profileDir = process.env.QB_SOFASCORE_PROFILE_DIR || path.resolve('.profile-sofascore');
  const holder = profileHolderPid(profileDir);
  if (holder) throw new Error(`el perfil ${profileDir} está en uso (pid ${holder}): ¿hay otro «qb picks verificar» corriendo?`);
  const headless = process.env.QB_SCOUT_HEADLESS !== '0';
  const context: BrowserContext = await chromium.launchPersistentContext(profileDir, {
    headless,
    executablePath: process.env.QB_NOVIBET_BRAVE_EXECUTABLE || BRAVE,
    locale: 'es-MX',
    timezoneId: 'America/Mexico_City',
    ...(headless ? { userAgent: UA, args: ['--headless=new', '--disable-blink-features=AutomationControlled'] } : {}),
  });
  // solo lectura: cualquier método que no sea GET/HEAD/OPTIONS se aborta
  await context.route('**/*', (route) => {
    const m = route.request().method();
    return m === 'GET' || m === 'HEAD' || m === 'OPTIONS' ? route.continue() : route.abort('blockedbyclient');
  });
  const web = new ScoutWeb(playwrightDriver(() => context.newPage()), log);
  return { get: (p) => web.get('sofascore', p), close: () => context.close().catch(() => {}) };
}
