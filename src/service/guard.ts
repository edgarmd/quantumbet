/**
 * Guardia (2026-11-18): un vigilante EXTERNO y ligero que revisa el servicio cada 7 h (LaunchAgent `com.quantumbet.guardia`, ver
 * tools/service.sh) y lo recupera si hace falta. Complementa lo que ya hay:
 *   - launchd (KeepAlive) relanza el proceso si MUERE; el watchdog interno avisa si algo falla mientras el proceso VIVE.
 *   - Lo que ninguno de los dos cubre: el proceso vivo pero colgado (el watchdog interno se cuelga con él) o el servicio descargado
 *     sin querer. Para eso el servicio deja una señal de vida cada minuto (`data/.pulso.json`) y la guardia la lee desde fuera.
 *
 * Respeta las decisiones del usuario: si se detuvo a mano (`data/.detenido`, lo deja `tools/service.sh stop`, también desde la otra
 * Mac) o el mando lo tiene otra Mac (src/service/leader.ts), no hace nada. Revisar es leer dos archivos y una petición al bot;
 * en silencio si todo está bien (el bot solo habla si recuperó algo o no pudo).
 */
import fs from 'node:fs';
import path from 'node:path';

export const PULSE_FILE = '.pulso.json';
/** Lo deja `tools/service.sh stop`: detenido a propósito, la guardia no lo levanta. */
export const STOPPED_FILE = '.detenido';
export const GUARD_LABEL = 'com.quantumbet.guardia';

/** Sin señal de vida por más de esto = colgado. */
export const STALE_MS = 10 * 60_000;
/** Recién arrancado: aún no escribe su primera señal. */
export const BOOT_GRACE_MS = 10 * 60_000;
/** Sin leer Telegram por más de esto: reiniciar suele arreglarlo (sesión MTProto atorada). */
export const TELEGRAM_STUCK_MS = 30 * 60_000;

export interface Pulse {
  host: string;
  pid: number;
  /** Última señal (ms). */
  at: number;
  startedAt: number;
  /** Lo que el watchdog interno ve fallando ahora, con desde cuándo. */
  problems: Array<{ key: string; label: string; since: number; text: string }>;
}

export function writePulse(dataDir: string, p: Pulse): void {
  const file = path.join(dataDir, PULSE_FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(p));
  fs.renameSync(tmp, file);
}

export function readPulse(dataDir: string): Pulse | undefined {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dataDir, PULSE_FILE), 'utf8')) as Pulse;
    return typeof p.at === 'number' && typeof p.pid === 'number' ? p : undefined;
  } catch {
    return undefined;
  }
}

export interface GuardInput {
  host: string;
  now: number;
  /** `data/.detenido` existe. */
  stoppedByHand: boolean;
  /** `data/.tomar-mando` existe: alguien lo encendió a mano (p. ej. desde la otra Mac) y la guardia lo arranca. */
  takeOver?: boolean;
  /** Quién tiene el mando según el bot (undefined = libre o no se pudo leer). */
  holder?: string;
  /** El servicio está cargado en launchd. */
  loaded: boolean;
  /** pid del servicio según launchd (undefined = no corre). */
  pid?: number;
  /** Cuánto lleva vivo ese pid. */
  pidAgeMs?: number;
  pulse?: Pulse;
}

export type GuardAction = { action: 'none' | 'start' | 'restart'; reason: string };

const mins = (ms: number) => (ms >= 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);

/** Qué hacer, sin efectos: se prueba sin launchd ni red. */
export function decideGuard(i: GuardInput): GuardAction {
  if (i.stoppedByHand) return { action: 'none', reason: 'detenido a mano (tools/service.sh stop): no lo levanto' };
  if (i.takeOver && (!i.loaded || !i.pid)) return { action: 'start', reason: 'encendido a mano' };
  if (i.holder && i.holder !== i.host) return { action: 'none', reason: `el mando lo tiene ${i.holder}: ahí corre QuantumBet` };
  if (!i.loaded || !i.pid) return { action: 'start', reason: 'el servicio estaba apagado' };
  const fresh = i.pulse && i.pulse.pid === i.pid ? i.pulse : undefined;
  if (!fresh) {
    if ((i.pidAgeMs ?? Infinity) < BOOT_GRACE_MS) return { action: 'none', reason: 'recién arrancado' };
    return { action: 'restart', reason: 'el proceso está vivo pero no da señal de vida (colgado)' };
  }
  const age = i.now - fresh.at;
  if (age > STALE_MS) return { action: 'restart', reason: `sin señal de vida desde hace ${mins(age)} (colgado)` };
  const tg = fresh.problems.find((p) => p.key === 'telegram');
  if (tg && i.now - tg.since > TELEGRAM_STUCK_MS) return { action: 'restart', reason: `sin leer Telegram desde hace ${mins(i.now - tg.since)}: ${tg.text}` };
  const other = fresh.problems.map((p) => p.label);
  return { action: 'none', reason: other.length ? `corriendo; avisos abiertos: ${other.join(', ')} (el servicio ya se encarga)` : 'todo bien' };
}
