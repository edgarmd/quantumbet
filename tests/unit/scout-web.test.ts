import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { startScoutServer } from '../../src/service/scout-server.js';
import { ScoutWeb, type WebDriver } from '../../src/service/scout-web.js';
import { silentLogger } from '../../src/observability/logger.js';

function fakeDriver(responses: Record<string, { status: number; text: string }>, calls: string[] = [], homeStatus = 200): () => WebDriver {
  return () => ({
    goto: async (url) => { calls.push(`goto ${url}`); return { status: homeStatus }; },
    fetchText: async (url) => { calls.push(`fetch ${url}`); return responses[url] ?? { status: 404, text: '{"error":{"code":404}}' }; },
  });
}
const web = (r: Record<string, { status: number; text: string }>, calls: string[] = [], homeStatus = 200) => new ScoutWeb(fakeDriver(r, calls, homeStatus), silentLogger, { minGapMs: 0 });

describe('ScoutWeb · lista blanca', () => {
  it('solo deja pasar rutas de lectura de SofaScore y FotMob', () => {
    for (const [site, p] of [
      ['sofascore', '/api/v1/search/all?q=Necaxa'],
      ['sofascore', '/api/v1/team/1944/events/last/0'],
      ['sofascore', '/api/v1/team/1944/unique-tournament/11621/season/96191/top-players/overall'],
      ['sofascore', '/api/v1/event/16317982/statistics'],
      ['sofascore', '/api/v1/event/16317982/lineups'],
      ['sofascore', '/api/v1/event/UNsZN/h2h/events'],
      ['sofascore', '/api/v1/player/895591/unique-tournament/11621/season/96191/statistics/overall'],
      ['sofascore', '/api/v1/unique-tournament/11621/scheduled-events/2026-10-16'],
      ['fotmob', '/api/data/matches?date=20261018&timezone=America/Mexico_City'],
      ['fotmob', '/api/data/matchDetails?matchId=5765939'],
    ] as const) expect(ScoutWeb.allowed(site, p), `${site} ${p}`).toBe(true);
    for (const [site, p] of [
      ['sofascore', '/api/v1/user/account'], ['sofascore', '/api/v1/player/1/transfers'], ['sofascore', '/api/v1/event/1/../../admin'], ['sofascore', 'api/v1/team/1'],
      ['sofascore', '/api/v1/team/abc'], ['sofascore', '/api/v1/search/all?q='], ['fotmob', '/api/auth/login'], ['fotmob', '/api/data/matchDetails?matchId=1&x=2'],
      ['otro', '/api/v1/team/1'], ['sofascore', 'https://evil.example/api/v1/team/1'],
    ] as const) expect(ScoutWeb.allowed(site, p), `${site} ${p}`).toBe(false);
  });

  it('rechaza una ruta no permitida sin tocar el navegador', async () => {
    const calls: string[] = [];
    await expect(web({}, calls).get('sofascore', '/api/v1/user/account')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(calls).toEqual([]);
  });
});

describe('ScoutWeb · lectura', () => {
  it('calienta el sitio una vez, devuelve JSON y 404 como dato normal (no como error)', async () => {
    const calls: string[] = [];
    const w = web({ 'https://www.sofascore.com/api/v1/team/1944': { status: 200, text: '{"team":{"id":1944}}' } }, calls);
    expect(await w.get('sofascore', '/api/v1/team/1944')).toMatchObject({ status: 200, json: { team: { id: 1944 } } });
    expect(await w.get('sofascore', '/api/v1/event/9/lineups')).toMatchObject({ status: 404, json: null });
    expect(calls.filter((c) => c.startsWith('goto'))).toEqual(['goto https://www.sofascore.com/football']);
  });

  it('guarda en caché las respuestas 200 (no repite la petición) pero no los 404', async () => {
    const calls: string[] = [];
    const w = web({ 'https://www.fotmob.com/api/data/teams?id=7': { status: 200, text: '{"a":1}' } }, calls);
    await w.get('fotmob', '/api/data/teams?id=7');
    expect(await w.get('fotmob', '/api/data/teams?id=7')).toMatchObject({ cached: true });
    await w.get('fotmob', '/api/data/matchDetails?matchId=1');
    await w.get('fotmob', '/api/data/matchDetails?matchId=1');
    expect(calls.filter((c) => c.startsWith('fetch')).length).toBe(3);
  });

  it('un 403 al abrir el sitio o en una petición es ACCESS_BLOCKED (no se reintenta)', async () => {
    await expect(web({}, [], 403).get('sofascore', '/api/v1/team/1')).rejects.toMatchObject({ code: 'ACCESS_BLOCKED' });
    await expect(web({ 'https://www.fotmob.com/api/data/teams?id=7': { status: 403, text: '' } }).get('fotmob', '/api/data/teams?id=7')).rejects.toMatchObject({ code: 'ACCESS_BLOCKED' });
  });

  it('atiende de una en una por sitio', async () => {
    let running = 0, max = 0;
    const slow: () => WebDriver = () => ({
      goto: async () => ({ status: 200 }),
      fetchText: async () => { running++; max = Math.max(max, running); await new Promise((r) => setTimeout(r, 15)); running--; return { status: 200, text: '{}' }; },
    });
    const w = new ScoutWeb(slow, silentLogger, { minGapMs: 0 });
    await Promise.all([1, 2, 3, 4].map((i) => w.get('sofascore', `/api/v1/team/${i}`)));
    expect(max).toBe(1);
  });
});

describe('GET /scout/web', () => {
  const start = async (w?: ScoutWeb) => {
    const server = await startScoutServer({ novibet: {} as never, altenar: {} as never, log: silentLogger, web: w }, { host: '127.0.0.1', port: 0 });
    const port = (server.address() as { port: number }).port;
    const get = (path: string, method = 'GET') => new Promise<{ status: number; body: any }>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, path, method }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(b) })); });
      req.end();
    });
    return { server, get };
  };

  it('devuelve lo leído, rechaza rutas fuera de la lista y solo acepta GET', async () => {
    const { server, get } = await start(web({ 'https://www.sofascore.com/api/v1/team/1944': { status: 200, text: '{"team":{"id":1944}}' } }));
    try {
      expect(await get('/scout/web?site=sofascore&path=' + encodeURIComponent('/api/v1/team/1944'))).toMatchObject({ status: 200, body: { status: 200, json: { team: { id: 1944 } } } });
      expect((await get('/scout/web?site=sofascore&path=' + encodeURIComponent('/api/v1/user/me'))).status).toBe(400);
      expect((await get('/scout/web?site=sofascore&path=' + encodeURIComponent('/api/v1/team/1944'), 'POST')).status).toBe(405);
    } finally { server.close(); }
  });

  it('sin lector web configurado responde 503 claro', async () => {
    const { server, get } = await start(undefined);
    try { expect(await get('/scout/web?site=fotmob&path=x')).toMatchObject({ status: 503, body: { error: 'WEB_DISABLED' } }); } finally { server.close(); }
  });
});
