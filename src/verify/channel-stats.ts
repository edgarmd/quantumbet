/**
 * Estadísticas por canal para /stats (2026-11-17): solo picks GRATIS (los de pago, repetidos y no-picks nunca entran al registro),
 * con números claros: ganadas, perdidas, nulas, sin corroborar (ya se jugaron y nadie las calificó) y por jugarse; acierto,
 * rendimiento en unidades a la cuota del tipster, racha y últimos 7 días. Puro: recibe las filas de `listPicks`.
 */
import type { PickRow } from './pick-ledger.js';

/** Fuentes que no son canales de verdad (pruebas a mano, CLI, sin canal). */
const NOT_A_CHANNEL = /^(\?|terminal|prueba\b.*|.*\(cli\)|scout.*)$/i;
export const realChannel = (c: string) => !!c.trim() && !NOT_A_CHANNEL.test(c.trim());

/** Un partido se da por jugado ~3 h después de empezar (o 4 h después del mensaje si no se sabe la hora). */
export function played(p: PickRow, now: number): boolean {
  const start = p.startsAt ? Date.parse(p.startsAt) : Date.parse(p.date) + 60 * 60_000;
  return now >= start + 3 * 3_600_000;
}

export interface ChannelStats {
  channel: string;
  total: number;
  won: number;
  lost: number;
  voided: number;
  /** Ya se jugaron y no tienen resultado. */
  unverified: number;
  /** El partido no ha terminado. */
  upcoming: number;
  /** Ganadas / (ganadas + perdidas). */
  hitRate?: number;
  /** Unidades a 1 u por pick con la cuota del tipster (ganada: cuota − 1; perdida: −1; nula: 0). Solo picks calificados con cuota. */
  units: number;
  withOdds: number;
  roi?: number;
  avgOdds?: number;
  /** Últimos 10 calificados, del más viejo al más nuevo. */
  streak: string;
  streakCount: number;
  last7: { total: number; won: number; lost: number };
  bySource: { auto: number; manual: number };
  since?: string;
}

const ICON = { won: '✅', lost: '❌', void: '↩️' } as const;

export function channelStats(channel: string, rows: PickRow[], now = Date.now()): ChannelStats {
  const mine = rows.filter((r) => r.channel === channel);
  const won = mine.filter((r) => r.result === 'won');
  const lost = mine.filter((r) => r.result === 'lost');
  const voided = mine.filter((r) => r.result === 'void');
  const open = mine.filter((r) => !r.result);
  const settledWithOdds = mine.filter((r) => (r.result === 'won' || r.result === 'lost' || r.result === 'void') && r.oddsNum && r.oddsNum > 1);
  const units = settledWithOdds.reduce((a, r) => a + (r.result === 'won' ? r.oddsNum! - 1 : r.result === 'lost' ? -1 : 0), 0);
  const staked = settledWithOdds.filter((r) => r.result !== 'void').length;
  const withOddsAll = mine.filter((r) => r.oddsNum && r.oddsNum > 1);
  const weekAgo = now - 7 * 86_400_000;
  const week = mine.filter((r) => Date.parse(r.date) >= weekAgo);
  const decided = won.length + lost.length;
  return {
    channel,
    total: mine.length,
    won: won.length,
    lost: lost.length,
    voided: voided.length,
    unverified: open.filter((r) => played(r, now)).length,
    upcoming: open.filter((r) => !played(r, now)).length,
    ...(decided ? { hitRate: won.length / decided } : {}),
    units: Math.round(units * 100) / 100,
    withOdds: settledWithOdds.length,
    ...(staked ? { roi: units / staked } : {}),
    ...(withOddsAll.length ? { avgOdds: withOddsAll.reduce((a, r) => a + r.oddsNum!, 0) / withOddsAll.length } : {}),
    streak: mine.filter((r) => r.result).slice(-10).map((r) => ICON[r.result!]).join(''),
    streakCount: mine.filter((r) => r.result).slice(-10).length,
    last7: { total: week.length, won: week.filter((r) => r.result === 'won').length, lost: week.filter((r) => r.result === 'lost').length },
    bySource: { auto: mine.filter((r) => r.result && r.source === 'sofascore').length, manual: mine.filter((r) => r.result && r.source !== 'sofascore').length },
    ...(mine[0] ? { since: mine[0].date } : {}),
  };
}

/** Todos los canales reales con al menos un pick, ordenados por picks calificados y luego por total. */
export function allChannelStats(rows: PickRow[], now = Date.now()): ChannelStats[] {
  const names = [...new Set(rows.map((r) => r.channel))].filter(realChannel);
  return names.map((c) => channelStats(c, rows, now)).sort((a, b) => b.won + b.lost - (a.won + a.lost) || b.total - a.total);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pct = (x?: number) => (x === undefined ? '—' : `${Math.round(x * 100)}%`);
const signed = (x: number, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
const day = (iso: string, tz = process.env.QB_TIMEZONE || 'America/Mexico_City') => new Intl.DateTimeFormat('es-MX', { timeZone: tz, day: 'numeric', month: 'short' }).format(new Date(iso));

/** Una línea por canal para la lista de /stats. */
export function channelLine(s: ChannelStats, i: number): string {
  const rec = s.won + s.lost ? `✅${s.won} ❌${s.lost} · <b>${pct(s.hitRate)}</b>${s.withOdds ? ` · ${signed(s.units)} u` : ''}` : 'sin calificar aún';
  return `${i + 1}. <b>${esc(s.channel)}</b> — ${s.total} picks · ${rec}${s.unverified ? ` · ❔${s.unverified}` : ''}`;
}

export function listText(all: ChannelStats[]): string {
  const tot = all.reduce((a, s) => ({ n: a.n + s.total, w: a.w + s.won, l: a.l + s.lost, u: a.u + s.unverified }), { n: 0, w: 0, l: 0, u: 0 });
  const since = all.map((s) => s.since).filter((x): x is string => !!x).sort()[0];
  return [
    `📊 <b>Estadísticas por canal</b> · solo picks gratis${since ? ` desde ${day(since)}` : ''}`,
    `${tot.n} picks · ✅${tot.w} ❌${tot.l} · acierto ${pct(tot.w + tot.l ? tot.w / (tot.w + tot.l) : undefined)} · ❔${tot.u} sin corroborar`,
    '',
    ...all.map(channelLine),
    '',
    '<i>❔ = ya se jugó y nadie lo calificó: entra a un canal y aprieta «✍️ Calificar».</i>',
  ].join('\n');
}

export function detailText(s: ChannelStats): string {
  const decided = s.won + s.lost;
  return [
    `📊 <b>${esc(s.channel)}</b>${s.since ? ` · desde ${day(s.since)}` : ''}`,
    `Picks gratis: <b>${s.total}</b>`,
    `✅ Ganadas: <b>${s.won}</b>`,
    `❌ Perdidas: <b>${s.lost}</b>`,
    ...(s.voided ? [`↩️ Nulas: ${s.voided}`] : []),
    `❔ Sin corroborar: ${s.unverified}${s.unverified ? ' (ya se jugaron)' : ''}`,
    `⏳ Por jugarse: ${s.upcoming}`,
    '──────────',
    `🎯 Acierto: <b>${pct(s.hitRate)}</b>${decided ? ` (${s.won} de ${decided} calificadas)` : ''}`,
    s.withOdds ? `💰 Rendimiento: <b>${signed(s.units)} u</b>${s.roi !== undefined ? ` · ROI ${signed(s.roi * 100, 0)}%` : ''} <i>(1 u por pick a la cuota del tipster; ${s.withOdds} con cuota)</i>` : '💰 Rendimiento: — (sin cuotas calificadas)',
    ...(s.avgOdds ? [`📈 Cuota media: ${s.avgOdds.toFixed(2)}`] : []),
    ...(s.streakCount ? [`🔁 Últimos ${s.streakCount}: ${s.streak}`] : []),
    `🗓 Últimos 7 días: ${s.last7.total} picks · ✅${s.last7.won} ❌${s.last7.lost}${s.last7.won + s.last7.lost ? ` · ${pct(s.last7.won / (s.last7.won + s.last7.lost))}` : ''}`,
    `🔎 Calificadas: ${s.bySource.auto} con el marcador real (SofaScore) · ${s.bySource.manual} por ti`,
  ].join('\n');
}

/** Los picks de un canal que ya se jugaron y no tienen resultado, del más nuevo al más viejo (los recuerdas mejor). */
export function toGrade(channel: string, rows: PickRow[], now = Date.now()): PickRow[] {
  return rows.filter((r) => r.channel === channel && !r.result && played(r, now)).reverse();
}

export function gradeText(p: PickRow, pos: number, total: number): string {
  return [
    `✍️ <b>Calificar · ${esc(p.channel)}</b> (${pos} de ${total})`,
    '',
    `📅 ${day(p.startsAt ?? p.date)}`,
    `⚽ <b>${esc(p.match ?? p.pick)}</b>`,
    `🎯 ${esc(p.selection ?? p.pick)}${p.odds ? ` @ ${p.odds}` : ''}`,
    ...(p.detail ? [`<i>SofaScore: ${esc(p.detail.slice(0, 140))}</i>`] : []),
    '',
    '¿Cómo quedó?',
  ].join('\n');
}

export function lastPicksText(channel: string, rows: PickRow[], n = 10): string {
  const mine = rows.filter((r) => r.channel === channel).slice(-n).reverse();
  return [
    `📋 <b>${esc(channel)}</b> · últimos ${mine.length}`,
    '',
    ...mine.map((r) => `${r.result ? ICON[r.result] : '⏳'} ${day(r.startsAt ?? r.date)} · ${esc(r.match ?? r.pick)} — ${esc(r.selection ?? '')}${r.odds ? ` @${r.odds}` : ''}`),
  ].join('\n');
}
