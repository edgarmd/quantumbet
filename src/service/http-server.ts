import http from 'node:http';
import { zodToJsonSchemaLite } from './json-schema.js';
import type { PlaydoitEngine } from '../engine/engine.js';

export interface HttpServerOptions {
  host: string;
  port: number;
  token?: string;
}

const MAX_BODY = 64 * 1024;

function send(res: http.ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Local integration boundary for the main QuantumBet project (any language):
 *   POST /v1/bets/prepare   BetRequest → PrepareResult
 *   GET  /v1/health         engine / page / index status
 *   POST /v1/betslip/clear  empty the betslip
 *   GET  /v1/metrics        latency summary for this session
 *   GET  /v1/schema         JSON Schema of BetRequest
 */
export function startHttpServer(engine: PlaydoitEngine, opts: HttpServerOptions): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    try {
      if (opts.token && req.headers.authorization !== `Bearer ${opts.token}`) return send(res, 401, { error: 'unauthorized' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/v1/bets/prepare') {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return send(res, 400, { error: 'invalid JSON', message: e instanceof Error ? e.message : String(e) });
        }
        const result = await engine.prepare(body);
        return send(res, result.error?.code === 'INVALID_REQUEST' ? 400 : 200, result);
      }
      if (req.method === 'GET' && url.pathname === '/v1/health') return send(res, 200, await engine.health());
      if (req.method === 'POST' && url.pathname === '/v1/betslip/clear') return send(res, 200, await engine.clearBetslip());
      if (req.method === 'GET' && url.pathname === '/v1/metrics') return send(res, 200, engine.metrics.summary());
      if (req.method === 'GET' && url.pathname === '/v1/schema') return send(res, 200, zodToJsonSchemaLite());
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: 'internal', message: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise((resolve) => server.listen(opts.port, opts.host, () => resolve(server)));
}
