/**
 * Sesión de solo lectura contra Novibet. Cloudflare exige un navegador real (perfil real de Brave del
 * usuario, no un perfil limpio de Playwright — ver docs/novibet.md §2) y una petición same-origin
 * (`page.evaluate(() => fetch(...))`, cookies automáticas) en vez de un cliente HTTP aparte.
 *
 * Confirmado en vivo 2026-10-16 (docs/novibet.md §7): NO hace falta sesión de cuenta — la cookie de
 * Cloudflare basta (`isAuthenticated: false` en toda la investigación). Aun así esto es una sesión de
 * navegador real sobre el perfil del usuario: deny-by-default para todo método no-GET, a cualquier
 * host, exactamente igual que el patrón ya usado por Playdoit/Ivibet. Nunca llama nada de cupón/cuenta.
 */
import { chromium, type BrowserContext, type Page } from 'playwright';
import { EngineError } from '../../engine/errors.js';
import { profileHolderPid } from './profile.js';
import type { Logger } from '../../observability/logger.js';

export interface NovibetSessionOptions {
  profileDir?: string;
  browserExecutable?: string;
  headless?: boolean;
  /** User-agent en modo headless (el de Chrome sin cabeza trae «HeadlessChrome» y Cloudflare lo reta con 403). */
  userAgent?: string;
  /** Pausa mínima entre peticiones same-origin (cortesía / anti rate-limit), ms. */
  minRequestGapMs?: number;
  timeoutMs?: number;
}

const DEFAULT_PROFILE = `${process.env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`;
const DEFAULT_EXE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const BASE_URL = 'https://www.novibet.mx';
/** Comprobado 2026-10-16: con este UA (sin «Headless») un perfil propio pasa Cloudflare SIN ventana; con el UA por omisión da 403. */
const HEADLESS_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

/** Nunca permitidos: colocación de cupón, cuenta, depósito — igual espíritu que FORBIDDEN_ENDPOINT_PATTERNS de Altenar. */
const FORBIDDEN_NOVIBET_PATHS = [/\/spt\/betslips\//i, /\/account(-api)?\//i, /\/payments?\//i, /\/deposit/i, /\/withdraw/i];

export class NovibetSession {
  private context?: BrowserContext;
  private page?: Page;
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  blocked = 0;

  constructor(private readonly opts: NovibetSessionOptions = {}, private readonly log: Logger) {}

  private get profileDir(): string {
    return this.opts.profileDir ?? process.env.QB_NOVIBET_BRAVE_PROFILE_DIR ?? DEFAULT_PROFILE;
  }
  private get executable(): string {
    return this.opts.browserExecutable ?? process.env.QB_NOVIBET_BRAVE_EXECUTABLE ?? DEFAULT_EXE;
  }

  private assertProfileFree(): void {
    const holder = profileHolderPid(this.profileDir);
    if (holder) {
      throw new EngineError('ACCESS_BLOCKED', `Brave está abierto (perfil ${this.profileDir}, pid ${holder}) — ciérralo por completo antes de iniciar la sesión de Novibet`, { retryable: false });
    }
  }

  async start(): Promise<void> {
    if (this.page && !this.page.isClosed()) return;
    this.assertProfileFree();
    const headless = this.opts.headless ?? false;
    this.context = await chromium.launchPersistentContext(this.profileDir, {
      headless,
      executablePath: this.executable,
      viewport: { width: 1440, height: 900 },
      locale: 'es-MX',
      timezoneId: 'America/Mexico_City',
      ...(headless ? { userAgent: this.opts.userAgent ?? process.env.QB_NOVIBET_USER_AGENT ?? HEADLESS_UA, args: ['--headless=new', '--disable-blink-features=AutomationControlled'] } : {}),
    });
    await this.context.route('**/*', (route) => {
      const req = route.request();
      const method = req.method();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.continue();
      // deny-by-default: cualquier método no-GET, a cualquier host, queda bloqueado (nunca solo Novibet)
      const url = new URL(req.url());
      // excepción: la comprobación anti-bots de Cloudflare (/cdn-cgi/challenge-platform/) no toca la cuenta ni el cupón; bloquearla
      // cada minuto arriesga que Cloudflare acabe cerrando la sesión con un 403
      if (/(^|\.)novibet\.mx$/i.test(url.hostname) && url.pathname.startsWith('/cdn-cgi/challenge-platform/')) return route.continue();
      this.blocked++;
      this.log.warn('BLOCKED (novibet session, deny-by-default)', { method, url: `${url.origin}${url.pathname}` });
      return route.abort('blockedbyclient');
    });
    // si el arranque falla, se cierra el navegador: antes quedaba abierto y huérfano (perfil scout al 100 % de CPU 31 h, 2026-11-08)
    try {
      this.page = this.context.pages()[0] ?? (await this.context.newPage());
      const res = await this.page.goto(`${BASE_URL}/apuestas-deportivas`, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch((e) => {
        throw new EngineError('PAGE_NOT_READY', `navegación a Novibet falló: ${e instanceof Error ? e.message : e}`);
      });
      if (res && res.status() === 403) throw new EngineError('ACCESS_BLOCKED', 'Novibet respondió 403 (Cloudflare) — intenta abrir el sitio manualmente primero', { retryable: false });
      await this.page.waitForTimeout(2500);
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  async stop(): Promise<void> {
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.page = undefined;
  }

  /**
   * Otra pestaña del MISMO contexto (hereda la guarda que aborta todo método que no sea GET). La usa el lector web de FKG
   * Scout para consultar sitios públicos de estadísticas sin abrir otro navegador.
   */
  async openPage(): Promise<Page> {
    if (!this.context) await this.start();
    return this.context!.newPage();
  }

  get isOpen(): boolean {
    return !!this.page && !this.page.isClosed();
  }

  /** GET same-origin, serializado (una petición a la vez) con una pausa mínima de cortesía. */
  async fetchJson<T>(pathAndQuery: string, opts: { retries?: number } = {}): Promise<T> {
    if (FORBIDDEN_NOVIBET_PATHS.some((p) => p.test(pathAndQuery))) {
      throw new EngineError('INVALID_REQUEST', `ruta prohibida para FKG Scout (solo lectura): ${pathAndQuery}`, { retryable: false });
    }
    const run = async (): Promise<T> => {
      if (!this.isOpen) await this.start();
      const page = this.page!;
      const gap = this.opts.minRequestGapMs ?? 250;
      const wait = gap - (Date.now() - this.lastRequestAt);
      if (wait > 0) await page.waitForTimeout(wait);
      this.lastRequestAt = Date.now();
      const url = `${BASE_URL}${pathAndQuery}`;
      const timeoutMs = this.opts.timeoutMs ?? 8000;
      const result = await page.evaluate(
        async ([u, t]) => {
          const ctrl = new AbortController();
          const id = setTimeout(() => ctrl.abort(), t as number);
          try {
            const r = await fetch(u as string, { credentials: 'include', signal: ctrl.signal });
            const text = await r.text();
            return { status: r.status, text };
          } finally {
            clearTimeout(id);
          }
        },
        [url, timeoutMs] as const,
      );
      if (result.status === 403) throw new EngineError('ACCESS_BLOCKED', `Novibet 403: ${pathAndQuery}`, { retryable: false });
      if (result.status >= 400) throw new EngineError('NETWORK_ERROR', `Novibet HTTP ${result.status}: ${pathAndQuery}`, { details: { body: result.text.slice(0, 300) } });
      try {
        return JSON.parse(result.text) as T;
      } catch (e) {
        throw new EngineError('NETWORK_ERROR', `respuesta no-JSON de Novibet: ${pathAndQuery}`, { cause: e });
      }
    };
    const retries = opts.retries ?? 2;
    const chained = this.queue.then(async () => {
      let lastErr: unknown;
      for (let i = 0; i <= retries; i++) {
        try {
          return await run();
        } catch (e) {
          lastErr = e;
          if (e instanceof EngineError && !e.retryable) throw e;
          if (i < retries) await new Promise((r) => setTimeout(r, 300 * (i + 1)));
        }
      }
      throw lastErr;
    });
    this.queue = chained.catch(() => undefined); // una falla no debe atorar la cola para la siguiente petición
    return chained as Promise<T>;
  }
}
