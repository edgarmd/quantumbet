/**
 * Lector web de SOLO LECTURA para FKG Scout (Fase 4, estadísticas): pide JSON a unos pocos sitios públicos de datos de
 * fútbol (SofaScore, FotMob) desde un navegador real. Ninguno de los dos deja pasar a un cliente HTTP suelto (403) pero sí
 * a su propia web, así que la petición sale como `fetch` del mismo origen dentro de una pestaña ya cargada del sitio.
 *
 * Seguridad por diseño: solo GET, solo estos dos orígenes y SOLO las rutas de la lista blanca de abajo (nada de cuentas,
 * sesiones ni escrituras). La pestaña vive en el mismo contexto que la sesión de Novibet, cuya guarda ya aborta todo
 * método que no sea GET. Elegido tras medirlo (docs/jornada.md §12): SofaScore da las cifras por partido y el xG, FotMob el
 * contexto (clima, bajas con motivo, alineación, árbitro).
 */
import type { Page } from 'playwright';
import { EngineError } from '../engine/errors.js';
import type { Logger } from '../observability/logger.js';

export interface WebSite {
  origin: string;
  /** Página con la que se "calienta" la pestaña (cookies/desafío del sitio) antes del primer fetch. */
  home: string;
  /** Rutas permitidas (path + query). Todo lo demás se rechaza. */
  allow: RegExp[];
}

export const WEB_SITES: Record<string, WebSite> = {
  sofascore: {
    origin: 'https://www.sofascore.com',
    home: '/football',
    allow: [
      /^\/api\/v1\/search\/(all|teams)\?q=[^&]{2,80}(&page=\d{1,2})?$/,
      /^\/api\/v1\/team\/\d+$/,
      /^\/api\/v1\/team\/\d+\/events\/(last|next)\/\d{1,2}$/,
      /^\/api\/v1\/team\/\d+\/unique-tournament\/\d+\/season\/\d+\/(top-players|statistics)\/overall$/,
      /^\/api\/v1\/player\/\d+\/unique-tournament\/\d+\/season\/\d+\/statistics\/overall$/,
      /^\/api\/v1\/event\/\d+$/,
      /^\/api\/v1\/event\/\d+\/(statistics|lineups|h2h|pregame-form)$/,
      /^\/api\/v1\/event\/[A-Za-z0-9]{3,12}\/h2h\/events$/,
      /^\/api\/v1\/unique-tournament\/\d+\/scheduled-events\/\d{4}-\d{2}-\d{2}$/,
    ],
  },
  fotmob: {
    origin: 'https://www.fotmob.com',
    home: '/',
    allow: [/^\/api\/data\/matches\?date=\d{8}(&timezone=[A-Za-z_\/]{3,40})?$/, /^\/api\/data\/matchDetails\?matchId=\d+$/, /^\/api\/data\/teams\?id=\d+$/],
  },
};

/** Lo único que hace falta de un navegador: cargar una página y hacer un fetch de mismo origen. */
export interface WebDriver {
  goto(url: string): Promise<{ status: number }>;
  fetchText(url: string, timeoutMs: number): Promise<{ status: number; text: string }>;
}

/** Implementación con una pestaña de Playwright (la comparte el contexto de la sesión de Novibet). */
export function playwrightDriver(open: () => Promise<Page>): () => WebDriver {
  return () => {
    let page: Page | undefined;
    const get = async () => {
      if (!page || page.isClosed()) page = await open();
      return page;
    };
    return {
      async goto(url) {
        const p = await get();
        const res = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        await p.waitForTimeout(3500);
        return { status: res?.status() ?? 0 };
      },
      async fetchText(url, timeoutMs) {
        const p = await get();
        return p.evaluate(
          async ([u, t]) => {
            const ctrl = new AbortController();
            const id = setTimeout(() => ctrl.abort(), t as number);
            try {
              const r = await fetch(u as string, { credentials: 'include', signal: ctrl.signal });
              return { status: r.status, text: await r.text() };
            } finally {
              clearTimeout(id);
            }
          },
          [url, timeoutMs] as const,
        );
      },
    };
  };
}

export interface WebResult {
  site: string;
  path: string;
  /** Estado HTTP del sitio (404 = ese dato no existe para ese partido: es normal, no un error). */
  status: number;
  json: unknown | null;
  cached?: boolean;
}

export interface ScoutWebOptions {
  /** Pausa mínima entre peticiones al mismo sitio (cortesía), ms. */
  minGapMs?: number;
  cacheTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export class ScoutWeb {
  private readonly drivers = new Map<string, WebDriver>();
  private readonly warmed = new Set<string>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly lastAt = new Map<string, number>();
  private readonly cache = new Map<string, { at: number; result: WebResult }>();
  private readonly o: Required<ScoutWebOptions>;

  constructor(private readonly makeDriver: () => WebDriver, private readonly log: Logger, opts: ScoutWebOptions = {}) {
    this.o = { minGapMs: opts.minGapMs ?? 150, cacheTtlMs: opts.cacheTtlMs ?? 5 * 60_000, timeoutMs: opts.timeoutMs ?? 15_000, now: opts.now ?? Date.now };
  }

  /** ¿Se permite esta ruta? (también la usan las pruebas). */
  static allowed(site: string, pathAndQuery: string): boolean {
    const s = WEB_SITES[site];
    return !!s && pathAndQuery.startsWith('/') && !pathAndQuery.includes('..') && s.allow.some((re) => re.test(pathAndQuery));
  }

  get(site: string, pathAndQuery: string): Promise<WebResult> {
    if (!ScoutWeb.allowed(site, pathAndQuery)) {
      return Promise.reject(new EngineError('INVALID_REQUEST', `ruta no permitida para ${site}: ${pathAndQuery} (este lector es de solo lectura y con lista blanca)`, { retryable: false }));
    }
    const key = `${site}${pathAndQuery}`;
    const hit = this.cache.get(key);
    if (hit && this.o.now() - hit.at < this.o.cacheTtlMs) return Promise.resolve({ ...hit.result, cached: true });
    // una petición a la vez por sitio
    const run = (this.queues.get(site) ?? Promise.resolve()).then(() => this.fetchNow(site, pathAndQuery, key), () => this.fetchNow(site, pathAndQuery, key));
    this.queues.set(site, run.catch(() => undefined));
    return run;
  }

  private async fetchNow(site: string, pathAndQuery: string, key: string): Promise<WebResult> {
    const s = WEB_SITES[site]!;
    let driver = this.drivers.get(site);
    if (!driver) {
      driver = this.makeDriver();
      this.drivers.set(site, driver);
    }
    if (!this.warmed.has(site)) {
      const res = await driver.goto(`${s.origin}${s.home}`);
      if (res.status === 403) {
        this.drivers.delete(site);
        throw new EngineError('ACCESS_BLOCKED', `${site} respondió 403 (anti-bot): no se pudo abrir`, { retryable: false });
      }
      this.warmed.add(site);
    }
    let last: unknown;
    for (let i = 0; i < 3; i++) {
      const wait = this.o.minGapMs - (this.o.now() - (this.lastAt.get(site) ?? 0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastAt.set(site, this.o.now());
      try {
        const r = await driver.fetchText(`${s.origin}${pathAndQuery}`, this.o.timeoutMs);
        if (r.status === 403) throw new EngineError('ACCESS_BLOCKED', `${site} 403 en ${pathAndQuery}`, { retryable: false });
        let json: unknown | null = null;
        if (r.status === 200) {
          try {
            json = JSON.parse(r.text);
          } catch {
            throw new EngineError('NETWORK_ERROR', `${site}: respuesta no-JSON en ${pathAndQuery}`);
          }
        }
        const result: WebResult = { site, path: pathAndQuery, status: r.status, json };
        if (r.status === 200) this.cache.set(key, { at: this.o.now(), result });
        return result;
      } catch (e) {
        last = e;
        if (e instanceof EngineError && !e.retryable) throw e;
        this.log.warn(`[scout-web] ${site} ${pathAndQuery} intento ${i + 1}: ${e instanceof Error ? e.message : e}`);
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    throw last instanceof EngineError ? last : new EngineError('NETWORK_ERROR', `${site}: no se pudo leer ${pathAndQuery}: ${last instanceof Error ? last.message : last}`);
  }
}
