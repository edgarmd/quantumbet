// Generic: open a persistent browser profile on a given site so the USER can log in manually.
// The engine never types credentials. Mirrors src/cli/login.ts but parameterized for any bookmaker
// that doesn't have its own BrowserSession config yet (Ivibet, Betway, ...).
//   usage: tsx tools/debug/open-site-login.ts <profileDir> <baseUrl>
import { loadConfig } from '../../src/config/config.js';
import { BrowserSession } from '../../src/browser/session.js';
import { createLogger } from '../../src/observability/logger.js';

const [profileDir, baseUrl] = process.argv.slice(2);
if (!profileDir || !baseUrl) {
  console.error('usage: tsx tools/debug/open-site-login.ts <profileDir> <baseUrl>');
  process.exit(2);
}

const cfg = loadConfig(process.env, { profileDir, baseUrl, blockThirdParty: false });
const log = createLogger({ level: 'info', dir: null });
const session = new BrowserSession(cfg, log);
await session.start({ waitReady: false });
log.info(`Perfil: ${cfg.profileDir} · sitio: ${cfg.baseUrl}`);
log.info('Inicia sesion manualmente en la ventana (nunca se escriben credenciales por aqui). Cierra la ventana o Ctrl+C cuando termines.');

session.page?.on('close', async () => { await session.close(); process.exit(0); });
process.on('SIGINT', async () => { await session.close(); process.exit(0); });
await new Promise(() => {});
