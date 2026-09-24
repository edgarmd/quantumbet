/** Start the engine (warm index + headed browser) and the local HTTP integration service. */
import { loadConfig } from '../config/config.js';
import { PlaydoitEngine } from '../engine/engine.js';
import { startHttpServer } from '../service/http-server.js';

const cfg = loadConfig();
const engine = new PlaydoitEngine(cfg);
await engine.start();
await startHttpServer(engine, cfg.http);
engine.log.info(`HTTP service on http://${cfg.http.host}:${cfg.http.port}  (POST /v1/bets/prepare · GET /v1/health)`);

const shutdown = async () => {
  engine.log.info('shutting down');
  await engine.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
