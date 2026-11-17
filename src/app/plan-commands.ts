/**
 * `qb plan …` y los comandos del bot (/plan, /casas, /carpeta, /silenciar, /activar): una sola implementación que
 * lee/escribe `data/plan.json` (src/config/day-plan.ts) y devuelve líneas de texto para la terminal o para Telegram.
 */
import { effectivePlan, localDay, parseBooks, parseDay, readPlan, updatePlan, writePlan, type DayPlanFile } from '../config/day-plan.js';

export interface PlanChat {
  chat_id: string;
  title: string | null;
  username: string | null;
  enabled?: number;
}

export interface PlanDeps {
  dataDir: string;
  /** Canales conocidos (tg_chats), para silenciar por nombre. */
  chats: () => PlanChat[];
  now?: Date;
  env?: NodeJS.ProcessEnv;
}

export interface PlanFlags {
  /** «hoy», «mañana», «pasado» o AAAA-MM-DD. */
  dia?: string;
  /** Para todos los días (no solo uno). */
  siempre?: boolean;
}

const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}@-]+/gu, ' ').trim();

/** Canal por id, @usuario, título exacto o parte del título (sin acentos ni emojis). Varios = hay que precisar. */
export function matchChats(query: string, chats: PlanChat[]): PlanChat[] {
  const q = query.trim();
  const byId = chats.filter((c) => c.chat_id === q || (c.username && `@${c.username}`.toLowerCase() === q.toLowerCase()) || c.username?.toLowerCase() === q.toLowerCase());
  if (byId.length) return byId;
  const f = fold(q);
  if (!f) return [];
  const exact = chats.filter((c) => fold(c.title ?? '') === f);
  if (exact.length) return exact;
  const words = f.split(' ');
  const partial = chats.filter((c) => { const t = fold(c.title ?? ''); return words.every((w) => t.includes(w)); });
  // con varios parecidos, primero los monitoreados (son los que mandan señales)
  const watched = partial.filter((c) => c.enabled);
  return watched.length === 1 ? watched : partial;
}

const title = (chats: PlanChat[], id: string) => chats.find((c) => c.chat_id === id)?.title ?? id;

export function showPlan(d: PlanDeps): string[] {
  const now = d.now ?? new Date();
  const plan = readPlan(d.dataDir);
  const today = localDay(now);
  const eff = effectivePlan(plan, today, d.env);
  const chats = d.chats();
  const lines = [
    `Plan de hoy (${today})`,
    `  Casas:   ${eff.casas.join(', ')}  (${eff.origen.casas})`,
    `  Carpeta: ${eff.carpeta ?? '— (sin carpeta: canales marcados a mano)'}  (${eff.origen.carpeta})`,
    `  Silenciados: ${eff.silenciados.size ? [...eff.silenciados].map((id) => title(chats, id)).join(' · ') : 'ninguno'}`,
    `  Montos: normal $${eff.monto} · alto $${eff.monto * 1.5} · stakazo $${eff.stakazo}`,
    ...(plan.programado ?? []).filter((x) => x.desde > today).map((x) => `  Programado: desde ${x.desde} → casas ${x.casas.join(', ')} (el servicio se reinicia solo ese día)`),
  ];
  const next = Object.entries(plan.dias ?? {}).filter(([day]) => day > today).sort(([a], [b]) => a.localeCompare(b));
  for (const [day, p] of next) {
    const parts = [p.casas?.length ? `casas ${p.casas.join(', ')}` : '', p.carpeta ? `carpeta ${p.carpeta}` : '', p.silenciados?.length ? `silenciados ${p.silenciados.map((id) => title(chats, id)).join(' · ')}` : ''].filter(Boolean);
    lines.push(`${day}: ${parts.join(' · ')}`);
  }
  return lines;
}

const scope = (f: PlanFlags, def: 'hoy' | 'siempre', now: Date): string | undefined => (f.siempre ? undefined : f.dia ? parseDay(f.dia, now) : def === 'hoy' ? localDay(now) : undefined);
const scopeLabel = (day: string | undefined, now: Date) => (!day ? 'para todos los días' : day === localDay(now) ? `solo hoy (${day})` : `solo el ${day}`);

/** Ejecuta un subcomando y devuelve las líneas de respuesta (lanza Error con el motivo si algo no cuadra). */
export function runPlan(sub: string | undefined, args: string[], flags: PlanFlags, d: PlanDeps): string[] {
  const now = d.now ?? new Date();
  const save = (p: DayPlanFile) => writePlan(d.dataDir, p, localDay(now));
  const plan = readPlan(d.dataDir);
  switch ((sub ?? '').toLowerCase()) {
    case '':
    case 'ver':
      return showPlan(d);
    case 'casas': {
      const casas = parseBooks(args.join(','));
      const day = scope(flags, 'hoy', now);
      // casas «de siempre» elegidas a mano: mandan sobre un cambio programado pendiente o ya empezado (se descarta)
      save(updatePlan(plan, day, (p) => { p.casas = casas; if (!day) delete (p as DayPlanFile).programado; }));
      return [`Casas ${scopeLabel(day, now)}: ${casas.join(', ')}`, 'Para que el servicio 24/7 las use: tools/service.sh restart (el bot te avisa si cambian).', '', ...showPlan(d)];
    }
    case 'carpeta': {
      const name = args.join(' ').trim();
      if (!name) throw new Error('falta el nombre de la carpeta de Telegram (p. ej. qb plan carpeta Principal)');
      const day = scope(flags, 'hoy', now);
      save(updatePlan(plan, day, (p) => { p.carpeta = name; }));
      return [`Carpeta ${scopeLabel(day, now)}: ${name} (el servicio la aplica en la próxima sincronización, ≤5 min)`, '', ...showPlan(d)];
    }
    case 'silenciar':
    case 'activar': {
      const q = args.join(' ').trim();
      if (!q) throw new Error(`falta el canal: id, @usuario o parte del nombre (p. ej. qb plan ${sub} "Rey Analista")`);
      const chats = d.chats();
      const found = matchChats(q, chats);
      if (!found.length) throw new Error(`no encontré un canal que coincida con «${q}» (mira qb telegram chats)`);
      if (found.length > 1) throw new Error(`«${q}» coincide con ${found.length} canales: ${found.slice(0, 8).map((c) => `${c.title} (${c.chat_id})`).join(' · ')} — escribe más del nombre o el id`);
      const id = found[0]!.chat_id;
      if (sub === 'silenciar') {
        const day = scope(flags, 'siempre', now);
        save(updatePlan(plan, day, (p) => { p.silenciados = [...new Set([...(p.silenciados ?? []), id])]; }));
        return [`🔇 ${found[0]!.title} silenciado ${scopeLabel(day, now)}: sus mensajes no se interpretan ni te avisan (se aplica al instante)`];
      }
      // activar: lo quita de lo general y de todos los días
      const next = updatePlan(plan, undefined, (p) => { p.silenciados = (p.silenciados ?? []).filter((x) => x !== id); });
      for (const p of Object.values(next.dias ?? {})) p.silenciados = (p.silenciados ?? []).filter((x) => x !== id);
      const was = effectivePlan(plan, localDay(now), d.env).silenciados.has(id) || Object.values(plan.dias ?? {}).some((p) => p.silenciados?.includes(id));
      save(next);
      return [was ? `🔔 ${found[0]!.title} vuelve a mandar señales` : `${found[0]!.title} no estaba silenciado`];
    }
    case 'monto':
    case 'stakazo': {
      const n = Number(String(args[0] ?? '').replace(/[$\s]/g, ''));
      if (!Number.isFinite(n) || n <= 0) throw new Error(`falta el monto en pesos (p. ej. qb plan ${sub} ${sub === 'monto' ? 20 : 150})`);
      const day = scope(flags, 'siempre', now);
      save(updatePlan(plan, day, (p) => { if (sub === 'monto') p.monto = n; else p.stakazo = n; }));
      return [`${sub === 'monto' ? `Monto por pick: $${n} (alto $${n * 1.5})` : `Stakazo: $${n} fijo`} ${scopeLabel(day, now)}`, '', ...showPlan(d)];
    }
    case 'limpiar': {
      const day = flags.dia ? parseDay(flags.dia, now) : localDay(now);
      const next: DayPlanFile = JSON.parse(JSON.stringify(plan));
      delete next.dias?.[day];
      save(next);
      return [`Quité lo especial del ${day}: queda el plan general.`, '', ...showPlan(d)];
    }
    default:
      throw new Error(`subcomando desconocido: ${sub} (usa: casas, carpeta, silenciar, activar, monto, stakazo, limpiar)`);
  }
}
