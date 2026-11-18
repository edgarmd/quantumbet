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

/** Mínimo de picks calificados para entrar al ranking (con menos, el % no dice nada). */
export const MIN_RANKED = 5;

/** Ranking: primero los que tienen ≥5 calificados, por acierto (empate: más calificados); luego los de pocos datos, por total. */
export function allChannelStats(rows: PickRow[], now = Date.now()): ChannelStats[] {
  const names = [...new Set(rows.map((r) => r.channel))].filter(realChannel);
  const all = names.map((c) => channelStats(c, rows, now));
  const ranked = all.filter((s) => s.won + s.lost >= MIN_RANKED).sort((a, b) => (b.hitRate ?? 0) - (a.hitRate ?? 0) || b.won + b.lost - (a.won + a.lost));
  const few = all.filter((s) => s.won + s.lost < MIN_RANKED).sort((a, b) => b.won + b.lost - (a.won + a.lost) || b.total - a.total);
  return [...ranked, ...few];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pct = (x?: number) => (x === undefined ? '—' : `${Math.round(x * 100)}%`);
const signed = (x: number, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
const TZ = () => process.env.QB_TIMEZONE || 'America/Mexico_City';
const day = (iso: string) => new Intl.DateTimeFormat('es-MX', { timeZone: TZ(), day: 'numeric', month: 'short' }).format(new Date(iso)).replace('.', '');
/** «17 nov» / « 7 nov» en monoespaciado para que las fechas queden alineadas. */
const dayTag = (iso: string) => `<code>${day(iso).padStart(6, ' ')}</code>`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Nombre limpio del canal: sin letras «decoradas» (𝐃𝐫𝐚𝐠𝐨𝐧 → Dragon), emojis ni «||». */
export function niceName(c: string, max = 26): string {
  const t = c.normalize('NFKC').replace(/[^\p{L}\p{N} .'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clip(t || c.trim(), max);
}

/** Semáforo por acierto: 🟢 ≥60 % · 🟡 50–59 % · 🔴 <50 % · ⚪ pocos datos. */
export function light(s: ChannelStats): string {
  if (s.won + s.lost < MIN_RANKED || s.hitRate === undefined) return '⚪';
  return s.hitRate >= 0.6 ? '🟢' : s.hitRate >= 0.5 ? '🟡' : '🔴';
}

/** Rendimiento solo si hay suficientes picks con cuota para que signifique algo. */
const unitsTxt = (s: ChannelStats) => (s.withOdds >= 3 ? ` · ${signed(s.units)} u` : '');

/** Dos líneas por canal: semáforo + nombre, y debajo el récord. */
export function channelLine(s: ChannelStats, i: number): string {
  return `${light(s)} <b>${i + 1}. ${esc(niceName(s.channel))}</b>\n      ✅ ${s.won}  ❌ ${s.lost}  ·  <b>${pct(s.hitRate)}</b>${unitsTxt(s)}`;
}

export function listText(all: ChannelStats[]): string {
  const tot = all.reduce((a, s) => ({ n: a.n + s.total, w: a.w + s.won, l: a.l + s.lost, u: a.u + s.unverified, p: a.p + s.upcoming }), { n: 0, w: 0, l: 0, u: 0, p: 0 });
  const since = all.map((s) => s.since).filter((x): x is string => !!x).sort()[0];
  const ranked = all.filter((s) => s.won + s.lost >= MIN_RANKED);
  const few = all.filter((s) => s.won + s.lost < MIN_RANKED);
  return [
    '📊 <b>ESTADÍSTICAS POR CANAL</b>',
    `<i>Solo picks gratis${since ? ` · desde el ${day(since)}` : ''}</i>`,
    '',
    `📦 <b>${tot.n}</b> picks registrados`,
    `✅ <b>${tot.w}</b> ganadas   ❌ <b>${tot.l}</b> perdidas`,
    `🎯 Acierto general: <b>${pct(tot.w + tot.l ? tot.w / (tot.w + tot.l) : undefined)}</b>`,
    `❔ ${tot.u} sin resultado aún${tot.p ? `   ⏳ ${tot.p} por jugarse` : ''}`,
    '',
    '━━━━━━━━━━━━━━━━',
    `🏆 <b>RANKING</b> <i>(de mejor a peor acierto)</i>`,
    '',
    ...ranked.map(channelLine),
    ...(few.length ? ['', `⚪ <i>Pocos datos (menos de ${MIN_RANKED} calificadas):</i>`, `<i>${few.map((s) => esc(niceName(s.channel, 22))).join(' · ')}</i>`] : []),
    '━━━━━━━━━━━━━━━━',
    '<i>🟢 60 % o más · 🟡 50–59 % · 🔴 menos de 50 %</i>',
    '<i>u = unidades: lo ganado o perdido apostando lo mismo (1) en cada pick.</i>',
    '<i>👇 Toca un canal para ver sus picks.</i>',
  ].join('\n');
}

const ICON_OPEN = (r: PickRow, now: number) => (played(r, now) ? '❔' : '⏳');

/** Un pick en dos líneas: icono, fecha y el pick con su cuota; debajo el partido en cursiva. */
export function pickLine(r: PickRow, now = Date.now()): string {
  const icon = r.result ? ICON[r.result] : ICON_OPEN(r, now);
  const sel = clip(r.selection ?? r.pick, 48);
  const match = r.match && r.match !== sel ? `\n        <i>${esc(clip(r.match, 40))}</i>` : '';
  return `${icon} ${dayTag(r.startsAt ?? r.date)}  ${esc(sel)}${r.odds ? ` · <b>${r.odds}</b>` : ''}${match}`;
}

/** Picks del canal, del más nuevo al más viejo, cuidando no pasar del límite de 4096 de Telegram. */
function picksBlock(rows: PickRow[], channel: string, n: number, now: number, budget: number): string {
  const mine = rows.filter((r) => r.channel === channel).slice(-n).reverse();
  const lines: string[] = [];
  let used = 0;
  for (const r of mine) {
    const l = pickLine(r, now);
    if (used + l.length + 1 > budget) break;
    lines.push(l);
    used += l.length + 1;
  }
  return lines.length ? `<blockquote>${lines.join('\n')}</blockquote>` : '<i>Sin picks.</i>';
}

export function detailText(s: ChannelStats, rows: PickRow[] = [], now = Date.now(), n = 10): string {
  const decided = s.won + s.lost;
  const head = [
    `📊 <b>${esc(niceName(s.channel, 40))}</b>`,
    `<i>Picks gratis${s.since ? ` desde el ${day(s.since)}` : ''} · ${s.total} en total</i>`,
    '',
    `${light(s)} Acierto <b>${pct(s.hitRate)}</b>${decided ? `  <i>(${s.won} de ${decided})</i>` : ''}`,
    s.withOdds >= 3 ? `💰 Rendimiento <b>${signed(s.units)} u</b>${s.roi !== undefined ? ` · ROI ${signed(s.roi * 100, 0)}%` : ''}  <i>(${s.withOdds} con cuota)</i>` : '💰 Rendimiento: <i>faltan picks con cuota</i>',
    ...(s.avgOdds ? [`📈 Cuota media <b>${s.avgOdds.toFixed(2)}</b>`] : []),
    '',
    `✅ Ganadas: <b>${s.won}</b>     ❌ Perdidas: <b>${s.lost}</b>`,
    `❔ Sin resultado: <b>${s.unverified}</b>${s.voided ? `     ↩️ Nulas: ${s.voided}` : ''}${s.upcoming ? `     ⏳ Por jugarse: ${s.upcoming}` : ''}`,
    ...(s.streakCount ? [`🔁 Racha: ${s.streak}`] : []),
    `🗓 Esta semana: ${s.last7.total} picks · ✅ ${s.last7.won} ❌ ${s.last7.lost}${s.last7.won + s.last7.lost ? ` · ${pct(s.last7.won / (s.last7.won + s.last7.lost))}` : ''}`,
  ].join('\n');
  const foot = `\n<i>✅ ganó · ❌ perdió · ↩️ nula · ❔ ya se jugó, sin resultado · ⏳ por jugarse\n🔎 ${s.bySource.auto} calificadas con SofaScore · ${s.bySource.manual} por ti</i>`;
  if (!rows.length) return head + foot;
  const title = `\n\n━━━━━━━━━━━━━━━━\n📋 <b>ÚLTIMOS PICKS</b>\n`;
  return head + title + picksBlock(rows, s.channel, n, now, 3900 - head.length - title.length - foot.length) + foot;
}

/** Los picks de un canal que ya se jugaron y no tienen resultado, del más nuevo al más viejo (los recuerdas mejor). */
export function toGrade(channel: string, rows: PickRow[], now = Date.now()): PickRow[] {
  return rows.filter((r) => r.channel === channel && !r.result && played(r, now)).reverse();
}

export function gradeText(p: PickRow, pos: number, total: number): string {
  return [
    `✍️ <b>Calificar · ${esc(niceName(p.channel, 40))}</b>  <i>(${pos} de ${total})</i>`,
    '',
    `📅 ${day(p.startsAt ?? p.date)}`,
    `⚽ <b>${esc(p.match ?? p.pick)}</b>`,
    `🎯 ${esc(p.selection ?? p.pick)}${p.odds ? ` · <b>${p.odds}</b>` : ''}`,
    ...(p.detail ? [`<i>SofaScore: ${esc(p.detail.slice(0, 140))}</i>`] : []),
    '',
    '¿Cómo quedó?',
  ].join('\n');
}

export function lastPicksText(channel: string, rows: PickRow[], n = 30, now = Date.now()): string {
  const head = `📋 <b>${esc(niceName(channel, 40))}</b> · <i>últimos picks</i>\n`;
  const foot = '\n<i>✅ ganó · ❌ perdió · ↩️ nula · ❔ ya se jugó, sin resultado · ⏳ por jugarse</i>';
  return head + picksBlock(rows, channel, n, now, 3900 - head.length - foot.length) + foot;
}
