#!/usr/bin/env tsx
/** Arranca el límite HTTP de solo lectura para FKG Scout. Ver src/service/scout-server.ts. */
import path from 'node:path';
import { AltenarClient } from '../altenar/client.js';
import { NovibetSession } from '../books/novibet/session.js';
import { createLogger } from '../observability/logger.js';
import { ScoutWeb, playwrightDriver } from '../service/scout-web.js';
import { startScoutServer } from '../service/scout-server.js';

const log = createLogger({ level: (process.env.QB_LOG_LEVEL as 'info') || 'info', dir: process.env.QB_LOG_DIR || 'logs' });
const host = process.env.QB_SCOUT_HTTP_HOST || '127.0.0.1';
const port = Number(process.env.QB_SCOUT_HTTP_PORT || 8788);
const token = process.env.QB_SCOUT_HTTP_TOKEN || undefined;

// Perfil PROPIO (no el Brave real del usuario): no hay que cerrar Brave para correr una jornada, y el scout puede trabajar
// sin ventana (QB_SCOUT_HEADLESS=0 la muestra). Si Cloudflare reta al modo sin ventana, se reintenta con ventana.
const profileDir = process.env.QB_SCOUT_PROFILE_DIR || path.resolve('.profile-novibet-scout');
let headless = process.env.QB_SCOUT_HEADLESS !== '0';
let novibet = new NovibetSession({ profileDir, headless }, log);
const altenar = new AltenarClient();

async function main() {
  try {
    await novibet.start();
  } catch (e) {
    if (!headless) throw e;
    log.warn(`Novibet no dejó pasar el modo sin ventana (${e instanceof Error ? e.message : e}); reintento con ventana`);
    await novibet.stop();
    headless = false;
    novibet = new NovibetSession({ profileDir, headless }, log);
    await novibet.start();
  }
  log.info(`sesión de Novibet lista (perfil propio ${profileDir}, ${headless ? 'sin ventana' : 'con ventana'})`);
  // Fase 4 (estadísticas): lector web de solo lectura sobre la misma ventana (QB_SCOUT_WEB=0 lo apaga)
  const web = process.env.QB_SCOUT_WEB === '0' ? undefined : new ScoutWeb(playwrightDriver(() => novibet.openPage()), log);
  const server = await startScoutServer({ novibet, altenar, log, web }, { host, port, token });
  log.info(`scout-server escuchando en http://${host}:${port}`);
  const shutdown = async () => {
    log.info('cerrando scout-server…');
    server.close();
    await novibet.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  log.error('scout-serve falló al iniciar', { err: e instanceof Error ? e.message : String(e) });
  process.exit(1);
});
