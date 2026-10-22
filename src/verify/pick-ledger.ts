/**
 * Trazabilidad de picks (2026-10-21): la lista de TODOS los picks que mandó cada canal con su resultado, para saber si un canal
 * infla su récord. Tres formas de ponerles resultado:
 *   - automática y gratis: busca el partido en SofaScore (lector web de solo lectura del scout) y lo califica con el marcador
 *     (src/verify/settle.ts) — `qb picks verificar` o el botón «🔎 Verificar resultados» de /picks;
 *   - a mano: `qb picks marcar <id> ganada|perdida|nula` o /resultado en el bot;
 *   - en lote: `qb picks --csv` (deja logs/picks-<fecha>.csv), llenas la columna «resultado» y `qb picks importar picks.csv`.
 * El resultado queda en bets.result (fuente sofascore/manual) y alimenta el récord VERIFICADO de `qb canales` y los montos.
 */
import fs from 'node:fs';
import { teamScore } from '../books/novibet/picks.js';
import { legEventText, type Bet, type Leg } from '../model/bet.js';
import { legLabel } from '../present/describe.js';
import type { BetStore } from '../store/bets.js';
import type { Store } from '../store/db.js';
import { combine, settleLeg, type LegVerdict, type MatchScore } from './settle.js';

/** Lo que se necesita del lector web: un GET de la API de SofaScore (lista blanca en scout-web.ts). */
export type WebGet = (path: string) => Promise<{ status: number; json: unknown }>;

export interface PickRow {
  id: string;
  date: string;
  channel: string;
  pick: string;
  odds?: string;
  result: 'won' | 'lost' | 'void' | null;
  source: string | null;
  /** Lo que el CANAL dijo de este pick en las 60 h siguientes: W/L, «silence» (no dijo nada) o «pending» (aún no pasan 60 h). */
  reported?: 'W' | 'L' | 'silence' | 'pending';
  /** Equipos del pick (para cruzarlo con los mensajes de resultados del canal). */
  teams?: string[];
}

/** Estados que son un pick (los demás: ignorados, sin interpretar, con error). */
const PICK_STATUSES = `('READY','NEEDS_REVIEW','UNAVAILABLE','UNRECOGNIZED','EXPIRED','RELEASED','PLACED','DISMISSED','REJECTED','HISTORIC')`;

interface BetDbRow { id: string; created_at: string; source_channel: string | null; data_json: string; result: string | null; result_source: string | null; summary: string | null; starts_at: string | null; tip_odds: number | null; combined_odds: number | null }

const betOf = (r: BetDbRow): Bet | undefined => {
  try {
    const d = JSON.parse(r.data_json) as { bet?: Bet; legs?: Leg[] };
    const b = (d.bet ?? d) as Bet;
    return b?.legs?.length ? b : undefined;
  } catch {
    return undefined;
  }
};

const fmtDate = (iso: string, tz = process.env.QB_TIMEZONE || 'America/Mexico_City') => new Intl.DateTimeFormat('es-MX', { timeZone: tz, day: 'numeric', month: 'short' }).format(new Date(iso));

export function listPicks(store: Store, opts: { since?: string; channel?: string; onlyEnabled?: boolean } = {}): PickRow[] {
  const rows = store.all<BetDbRow>(
    `SELECT id, created_at, source_channel, data_json, result, result_source, summary, starts_at, tip_odds, combined_odds FROM bets
     WHERE status IN ${PICK_STATUSES} AND id NOT LIKE 'pr-%' AND created_at >= ? ${opts.onlyEnabled ? 'AND source_channel IN (SELECT title FROM tg_chats WHERE enabled = 1)' : ''} ORDER BY created_at`, opts.since ?? '2000-01-01');
  const ch = opts.channel?.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return rows
    .filter((r) => !ch || (r.source_channel ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(ch))
    .map((r) => {
      const b = betOf(r);
      const pick = b ? b.legs.map((l) => `${legEventText(l)} — ${legLabel(l)}`).join(' + ') : (r.summary ?? '?');
      const odds = r.combined_odds ?? r.tip_odds;
      const teams = b ? [...new Set(b.legs.flatMap((l) => [l.event.home, l.event.away, ...(l.event.participants ?? []), l.selection.team]).filter((x): x is string => !!x))] : [];
      return { id: r.id, date: r.created_at, channel: r.source_channel ?? '?', pick, ...(odds ? { odds: odds.toFixed(2) } : {}), result: (r.result as PickRow['result']) ?? null, source: r.result_source, teams };
    });
}

const ICON: Record<string, string> = { won: '✅', lost: '❌', void: '↩️' };
export const pickLine = (p: PickRow, withId = false) => `${ICON[p.result ?? ''] ?? '⏳'} ${fmtDate(p.date)} · ${p.channel} · ${p.pick}${p.odds ? ` @${p.odds}` : ''}${withId && !p.result ? ` [${p.id}]` : ''}`;

// ── CSV (para llenar resultados a mano) ─────────────────────────────────────────────────────────────────────
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export function toCsv(rows: PickRow[]): string {
  const head = 'id,fecha,canal,pick,cuota,resultado';
  const res = (r: PickRow['result']) => (r === 'won' ? 'ganada' : r === 'lost' ? 'perdida' : r === 'void' ? 'nula' : '');
  return [head, ...rows.map((r) => [r.id, r.date.slice(0, 10), r.channel, r.pick, r.odds ?? '', res(r.result)].map(csvCell).join(','))].join('\n') + '\n';
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((x) => x.trim()));
}

/** «ganada / ganado / won / ✅ / g» → won; «perdida / lost / ❌ / p» → lost; «nula / void / ↩️ / n» → void. */
export function parseVerdict(s: string): 'won' | 'lost' | 'void' | undefined {
  const t = s.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/^(ganad[oa]|won|win|g|si|✅)$/u.test(t) || t.includes('✅')) return 'won';
  if (/^(perdid[oa]|lost|loss|p|no|❌)$/u.test(t) || t.includes('❌')) return 'lost';
  if (/^(nul[oa]|void|push|devuelta|n|↩️)$/u.test(t)) return 'void';
  return undefined;
}

export function importCsv(bets: BetStore, file: string): { applied: number; skipped: number } {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const head = rows.shift()?.map((h) => h.trim().toLowerCase()) ?? [];
  const iId = head.indexOf('id');
  const iRes = head.indexOf('resultado');
  if (iId < 0 || iRes < 0) throw new Error('el CSV necesita las columnas «id» y «resultado» (genéralo con qb picks --csv)');
  let applied = 0;
  let skipped = 0;
  for (const r of rows) {
    const v = parseVerdict(r[iRes] ?? '');
    if (!v || !r[iId]) { skipped++; continue; }
    bets.setResult(r[iId]!.trim(), v, 'manual');
    applied++;
  }
  return { applied, skipped };
}

// ── SofaScore: encontrar el partido y calificar ──────────────────────────────────────────────────────────────
const SLUG: Record<string, string> = { soccer: 'football', basketball: 'basketball' };

interface SsTeam { id: number; name: string }
interface SsScore { current?: number; display?: number; normaltime?: number; period1?: number }
interface SsEvent { id: number; startTimestamp: number; homeTeam: SsTeam; awayTeam: SsTeam; homeScore?: SsScore; awayScore?: SsScore; status?: { type?: string } }

/** Goles de los 90' (sin prórroga ni penales): normaltime, luego display, luego current (que suma la tanda). */
const ft = (s?: SsScore) => s?.normaltime ?? s?.display ?? s?.current;

async function json<T>(get: WebGet, path: string): Promise<T | undefined> {
  const r = await get(path).catch(() => undefined);
  return r && r.status === 200 ? (r.json as T) : undefined;
}

/** El partido terminado de `leg` en SofaScore, buscado por el equipo y confirmado con el rival y la fecha. */
export async function findFinished(get: WebGet, leg: Leg, refMs: number): Promise<{ ev: SsEvent; swapped: boolean } | undefined> {
  const slug = SLUG[leg.sport];
  const home = leg.event.home ?? leg.event.participants?.[0] ?? leg.selection.team;
  const away = leg.event.away ?? leg.event.participants?.[1];
  if (!slug || !home) return undefined;
  const search = await json<{ results?: Array<{ type?: string; entity?: SsTeam & { sport?: { slug?: string }; gender?: string } }> }>(get, `/api/v1/search/all?q=${encodeURIComponent(home)}`);
  const teams = (search?.results ?? [])
    .filter((r) => r.type === 'team' && r.entity?.sport?.slug === slug && (r.entity.gender ?? 'M') === 'M')
    .map((r) => ({ t: r.entity!, s: teamScore(home, r.entity!.name) }))
    .filter((x) => x.s >= 0.5)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3);
  for (const { t } of teams) {
    const last = await json<{ events?: SsEvent[] }>(get, `/api/v1/team/${t.id}/events/last/0`);
    const cands = (last?.events ?? []).filter((e) => e.status?.type === 'finished' && e.startTimestamp * 1000 >= refMs - 12 * 3600_000 && e.startTimestamp * 1000 <= refMs + 4 * 86_400_000);
    const opp = (e: SsEvent) => (e.homeTeam.id === t.id ? e.awayTeam : e.homeTeam);
    const ev = away ? cands.find((e) => teamScore(away, opp(e).name) >= 0.5) : cands.sort((a, b) => a.startTimestamp - b.startTimestamp)[0];
    if (ev) return { ev, swapped: ev.awayTeam.id === t.id };
  }
  return undefined;
}

async function corners(get: WebGet, eventId: number): Promise<{ home: number; away: number } | undefined> {
  const st = await json<{ statistics?: Array<{ period?: string; groups?: Array<{ statisticsItems?: Array<{ key?: string; homeValue?: number; awayValue?: number }> }> }> }>(get, `/api/v1/event/${eventId}/statistics`);
  const all = st?.statistics?.find((p) => p.period === 'ALL');
  const it = all?.groups?.flatMap((g) => g.statisticsItems ?? []).find((i) => i.key === 'cornerKicks');
  return it && typeof it.homeValue === 'number' && typeof it.awayValue === 'number' ? { home: it.homeValue, away: it.awayValue } : undefined;
}

export async function settlePick(get: WebGet, bet: Bet, refIso: string): Promise<{ verdict: LegVerdict; detail: string }> {
  const out: LegVerdict[] = [];
  const details: string[] = [];
  for (const leg of bet.legs) {
    const ref = Date.parse(leg.event.startTime ?? refIso);
    const f = await findFinished(get, leg, ref);
    if (!f) { out.push('unknown'); details.push(`${legEventText(leg)}: no encontré el partido terminado`); continue; }
    const { ev, swapped } = f;
    const h = ft(ev.homeScore);
    const a = ft(ev.awayScore);
    if (h === undefined || a === undefined) { out.push('unknown'); details.push(`${ev.homeTeam.name}–${ev.awayTeam.name}: sin marcador`); continue; }
    const fh = ev.homeScore?.period1 !== undefined && ev.awayScore?.period1 !== undefined ? { home: ev.homeScore.period1, away: ev.awayScore.period1 } : undefined;
    const m: MatchScore = { home: h, away: a, ...(fh ? { firstHalf: fh } : {}), homeName: ev.homeTeam.name, awayName: ev.awayTeam.name };
    if (leg.market.kind === 'corners_total') { const c = await corners(get, ev.id); if (c) m.corners = c; }
    const ourHome = swapped ? ev.awayTeam.name : ev.homeTeam.name;
    const ourAway = swapped ? ev.homeTeam.name : ev.awayTeam.name;
    const r = settleLeg(leg, m, { swapped, nameIs: (w, side) => teamScore(w, side === 'home' ? ourHome : ourAway) > 0 });
    out.push(r.verdict);
    details.push(`${legLabel(leg)}: ${r.detail}`);
  }
  return { verdict: combine(out), detail: details.join(' · ') };
}

/** Califica los picks sin resultado cuyo partido ya debió terminar (≥ 3 h después del mensaje). Un fallo no detiene la corrida. */
export async function verifyPicks(get: WebGet, store: Store, bets: BetStore, opts: { since?: string; limit?: number; now?: number; onProgress?: (line: string) => void } = {}): Promise<{ checked: number; settled: number; unknown: number }> {
  const before = new Date((opts.now ?? Date.now()) - 3 * 3600_000).toISOString();
  const rows = store.all<BetDbRow>(
    `SELECT id, created_at, source_channel, data_json, result, result_source, summary, starts_at, tip_odds, combined_odds FROM bets
     WHERE status IN ${PICK_STATUSES} AND id NOT LIKE 'pr-%' AND result IS NULL AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?`,
    opts.since ?? '2000-01-01', before, opts.limit ?? 60);
  let settled = 0;
  let unknown = 0;
  for (const r of rows) {
    const b = betOf(r);
    if (!b) continue;
    const s = await settlePick(get, b, r.starts_at ?? r.created_at).catch((e: unknown) => ({ verdict: 'unknown' as const, detail: e instanceof Error ? e.message : String(e) }));
    if (s.verdict === 'unknown') unknown++;
    else { bets.setResult(r.id, s.verdict, 'sofascore'); settled++; }
    bets.log(r.id, 'result_checked', { verdict: s.verdict, detail: s.detail, source: 'sofascore' });
    opts.onProgress?.(`${ICON[s.verdict] ?? '❔'} ${fmtDate(r.created_at)} · ${r.source_channel ?? '?'} · ${s.detail.slice(0, 160)}`);
  }
  return { checked: rows.length, settled, unknown };
}

// ── ¿Qué dijo el canal de cada pick? ────────────────────────────────────────────────────────────────────────
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const STOPW = new Set(['real', 'club', 'atletico', 'deportivo', 'united', 'city', 'sporting', 'union', 'the', 'los', 'las', 'del', 'fc', 'cf', 'sc']);
/** Palabras distintivas de un equipo («Real Madrid» → «madrid»; «MIL Bucks» → «bucks»). */
const keyWords = (team: string) => fold(team).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOPW.has(w));

/**
 * Cruza cada pick con los mensajes de resultado del MISMO canal en las 60 h siguientes (texto y OCR de capturas): si alguno nombra a
 * uno de sus equipos, lo que ese mensaje reporta (✅/❌, GANADOR/PERDIDA, «hoy toca fallar»…) es lo que el canal dijo del pick.
 * Si nada lo nombra y ya pasaron 60 h → «silence». 60 h porque hay canales que mandan la captura ganadora día y medio después.
 */
export async function attachReports(store: Store, picks: PickRow[], now = Date.now()): Promise<PickRow[]> {
  const { outcomesOf, SETTLED_WIN, SETTLED_LOSS } = await import('../risk/channel-stakes.js');
  const msgs = store.all<{ title: string | null; date: string; text: string | null; ocr_text: string | null; classification: string | null }>(
    `SELECT c.title, m.date, m.text, m.ocr_text, m.classification FROM tg_messages m JOIN tg_chats c USING(chat_id)
     WHERE m.date >= ? AND (m.classification IN ('RESULT', 'IMAGE', 'FRAGMENT', 'CHATTER', 'PROMO') OR m.ocr_text IS NOT NULL) ORDER BY m.date`,
    picks[0]?.date ?? new Date(now).toISOString());
  const byChannel = new Map<string, typeof msgs>();
  for (const m of msgs) {
    const k = m.title ?? '';
    const resultish = m.classification === 'RESULT' || (m.ocr_text && (SETTLED_WIN.test(m.ocr_text) || SETTLED_LOSS.test(m.ocr_text))) || /✅|❌|💔|toca fallar|no pudo ser|se nos (fue|va)/iu.test(m.text ?? '');
    if (!resultish) continue;
    byChannel.set(k, [...(byChannel.get(k) ?? []), m]);
  }
  const H60 = 60 * 3600_000;
  return picks.map((p) => {
    const t0 = Date.parse(p.date);
    const words = (p.teams ?? []).flatMap(keyWords);
    const hit = words.length
      ? (byChannel.get(p.channel) ?? []).find((m) => {
          const t = Date.parse(m.date);
          if (t <= t0 || t > t0 + H60) return false;
          const hay = fold(`${m.text ?? ''} ${m.ocr_text ?? ''}`);
          return words.some((w) => hay.includes(w));
        })
      : undefined;
    let reported: PickRow['reported'] = now - t0 < H60 ? 'pending' : 'silence';
    if (hit) {
      const o = outcomesOf(hit.text ?? '', hit.ocr_text ?? '');
      reported = o.some((x) => x.o === 'L') && !o.some((x) => x.o === 'W') ? 'L' : o.length ? 'W' : reported;
    }
    return { ...p, reported };
  });
}

const REP: Record<string, string> = { W: '✅ reportó ganado', L: '❌ reportó perdido', silence: '🤐 silencio', pending: '⏳ aún no' };
const VER: Record<string, string> = { won: '✅ ganado', lost: '❌ perdido', void: '↩️ nulo' };

/** CSV pick por pick: fecha, canal, pick, cuota, resultado real (SofaScore/manual) y lo que dijo el canal. */
export function picksCsv(rows: PickRow[]): string {
  const head = ['Fecha', 'Canal', 'Pick', 'Cuota', 'Resultado real', 'Lo que dijo el canal', 'id'];
  return '\uFEFF' + [head, ...rows.map((r) => [r.date.slice(0, 10), r.channel, r.pick, r.odds ?? '', VER[r.result ?? ''] ?? '⏳ sin resultado', REP[r.reported ?? ''] ?? '', r.id])].map((x) => x.map((v) => csvCell(String(v))).join(',')).join('\n') + '\n';
}
