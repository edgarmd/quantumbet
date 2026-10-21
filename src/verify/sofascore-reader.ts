/**
 * Abre el lector web de SofaScore para calificar picks: el mismo de FKG Scout (lista blanca, solo GET) sobre una sesión SIN ventana
 * con el perfil propio del scout (.profile-novibet-scout). Si `jornada` está corriendo, ese perfil está ocupado: se dice tal cual.
 */
import path from 'node:path';
import { NovibetSession } from '../books/novibet/session.js';
import type { Logger } from '../observability/logger.js';
import { playwrightDriver, ScoutWeb } from '../service/scout-web.js';
import type { WebGet } from './pick-ledger.js';

export async function openSofaScore(log: Logger): Promise<{ get: WebGet; close: () => Promise<void> }> {
  const profileDir = process.env.QB_SCOUT_PROFILE_DIR || path.resolve('.profile-novibet-scout');
  const session = new NovibetSession({ profileDir, headless: process.env.QB_SCOUT_HEADLESS !== '0' }, log);
  await session.start();
  const web = new ScoutWeb(playwrightDriver(() => session.openPage()), log);
  return { get: (p) => web.get('sofascore', p), close: () => session.stop() };
}
