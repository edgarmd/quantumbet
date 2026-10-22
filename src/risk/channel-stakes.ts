/**
 * Récord por canal + monto sugerido por pick (2026-10-21).
 *
 * RÉCORD — no hay resultados verificados de casi ningún pick, así que se cuenta lo que el CANAL reporta: mensajes de resultado
 * (✅/✔️ = acierto · ❌/💔/✖️ = fallo, una por línea calificada) y capturas de boletos resueltos (GANADOR/Ganada vs PERDIDA).
 * Es optimista por naturaleza (los tipsters publican más lo que ganan): se muestra siempre como «reportado».
 *
 * MONTO — tres niveles fijos (plan del día: `qb plan monto 20`, `qb plan stakazo 150`):
 *   normal = base · alto = base × 1.5 · stakazo = fijo
 * El nivel sale de comparar el stake del pick con la escala de ESE canal (uno usa 1–10, otro 1–100, otro 500) o de la palabra
 * «stakazo / all in / máximo». El récord solo puede BAJAR el monto (mala racha o récord flojo), nunca subirlo: no exponer de más.
 */
import type { Store } from '../store/db.js';

export interface StakeConfig {
  /** MXN por pick normal. */
  base: number;
  /** MXN fijos para un stakazo. */
  stakazo: number;
}
export const DEFAULT_STAKES: StakeConfig = { base: 20, stakazo: 150 };

export type Outcome = 'W' | 'L';
export interface ChannelRecord {
  channel: string;
  wins: number;
  losses: number;
  /** Por deporte (⚽ 🏀 🎾 ⚾ 🏈 🏒 🎮 o «?»). */
  bySport: Record<string, { wins: number; losses: number }>;
  /** Últimos resultados reportados, el más reciente al final. */
  recent: Outcome[];
  /** Stakes que el canal suele poner (para su escala). */
  stakes: number[];
  picks: number;
  /** Resultados VERIFICADOS por QuantumBet (bets.result), no lo que dice el canal. */
  verified: { wins: number; losses: number };
}

const SPORTS: Array<[RegExp, string]> = [
  [/⚽|\b(futbol|soccer|liga|champions|premier|laliga|goles?|corners?|córners?)\b/i, '⚽'],
  [/🏀|\b(basket|baloncesto|nba|euroliga|eurocup|acb|puntos)\b/i, '🏀'],
  [/🎾|\b(tenis|atp|wta|set|juegos)\b/i, '🎾'],
  [/⚾|\b(beisbol|béisbol|mlb)\b/i, '⚾'],
  [/🏈|\b(nfl|americano)\b/i, '🏈'],
  [/🏒|\b(nhl|hockey)\b/i, '🏒'],
  [/🎮|\b(esports?|lol|csgo|cs2|valorant|dota)\b/i, '🎮'],
];
const sportOf = (t: string) => SPORTS.find(([re]) => re.test(t))?.[1] ?? '?';

const WIN_LINE = /^\s*[•▫️-]?\s*(✅|✔️|☑️)/u;
const LOSS_LINE = /^\s*[•▫️-]?\s*(❌|💔|✖️)/u;
const WIN_WORD = /\b(acertad[oa]|ganad[oa]|green|verde|cobrad[oa]|dentro)\b|✅|✔️/iu;
const LOSS_WORD = /\b(fallad[oa]|perdid[oa]|rojo|en rojo|se nos fue|se nos va|toca marcar el rojo|toca(?:ba)? fallar|toc[oó] fallar|no pudo ser|fallamos|perdimos|no (?:entr[oó]|sali[oó])|nos meten en el ultimo|nos meten en el último|mala mia|mala mía)\b|❌|💔|✖️/iu;
export const SETTLED_WIN = /^\s*(GANADOR|GANADA|GANADO)\s*$|^\s*Ganad[ao]\b/m;
export const SETTLED_LOSS = /^\s*(PERDIDA|PERDIDO|LOST)\s*$|^\s*Perdid[ao]\b/m;

/** Resultados que reporta UN mensaje: una por línea calificada; si no hay lista, uno por el tono del mensaje; boletos por OCR. */
export function outcomesOf(text: string, ocr = ''): Array<{ o: Outcome; sport: string }> {
  const out: Array<{ o: Outcome; sport: string }> = [];
  const lines = text.split('\n');
  const listed = lines.filter((l) => WIN_LINE.test(l) || LOSS_LINE.test(l));
  // «✅✅✅ STAKE 10 ACERTADO ✅✅✅» es UN acierto, no seis: la lista cuenta solo si hay ≥ 2 líneas calificadas distintas
  if (listed.length >= 2 && new Set(listed.map((l) => l.trim())).size >= 2) {
    for (const l of listed) out.push({ o: LOSS_LINE.test(l) ? 'L' : 'W', sport: sportOf(l) === '?' ? sportOf(text) : sportOf(l) });
    return out;
  }
  if (ocr && (SETTLED_WIN.test(ocr) || SETTLED_LOSS.test(ocr))) return [{ o: SETTLED_LOSS.test(ocr) ? 'L' : 'W', sport: sportOf(`${text} ${ocr}`) }];
  const loss = LOSS_WORD.test(text);
  const win = WIN_WORD.test(text);
  if (loss !== win) out.push({ o: loss ? 'L' : 'W', sport: sportOf(text) });
  return out;
}

const STAKE_NUM = /\bstake\s*:?\s*(\d{1,3})(?:\s*(?:\/|sobre)\s*(?:10|🔟))?/i;
export const stakeNumber = (t: string | null | undefined): number | undefined => {
  const m = t?.match(STAKE_NUM);
  return m ? Number(m[1]) : undefined;
};
const STAKAZO = /\b(stakazo|stake (maximo|máximo|all in)|all in|stake 500)\b/i;

/** Lee el historial guardado (tg_messages + bets) y arma el récord de cada canal. Solo lectura. */
export function channelRecords(store: Store, opts: { since?: string; onlyEnabled?: boolean } = {}): ChannelRecord[] {
  const since = opts.since ?? '2000-01-01';
  const rows = store.all<{ title: string | null; chat_id: string; text: string | null; ocr_text: string | null; classification: string | null; date: string }>(
    `SELECT c.title, m.chat_id, m.text, m.ocr_text, m.classification, m.date FROM tg_messages m JOIN tg_chats c ON c.chat_id = m.chat_id
     WHERE m.date >= ? ${opts.onlyEnabled ? 'AND c.enabled = 1' : ''} ORDER BY m.date`, since,
  );
  const by = new Map<string, ChannelRecord>();
  const seen = new Set<string>();
  const rec = (ch: string) => {
    let r = by.get(ch);
    if (!r) by.set(ch, (r = { channel: ch, wins: 0, losses: 0, bySport: {}, recent: [], stakes: [], picks: 0, verified: { wins: 0, losses: 0 } }));
    return r;
  };
  for (const m of rows) {
    const ch = m.title ?? m.chat_id;
    const text = m.text ?? '';
    const n = stakeNumber(text);
    if (n && m.classification !== 'RESULT') rec(ch).stakes.push(n);
    if (m.classification === 'BET') rec(ch).picks++;
    const resultish = m.classification === 'RESULT' || (m.ocr_text && (SETTLED_WIN.test(m.ocr_text) || SETTLED_LOSS.test(m.ocr_text)));
    if (!resultish) continue;
    const key = `${ch}|${text.trim().slice(0, 200)}|${(m.ocr_text ?? '').slice(0, 120)}`;
    if (seen.has(key)) continue; // reenvíos idénticos
    seen.add(key);
    for (const { o, sport } of outcomesOf(text, m.ocr_text ?? '')) {
      const r = rec(ch);
      if (o === 'W') r.wins++; else r.losses++;
      const s = (r.bySport[sport] ??= { wins: 0, losses: 0 });
      if (o === 'W') s.wins++; else s.losses++;
      r.recent.push(o);
    }
  }
  const enabled = opts.onlyEnabled ? new Set(store.all<{ title: string }>('SELECT title FROM tg_chats WHERE enabled = 1').map((r) => r.title)) : undefined;
  for (const v of store.all<{ ch: string | null; result: string }>(`SELECT source_channel AS ch, result FROM bets WHERE result IN ('won', 'lost') AND id NOT LIKE 'pr-%' AND created_at >= ?`, since)) {
    if (!v.ch || (enabled && !enabled.has(v.ch))) continue;
    const r = rec(v.ch);
    if (v.result === 'won') r.verified.wins++; else r.verified.losses++;
  }
  for (const r of by.values()) r.recent = r.recent.slice(-10);
  return [...by.values()].filter((r) => r.wins + r.losses + r.picks > 0).sort((a, b) => b.wins + b.losses - (a.wins + a.losses));
}

const median = (xs: number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export interface StakeSuggestion {
  amount: number;
  tier: 'normal' | 'alto' | 'stakazo';
  /** Una línea corta para la tarjeta: «stakazo · canal 16/18 ✅ (89 %)». */
  why: string;
}

/** Tasa de acierto suavizada (prior de 5 aciertos y 5 fallos: con pocos datos se queda cerca de 50 %). */
export const smoothedRate = (r: Pick<ChannelRecord, 'wins' | 'losses'>) => (r.wins + 5) / (r.wins + r.losses + 10);
/** ¿Mala racha? 2 o más fallos en los últimos 3 resultados reportados. */
export const badStreak = (r: Pick<ChannelRecord, 'recent'>) => r.recent.slice(-3).filter((o) => o === 'L').length >= 2;

export function suggestStake(text: string, stakeRaw: string | null | undefined, record: ChannelRecord | undefined, cfg: StakeConfig = DEFAULT_STAKES): StakeSuggestion {
  const n = stakeNumber(stakeRaw) ?? stakeNumber(text);
  const typical = median(record?.stakes ?? []);
  const tier: StakeSuggestion['tier'] = STAKAZO.test(`${stakeRaw ?? ''} ${text}`) || (n && typical && n >= typical * 3) ? 'stakazo' : n && typical && n > typical * 1.3 ? 'alto' : 'normal';
  let amount = tier === 'stakazo' ? cfg.stakazo : tier === 'alto' ? cfg.base * 1.5 : cfg.base;
  const notes: string[] = [tier];
  // Solo BAJA, nunca sube: (1) nuestro récord verificado flojo (≥ 5 resueltos), (2) mala racha que el propio canal reconoce.
  // Lo que el canal presume no cuenta a favor: casi todos publican solo lo que ganan.
  const v = record?.verified;
  const down = tier === 'stakazo' ? cfg.base * 1.5 : amount * 0.5;
  if (v && v.wins + v.losses >= 5) {
    notes.push(`verificado ${v.wins}/${v.wins + v.losses}`);
    if (smoothedRate(v) < 0.55) { amount = down; notes.push('récord flojo ↓'); }
  }
  if (record && badStreak(record) && amount > down) { amount = down; notes.push('mala racha ↓'); }
  if (record && record.wins + record.losses >= 5) notes.push(`reporta ${record.wins}/${record.wins + record.losses} ✅${record.losses === 0 ? ' (no publica fallos)' : ''}`);
  return { amount: Math.max(5, Math.round(amount / 5) * 5), tier, why: notes.join(' · ') };
}

/** Tabla para `qb canales` y /canales. */
export function recordLines(records: ChannelRecord[], cfg: StakeConfig = DEFAULT_STAKES): string[] {
  const out = [`Récord reportado por cada canal (lo que el canal publica) · monto: normal $${cfg.base} · alto $${cfg.base * 1.5} · stakazo $${cfg.stakazo}`];
  for (const r of records) {
    const total = r.wins + r.losses;
    const pct = total ? ` (${Math.round((100 * r.wins) / total)} %)` : '';
    const sports = Object.entries(r.bySport).filter(([s]) => s !== '?').sort((a, b) => b[1].wins + b[1].losses - (a[1].wins + a[1].losses)).map(([s, x]) => `${s} ${x.wins}/${x.wins + x.losses}`).join(' · ');
    const streak = r.recent.length ? ` · últimos ${r.recent.slice(-5).map((o) => (o === 'W' ? '✅' : '❌')).join('')}` : '';
    const flag = total >= 5 && badStreak(r) ? ' ⚠️ mala racha' : total >= 10 && r.losses === 0 ? ' · no publica fallos' : '';
    const vt = r.verified.wins + r.verified.losses;
    const vPct = vt ? Math.round((100 * r.verified.wins) / vt) : 0;
    // la prueba de si un canal infla: lo que publica contra lo que de verdad pasó (con ≥ 5 resueltos)
    const inflates = vt >= 5 && total >= 5 && (100 * r.wins) / total - vPct >= 20;
    const ver = vt ? ` · verificado ${r.verified.wins}/${vt} (${vPct} %)${inflates ? ' ⚠️ infla' : ''}` : '';
    out.push(`• ${r.channel}: ${total ? `${r.wins}/${total} ✅${pct}` : 'sin resultados'}${sports ? ` · ${sports}` : ''}${streak}${flag}${ver}${median(r.stakes) ? ` · stake típico ${median(r.stakes)}` : ''}`);
  }
  out.push('', 'Reportado = lo que el canal publica (casi nadie publica sus fallos). Verificado = calificado con el marcador real (qb picks verificar).', 'El monto solo baja con mala racha o con récord verificado flojo.');
  return out;
}

export interface ChannelPickStats { total: number; won: number; lost: number; void: number; silence: number; lostAdmitted: number; lostSilent: number; silenceVerified: number; silenceLost: number }
export const emptyPickStats = (): ChannelPickStats => ({ total: 0, won: 0, lost: 0, void: 0, silence: 0, lostAdmitted: 0, lostSilent: 0, silenceVerified: 0, silenceLost: 0 });

/** CSV del mes por canal (con BOM para que Excel/Numbers muestren bien los emojis). */
export function recordsCsv(records: ChannelRecord[], picksBy: Map<string, ChannelPickStats>): string {
  const cell = (s: string | number) => { const t = String(s); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const pct = (w: number, n: number) => (n ? `${Math.round((100 * w) / n)} %` : '—');
  const head = ['Canal', 'Picks', '✅ Ganados (real)', '❌ Perdidos (real)', '↩️ Nulos', '⏳ Sin resultado', '% acierto real', '✅ Ganados que publica', '❌ Fallos que publica', '% que presume', '🤐 Picks de los que no dijo nada', '❌ Perdidos que reconoció', '❌ Perdidos que calló', '¿Su silencio = perdió?', 'Últimos que publica', 'Diagnóstico'];
  const names = new Set([...records.map((r) => r.channel), ...picksBy.keys()]);
  const rows = [...names].map((ch) => {
    const r = records.find((x) => x.channel === ch) ?? { channel: ch, wins: 0, losses: 0, bySport: {}, recent: [], stakes: [], picks: 0, verified: { wins: 0, losses: 0 } };
    const p = picksBy.get(ch) ?? emptyPickStats();
    const v = p.won + p.lost;
    const rep = r.wins + r.losses;
    const silenceRule = p.silenceVerified >= 3 ? `${pct(p.silenceLost, p.silenceVerified)} de las veces (${p.silenceLost}/${p.silenceVerified})` : 'pocos datos';
    const diag = v >= 5 && rep >= 5 && (100 * r.wins) / rep - (100 * p.won) / v >= 20 ? '⚠️ infla su récord'
      : rep >= 5 && badStreak(r) ? '⚠️ mala racha'
      : v >= 5 && p.won / v >= 0.6 ? `✅ cumple${p.lostSilent > p.lostAdmitted ? ' (pero calla sus fallos)' : ''}`
      : v >= 5 ? '❌ flojo'
      : rep >= 10 && r.losses === 0 ? 'no publica fallos · faltan verificados'
      : 'pocos datos verificados';
    return [ch, p.total, p.won, p.lost, p.void, p.total - p.won - p.lost - p.void, pct(p.won, v), r.wins, r.losses, pct(r.wins, rep), p.silence, p.lostAdmitted, p.lostSilent, silenceRule, r.recent.slice(-5).map((o) => (o === 'W' ? '✅' : '❌')).join(''), diag];
  });
  rows.sort((a, b) => Number(b[1]) - Number(a[1]));
  return '\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
