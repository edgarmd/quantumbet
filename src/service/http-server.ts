import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { zodToJsonSchemaLite } from './json-schema.js';
import { SPORT_IDS } from '../altenar/enums.js';
import type { PlaydoitEngine } from '../engine/engine.js';
import type { BetResult } from '../model/result.js';

export interface HttpServerOptions {
  host: string;
  port: number;
  token?: string;
  /** Override for /v2/bets/prepare (the app wires recording/notifications around the engine). */
  prepare?: (body: unknown, opts: { hold: boolean }) => Promise<BetResult>;
  status?: () => Promise<unknown>;
  /** POST /v2/ticket/prepare — free-text selections → resolved/armed ticket (src/service/ticket-route.ts). */
  prepareTicket?: (body: unknown) => Promise<{ httpStatus: number; body: unknown }>;
  /** POST /v2/practice { ids } — repite esos picks como alertas de práctica en Telegram (como `/practicar <id>`). */
  practice?: (ids: string[]) => Promise<void>;
  /** POST /v2/telegram/replay { hours? } — relee de Telegram los mensajes de hoy (o de las últimas `hours`) y los repite como práctica (`/reenviar`). */
  replay?: (sinceIso: string, ids?: string[]) => Promise<void>;
  /**
   * POST /v2/telegram/simulate { text, channel? } — mete ese texto por el flujo REAL (clasifica, interpreta,
   * decide, arma el cupón) como si lo hubiera mandado un canal: tarjeta y botones reales en Telegram, 2FA real,
   * clic real si QB_ALLOW_PLACEMENT=1. Solo para pruebas — el canal queda fijo en "Prueba manual (CLI)" (o el
   * que se pase) para no mezclarse con las estadísticas de canales reales. Necesita `qb run` (Telegram + decisión
   * wired); ausente bajo `qb serve`.
   */
  simulateTip?: (text: string, channel?: string) => Promise<{ status: string }>;
  /** GET /v2/telegram/botchat?limit=N — SOLO LECTURA: los últimos mensajes del chat con el bot (lo que de verdad llegó), para auditar dobles. */
  botChat?: (limit: number) => Promise<unknown>;
  /** GET /v2/telegram/sessions — equipos con tu cuenta de Telegram abierta · POST /v2/telegram/sessions/end { hash } — cierra uno (nunca este). */
  tgSessions?: { list(): Promise<unknown>; end(hash: string): Promise<void> };
}

const TICKET_UI_PATH = fileURLToPath(new URL('./ticket-ui.html', import.meta.url));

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
 *   POST /v2/bets/prepare   Bet v2 (single | parlay) or BetRequest v1 → BetResult
 *   POST /v2/betslip/release  release the betslip held by a READY bet
 *   POST /v2/bets/prepare?dryRun=1  resolve and price only (the betslip is never touched)
 *   GET  /v2/events?sport=soccer    upcoming events of the warm index (teams, start, league) — lets `bet` run next to the service
 *   POST /v2/ticket/prepare  { type, lines, stake?, casa? }  free-text selections → resolved/armed ticket (see docs/COMANDOS.md §5)
 *   GET  /                          minimalist local web UI for POST /v2/ticket/prepare (same origin, no build step)
 *   POST /v2/telegram/simulate { text, channel? }  feeds text through the real channel-pick pipeline (`qb telegram simulate`)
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
      if (req.method === 'POST' && url.pathname === '/v2/bets/prepare') {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return send(res, 400, { error: 'invalid JSON', message: e instanceof Error ? e.message : String(e) });
        }
        const hold = url.searchParams.get('hold') === '1';
        const dryRun = url.searchParams.get('dryRun') === '1';
        const result = await (dryRun ? engine.prepareBet(body, { dryRun: true }) : opts.prepare ? opts.prepare(body, { hold }) : engine.prepareBet(body, { hold }));
        return send(res, result.error?.code === 'INVALID_REQUEST' ? 400 : 200, result);
      }
      if (req.method === 'GET' && url.pathname === '/v2/events') {
        const sport = (url.searchParams.get('sport') ?? 'soccer') as keyof typeof SPORT_IDS;
        if (!(sport in SPORT_IDS)) return send(res, 400, { error: 'unknown sport' });
        return send(res, 200, { events: engine.index.bySport(SPORT_IDS[sport]).map((e) => ({ id: e.id, name: e.name, home: { name: e.home.name }, away: { name: e.away.name }, startMs: e.startMs, champName: e.champName, isLive: e.isLive, flags: e.flags })) });
      }
      if (req.method === 'POST' && url.pathname === '/v2/ticket/prepare') {
        if (!opts.prepareTicket) return send(res, 501, { error: 'not implemented' });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return send(res, 400, { error: 'invalid JSON', message: e instanceof Error ? e.message : String(e) });
        }
        const result = await opts.prepareTicket(body);
        return send(res, result.httpStatus, result.body);
      }
      if (req.method === 'GET' && url.pathname === '/') {
        try {
          const html = await readFile(TICKET_UI_PATH, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) });
          res.end(html);
        } catch (e) {
          send(res, 500, { error: 'no se pudo leer la página', message: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v2/practice' && opts.practice) {
        let body: { ids?: unknown } = {};
        try { body = JSON.parse(await readBody(req)) as { ids?: unknown }; } catch { /* cuerpo inválido */ }
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string' && /^tg\d+-\d+(-\d+)?$/.test(x)) : [];
        if (!ids.length) return send(res, 400, { error: '"ids": al menos un id de pick (tg…-…)' });
        void opts.practice(ids);
        return send(res, 202, { ok: true, ids });
      }
      if (req.method === 'POST' && url.pathname === '/v2/telegram/replay') {
        if (!opts.replay) return send(res, 501, { error: 'necesita `qb run` con Telegram' });
        let body: { hours?: unknown; ids?: unknown } = {};
        try { body = JSON.parse(await readBody(req)) as typeof body; } catch { /* sin cuerpo: todo lo de hoy */ }
        const hours = typeof body.hours === 'number' && body.hours > 0 ? body.hours : undefined;
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string' && /^(pr-)?tg\d+-\d+/.test(x)) : undefined;
        const since = hours ? new Date(Date.now() - hours * 3_600_000) : new Date(new Date().setHours(0, 0, 0, 0));
        void opts.replay(since.toISOString(), ids?.length ? ids : undefined);
        return send(res, 202, { ok: true, since: since.toISOString(), ...(ids?.length ? { ids } : {}) });
      }
      if (url.pathname === '/v2/telegram/sessions' && req.method === 'GET') {
        if (!opts.tgSessions) return send(res, 501, { error: 'necesita `qb run` con Telegram' });
        return send(res, 200, await opts.tgSessions.list());
      }
      if (url.pathname === '/v2/telegram/sessions/end' && req.method === 'POST') {
        if (!opts.tgSessions) return send(res, 501, { error: 'necesita `qb run` con Telegram' });
        let body: { hash?: unknown } = {};
        try { body = JSON.parse(await readBody(req)) as typeof body; } catch { /* cuerpo inválido */ }
        if (typeof body.hash !== 'string' || !/^-?\d+$/.test(body.hash)) return send(res, 400, { error: '"hash": el de la sesión a cerrar (GET /v2/telegram/sessions)' });
        try { await opts.tgSessions.end(body.hash); return send(res, 200, { ok: true }); } catch (e) { return send(res, 409, { error: e instanceof Error ? e.message : String(e) }); }
      }
      if (req.method === 'GET' && url.pathname === '/v2/telegram/botchat') {
        if (!opts.botChat) return send(res, 501, { error: 'necesita `qb run` con Telegram' });
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100);
        return send(res, 200, await opts.botChat(limit));
      }
      if (req.method === 'POST' && url.pathname === '/v2/telegram/simulate') {
        if (!opts.simulateTip) return send(res, 501, { error: 'necesita `qb run` (Telegram + decisión), no `qb serve`' });
        let body: { text?: unknown; channel?: unknown } = {};
        try { body = JSON.parse(await readBody(req)) as typeof body; } catch { /* cuerpo inválido */ }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(res, 400, { error: '"text": el pick a interpretar, como lo escribiría un canal' });
        const channel = typeof body.channel === 'string' && body.channel.trim() ? body.channel.trim() : undefined;
        return send(res, 200, await opts.simulateTip(text, channel));
      }
      if (req.method === 'POST' && url.pathname === '/v2/betslip/release') return send(res, 200, { released: engine.releaseSlip('RELEASED') });
      if (req.method === 'GET' && url.pathname === '/v2/status' && opts.status) return send(res, 200, await opts.status());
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
