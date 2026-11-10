/**
 * Un solo equipo con QuantumBet a la vez: «el último que enciendes manda y el otro se apaga solo».
 *
 * 2026-11-09/10: la otra Mac seguía con el servicio prendido y cada foto y cada tarjeta llegaban DOBLES (y su sesión de Playdoit
 * con la misma cuenta). El mando se anota en la descripción corta del bot (`setMyShortDescription`, visible en su perfil:
 * «QuantumBet activo en <equipo> · desde <hora>»), que ambos equipos pueden leer sin servidor propio.
 *
 *  - Encender a mano (`tools/service.sh start|restart|install`, que deja `data/.tomar-mando`, o `qb run` en una terminal) → toma el
 *    mando: escribe su nombre.
 *  - Arranque automático de launchd (reinicio tras un fallo, encender la Mac) → solo sigue si el mando es suyo o está libre; si lo
 *    tiene otro equipo, se queda apagado.
 *  - Cada minuto se lee el mando: si ahora es de otro equipo, este avisa por el bot y apaga SOLO su servicio de QuantumBet
 *    (`launchctl bootout`, para que launchd no lo vuelva a levantar). Nada más de la Mac se toca.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { Logger } from '../observability/logger.js';

export const SERVICE_LABEL = 'com.quantumbet.run';
/** Lo deja `tools/service.sh` al encender a mano: este arranque toma el mando. */
export const TAKE_OVER_FILE = '.tomar-mando';

export const hostLabel = (): string => os.hostname().replace(/\.local$/i, '').slice(0, 40) || 'Mac';

const stamp = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'America/Mexico_City' });

export function claimText(host: string, since: Date): string {
  return `QuantumBet activo en ${host} · desde ${stamp(since)}`.slice(0, 120);
}

export function parseClaim(s: string | undefined): { host: string; since: string } | undefined {
  const m = s?.match(/^QuantumBet activo en (.+) · desde (.+)$/);
  return m ? { host: m[1]!, since: m[2]! } : undefined;
}

/** launchd pone XPC_SERVICE_NAME = etiqueta del servicio. */
export const underLaunchd = (env = process.env): boolean => env.XPC_SERVICE_NAME === SERVICE_LABEL;

/** Apaga SOLO este servicio: bajo launchd lo descarga (no se relanza); a mano, termina el proceso como Ctrl+C. */
export function stopThisService(): void {
  if (underLaunchd()) spawn('launchctl', ['bootout', `gui/${process.getuid?.() ?? 501}/${SERVICE_LABEL}`], { detached: true, stdio: 'ignore' }).unref();
  else process.kill(process.pid, 'SIGTERM');
}

export interface LeaderDeps {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  notify(html: string): Promise<unknown>;
  stop(): void;
  log: Logger;
  host?: string;
  now?: () => Date;
  everyMs?: number;
}

export type StartDecision = { run: true; claim: string } | { run: false; holder: { host: string; since: string } };

/**
 * ¿Este arranque sigue? `manual` = lo encendiste tú (toma el mando). Automático: solo si el mando es de este mismo equipo, está
 * libre o no se pudo leer (sin red no se apaga nada).
 */
export async function decideStart(d: Pick<LeaderDeps, 'read' | 'host' | 'now'>, manual: boolean): Promise<StartDecision> {
  const host = d.host ?? hostLabel();
  const claim = claimText(host, (d.now ?? (() => new Date()))());
  if (manual) return { run: true, claim };
  const holder = parseClaim(await d.read().catch(() => undefined));
  if (holder && holder.host !== host) return { run: false, holder };
  return { run: true, claim };
}

export class Leadership {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(private readonly d: LeaderDeps, readonly claim: string) {}

  get host(): string {
    return this.d.host ?? hostLabel();
  }

  async start(): Promise<void> {
    await this.d.write(this.claim).catch((e: unknown) => this.d.log.warn(`[mando] no pude anotar el mando: ${e instanceof Error ? e.message : e}`));
    this.d.log.info(`[mando] ${this.claim}`);
    this.timer = setInterval(() => void this.check(), this.d.everyMs ?? 60_000);
    this.timer.unref?.();
  }

  /** El mando ahora es de otro equipo (o de un arranque más nuevo) → avisar y apagar este servicio. */
  async check(): Promise<boolean> {
    if (this.stopped) return true;
    const cur = await this.d.read().catch(() => undefined);
    if (!cur || cur === this.claim) return false;
    const other = parseClaim(cur);
    if (!other) return false; // alguien cambió la descripción a mano: no es un mando, no se apaga nada
    this.stopped = true;
    this.close();
    const where = other.host === this.host ? 'otra vez en este mismo equipo' : `en <b>${other.host}</b>`;
    this.d.log.warn(`[mando] QuantumBet se encendió ${where.replace(/<\/?b>/g, '')} (${other.since}): apago el servicio aquí (${this.host})`);
    await this.d.notify(`🔁 QuantumBet se encendió ${where} (${other.since}).\nApago el servicio en <b>${this.host}</b> (solo QuantumBet). Para volver a usar ese equipo: <code>tools/service.sh start</code> en él.`).catch(() => undefined);
    this.d.stop();
    return true;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Lee y borra la marca de «encendido a mano» de `tools/service.sh`. */
export function consumeTakeOver(file: string): boolean {
  try { fs.rmSync(file); return true; } catch { return false; }
}
