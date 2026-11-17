/**
 * Plan del día: en qué casas se apuesta, de qué carpeta de Telegram se leen los canales y qué canales se silencian, sin
 * tocar `.env`. Vive en `data/plan.json` (local, no se sube a git) y se edita con `qb plan …` o con el bot (/plan,
 * /silenciar, /activar):
 *
 *   {
 *     "casas": ["playdoit", "novibet"],          ← para todos los días
 *     "carpeta": "Principal",
 *     "silenciados": ["-1001446070417"],
 *     "dias": { "2026-10-22": { "casas": ["novibet"], "silenciados": ["-1001308635094"] } }   ← solo ese día
 *   }
 *
 * Lo del día manda sobre lo general; lo general manda sobre `.env` (QB_BOOKS, TG_FOLDER). Los silenciados se suman (los de
 * siempre + los del día). Silenciar es SOLO local: no sale ni se toca nada en Telegram; los mensajes de ese canal se guardan
 * pero no se interpretan (no gastan OCR ni modelo) y no llegan avisos. Los días viejos se borran solos al guardar.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BookId } from '../books/types.js';

export const KNOWN_BOOKS: readonly BookId[] = ['playdoit', 'novibet', 'ivibet', 'onexbet', 'betway'] as BookId[];

export interface PlanPart {
  casas?: BookId[];
  carpeta?: string;
  silenciados?: string[];
  /** MXN por pick normal (alto = × 1.5) y MXN fijos por stakazo (src/risk/channel-stakes.ts). */
  monto?: number;
  stakazo?: number;
}

export interface DayPlanFile extends PlanPart {
  dias?: Record<string, PlanPart>;
  /**
   * Casas que pasan a ser las de siempre DESDE una fecha (AAAA-MM-DD), p. ej. Novibet de vuelta tras su pausa por Cloudflare
   * («desde 2026-11-20: playdoit, novibet»). Gana el último que ya empezó; un día con casas propias sigue mandando.
   */
  programado?: Array<{ desde: string; casas: BookId[] }>;
}

export interface EffectivePlan {
  day: string;
  casas: BookId[];
  carpeta?: string;
  silenciados: Set<string>;
  monto: number;
  stakazo: number;
  /** De dónde salió cada valor (para `qb plan` y /plan). */
  origen: { casas: 'día' | 'programado' | 'plan' | '.env' | 'por omisión'; carpeta: 'día' | 'plan' | '.env' | 'ninguna' };
}

export const planPath = (dataDir: string) => path.join(dataDir, 'plan.json');

/** Fecha local AAAA-MM-DD en la zona del usuario (QB_TIMEZONE). */
export function localDay(at = new Date(), tz = process.env.QB_TIMEZONE || 'America/Mexico_City'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** «hoy», «mañana», «pasado» o AAAA-MM-DD → AAAA-MM-DD. */
export function parseDay(s: string | undefined, now = new Date()): string {
  const t = (s ?? 'hoy').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const plus = t === 'hoy' ? 0 : t === 'manana' ? 1 : t === 'pasado' ? 2 : undefined;
  if (plus !== undefined) return localDay(new Date(now.getTime() + plus * 86_400_000));
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  throw new Error(`día no válido: «${s}» (usa hoy, mañana, pasado o AAAA-MM-DD)`);
}

export function parseBooks(s: string): BookId[] {
  const ids = s.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const bad = ids.filter((x) => !KNOWN_BOOKS.includes(x as BookId));
  if (bad.length) throw new Error(`casa desconocida: ${bad.join(', ')} (válidas: ${KNOWN_BOOKS.join(', ')})`);
  if (!ids.length) throw new Error('falta al menos una casa');
  return [...new Set(ids)] as BookId[];
}

export function readPlan(dataDir: string): DayPlanFile {
  try {
    return JSON.parse(fs.readFileSync(planPath(dataDir), 'utf8')) as DayPlanFile;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`${planPath(dataDir)} no se puede leer: ${e instanceof Error ? e.message : e}`);
  }
}

export function writePlan(dataDir: string, plan: DayPlanFile, today = localDay()): void {
  const dias = Object.fromEntries(Object.entries(plan.dias ?? {}).filter(([d, p]) => d >= today && (p.casas?.length || p.carpeta || p.silenciados?.length || p.monto || p.stakazo)));
  const clean: DayPlanFile = { ...plan, ...(Object.keys(dias).length ? { dias } : {}) };
  if (!Object.keys(dias).length) delete clean.dias;
  if (!clean.silenciados?.length) delete clean.silenciados;
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${planPath(dataDir)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`);
  fs.renameSync(tmp, planPath(dataDir));
}

export function effectivePlan(plan: DayPlanFile, day: string, env: NodeJS.ProcessEnv = process.env): EffectivePlan {
  const d = plan.dias?.[day] ?? {};
  const envBooks = (env.QB_BOOKS ?? '').split(',').map((s) => s.trim()).filter(Boolean) as BookId[];
  const prog = [...(plan.programado ?? [])].filter((x) => x.desde <= day && x.casas?.length).sort((a, b) => a.desde.localeCompare(b.desde)).at(-1);
  const casas = d.casas?.length ? d.casas : prog ? prog.casas : plan.casas?.length ? plan.casas : envBooks.length ? envBooks : (['playdoit'] as BookId[]);
  const carpeta = d.carpeta || plan.carpeta || env.TG_FOLDER || undefined;
  return {
    day,
    casas,
    ...(carpeta ? { carpeta } : {}),
    silenciados: new Set([...(plan.silenciados ?? []), ...(d.silenciados ?? [])]),
    monto: d.monto ?? plan.monto ?? 20,
    stakazo: d.stakazo ?? plan.stakazo ?? 150,
    origen: {
      casas: d.casas?.length ? 'día' : prog ? 'programado' : plan.casas?.length ? 'plan' : envBooks.length ? '.env' : 'por omisión',
      carpeta: d.carpeta ? 'día' : plan.carpeta ? 'plan' : env.TG_FOLDER ? '.env' : 'ninguna',
    },
  };
}

/** Lo que cambia `qb plan` / el bot: una parte del plan, para siempre (`day` sin valor) o para un día. */
export function updatePlan(plan: DayPlanFile, day: string | undefined, change: (p: PlanPart) => void): DayPlanFile {
  const next: DayPlanFile = JSON.parse(JSON.stringify(plan));
  if (!day) change(next);
  else {
    next.dias ??= {};
    const part = (next.dias[day] ??= {});
    change(part);
  }
  return next;
}

/**
 * Lector con caché por fecha de modificación: el proceso 24/7 lo consulta en cada mensaje (silenciados) y en cada
 * sincronización de carpeta sin releer el disco si nada cambió. El día se recalcula siempre (cambia a medianoche).
 */
export class DayPlanReader {
  private mtime = -1;
  private plan: DayPlanFile = {};

  constructor(private readonly dataDir: string, private readonly env: NodeJS.ProcessEnv = process.env, private readonly clock: () => Date = () => new Date()) {}

  current(): EffectivePlan {
    let m = 0;
    try { m = fs.statSync(planPath(this.dataDir)).mtimeMs; } catch { m = 0; }
    if (m !== this.mtime) {
      this.mtime = m;
      try { this.plan = m ? readPlan(this.dataDir) : {}; } catch { /* un JSON a medio escribir: se queda el anterior */ }
    }
    return effectivePlan(this.plan, localDay(this.clock()), this.env);
  }

  isMuted(chatId: string): boolean {
    return this.current().silenciados.has(chatId);
  }
}
