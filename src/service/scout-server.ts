/**
 * Límite HTTP de **solo lectura** para FKG Scout (proyecto Python aparte). A propósito no importa
 * nada del motor de apuestas (`engine/`, `betslip/`, ningún `BookEngine.prepareBet`): este archivo
 * físicamente no puede colocar una apuesta porque no tiene cómo. Ver docs/novibet.md §7 y
 * docs/casas-de-apuestas.md para el porqué de cada decisión.
 *
 * Rutas:
 *   GET /scout/health
 *   GET /scout/novibet/partidos?dia=0            (0=hoy, 1=mañana, 2=pasado, ...)
 *   GET /scout/novibet/principales               («Partidos Populares de Fútbol» + «Competiciones populares» de Novibet)
 *   GET /scout/novibet/mercados?eventId=123[&alias=CORNERS]   (sin alias: todas las categorías fusionadas)
 *   GET /scout/playdoit/partidos?dias=2           (respaldo; próximos N días, todas las ligas)
 *   GET /scout/playdoit/mercados?eventId=123
 *   GET /scout/web?site=sofascore|fotmob&path=/api/...   (Fase 4: estadísticas; lista blanca en scout-web.ts)
 */
import http from 'node:http';
import { AltenarClient } from '../altenar/client.js';
import { SPORT_IDS } from '../altenar/enums.js';
import type { AListResponse } from '../altenar/types.js';
import { eventMarkets, eventMarketsAll, listMatches, listPopularMatches, MARKET_FILTER_ALIASES, popularCompetitions, type MarketFilterAlias } from '../books/novibet/feed.js';
import type { NovibetSession } from '../books/novibet/session.js';
import type { ScoutWeb } from './scout-web.js';
import type { Logger } from '../observability/logger.js';

export interface ScoutServerOptions {
  host: string;
  port: number;
  token?: string;
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

function errBody(e: unknown) {
  const code = (e as { code?: string })?.code;
  return { error: code ?? 'INTERNAL', message: e instanceof Error ? e.message : String(e) };
}

async function playdoitUpcoming(client: AltenarClient, days: number) {
  const soccer = SPORT_IDS.soccer;
  const first = await client.upcoming(soccer, 100, 1);
  const pageCount = Math.min(10, first.pageCount ?? 1);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pageCount - 1) }, (_, i) => client.upcoming(soccer, 100, i + 2)));
  const pages: AListResponse[] = [first, ...rest];
  const cutoff = Date.now() + days * 86_400_000;
  const champs = new Map<number, string>();
  const cats = new Map<number, string>();
  const comps = new Map<number, string>();
  for (const p of pages) {
    for (const c of p.champs ?? []) champs.set(c.id, c.name);
    for (const c of p.categories ?? []) cats.set(c.id, c.name);
    for (const c of p.competitors ?? []) comps.set(c.id, c.name);
  }
  const seen = new Map<number, unknown>();
  for (const p of pages) {
    for (const e of p.events) {
      if (seen.has(e.id) || (e.competitorIds?.length ?? 0) < 2) continue;
      if (Date.parse(e.startDate) > cutoff) continue;
      if ('liveTime' in e && e.liveTime) continue;
      const [homeId, awayId] = e.competitorIds;
      seen.set(e.id, {
        eventId: e.id,
        home: comps.get(homeId!) ?? '',
        away: comps.get(awayId!) ?? '',
        league: champs.get(e.champId) ?? '',
        category: cats.get(e.catId) ?? '',
        startDateTimeUtc: e.startDate,
        numMarkets: e.mc ?? 0,
      });
    }
  }
  return [...seen.values()];
}

async function playdoitMarkets(client: AltenarClient, eventId: number) {
  const d = await client.eventDetails(eventId);
  const oddsById = new Map(d.odds.map((o) => [o.id, o]));
  const flat = (ids: Array<number | number[]>): number[] => ids.flat();
  const markets = [...d.markets, ...d.childMarkets].map((m) => ({
    marketId: m.id,
    typeId: m.typeId,
    name: m.childName ? `${m.name} — ${m.childName}` : m.name,
    line: m.sv,
    selections: flat(m.desktopOddIds)
      .map((id) => oddsById.get(id))
      .filter((o): o is NonNullable<typeof o> => !!o)
      .map((o) => ({ typeId: o.typeId, name: o.name, price: o.price })),
  }));
  return { home: d.competitors[0]?.name, away: d.competitors[1]?.name, league: d.champ?.name, startDateTimeUtc: d.startDate, markets };
}

export function startScoutServer(deps: { novibet: NovibetSession; altenar: AltenarClient; log: Logger; web?: ScoutWeb }, opts: ScoutServerOptions): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    try {
      if (opts.token && req.headers.authorization !== `Bearer ${opts.token}`) return send(res, 401, { error: 'unauthorized' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed — este límite es solo lectura' });

      if (url.pathname === '/scout/health') {
        return send(res, 200, { novibet: { open: deps.novibet.isOpen, blocked: deps.novibet.blocked }, ok: true });
      }

      if (url.pathname === '/scout/novibet/partidos') {
        const dia = Number(url.searchParams.get('dia') ?? '0');
        const matches = await listMatches(deps.novibet, dia);
        return send(res, 200, { dia, count: matches.length, matches });
      }

      if (url.pathname === '/scout/novibet/principales') {
        const partidos = await listPopularMatches(deps.novibet);
        const competiciones = await popularCompetitions(deps.novibet);
        return send(res, 200, { count: partidos.length, matches: partidos, competiciones });
      }

      if (url.pathname === '/scout/novibet/mercados') {
        const eventId = Number(url.searchParams.get('eventId'));
        if (!eventId) return send(res, 400, { error: 'falta eventId' });
        const aliasParam = url.searchParams.get('alias');
        if (aliasParam) {
          if (!(MARKET_FILTER_ALIASES as readonly string[]).includes(aliasParam)) return send(res, 400, { error: `alias desconocido: ${aliasParam}`, aliases: MARKET_FILTER_ALIASES });
          const r = await eventMarkets(deps.novibet, eventId, aliasParam as MarketFilterAlias);
          return send(res, 200, { eventId, alias: aliasParam, ...r });
        }
        const r = await eventMarketsAll(deps.novibet, eventId);
        return send(res, 200, { eventId, aliases: MARKET_FILTER_ALIASES, ...r });
      }

      if (url.pathname === '/scout/web') {
        if (!deps.web) return send(res, 503, { error: 'WEB_DISABLED', message: 'el lector web de estadísticas no está activado en este servidor' });
        const site = url.searchParams.get('site') ?? '';
        const path = url.searchParams.get('path') ?? '';
        try {
          return send(res, 200, await deps.web.get(site, path));
        } catch (e) {
          const code = (e as { code?: string })?.code;
          return send(res, code === 'INVALID_REQUEST' ? 400 : 502, errBody(e));
        }
      }

      if (url.pathname === '/scout/playdoit/partidos') {
        const dias = Number(url.searchParams.get('dias') ?? '2');
        const matches = await playdoitUpcoming(deps.altenar, dias);
        return send(res, 200, { dias, count: matches.length, matches });
      }

      if (url.pathname === '/scout/playdoit/mercados') {
        const eventId = Number(url.searchParams.get('eventId'));
        if (!eventId) return send(res, 400, { error: 'falta eventId' });
        const r = await playdoitMarkets(deps.altenar, eventId);
        return send(res, 200, { eventId, ...r });
      }

      return send(res, 404, { error: 'not found' });
    } catch (e) {
      deps.log.error('scout-server error', { err: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack?.split('\n')[1]?.trim() : undefined });
      return send(res, 502, errBody(e));
    }
  });
  return new Promise((resolve) => server.listen(opts.port, opts.host, () => resolve(server)));
}
