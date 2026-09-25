/**
 * Opens the persistent automation profile on Playdoit so the USER can log in manually.
 * The engine never types credentials. Close the window (or Ctrl+C) when done.
 */
import { loadConfig } from '../config/config.js';
import { BrowserSession } from '../browser/session.js';
import { createLogger } from '../observability/logger.js';

try { process.loadEnvFile(); } catch { /* no .env */ }
const cfg = loadConfig();
const log = createLogger({ level: 'info', dir: null });
const session = new BrowserSession(cfg, log);
await session.start({ waitReady: false });
log.info(`Profile: ${cfg.profileDir}`);
log.info('Log in to Playdoit in the opened window. This script reports the session state every 10 s. Close the window or press Ctrl+C when done.');

const tick = async () => {
  if (!session.isOpen) return;
  const logged = await session.loggedIn(true).catch(() => undefined);
  log.info(`session: ${logged === true ? 'LOGGED IN ✔' : logged === false ? 'not logged in' : 'unknown'}`);
};
const iv = setInterval(() => void tick(), 10_000);
await tick();
session.page?.on('close', async () => {
  clearInterval(iv);
  await session.close();
  process.exit(0);
});
process.on('SIGINT', async () => {
  clearInterval(iv);
  await session.close();
  process.exit(0);
});
