/**
 * Tarjetas del bot de Telegram (HTML), estilo limpio (2026-10-21): una idea por línea, jerarquía clara (canal → partido → pick →
 * cuota → monto), separadores finos y lo secundario en cursiva. Todo en español; los motivos técnicos no se muestran.
 *
 *   📢 OLIMPIA BASKET · reporta 23/23 ✅
 *
 *   🏀 MIL Bucks @ WAS Wizards
 *   🕔 17:00 · NBA
 *
 *   🎯 MIL Bucks +8.5
 *   Hándicap (incl. prórroga)
 *   ─────────────
 *   💰 Playdoit 1.51 ✓
 *   💵 $20 · normal
 */
import { formatOdds, parseOddsText } from '../altenar/odds.js';
import { legEventText, type Bet, type Leg } from '../model/bet.js';
import { KIND_LABEL, PERIOD_LABEL, selectionLabel, TEAM_SCOPED_KINDS } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import { escapeHtml } from '../notify/notifier.js';

export const SPORT_ICON: Record<string, string> = { soccer: '⚽', basketball: '🏀', tennis: '🎾', baseball: '⚾', american_football: '🏈', ice_hockey: '🏒' };
export const RULE = '<i>─────────────</i>';
const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export const hhmm = (iso?: string | null) => (iso ? new Intl.DateTimeFormat('es-MX', { timeZone: process.env.QB_TIMEZONE || 'America/Mexico_City', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '');

/** Motivos internos del validador (rutas de campos, inglés de zod): nunca al chat. */
const TECHNICAL = /\b(event: need|legs\.\d|event\.(home|away)|String must contain|JSON)\b/i;
const KIND_ES = (k: string) => (KIND_LABEL as Record<string, string>)[k]?.toLowerCase() ?? k;
/** Las notas del normalizador (en inglés, para el registro) dichas en español para el aviso. */
const SPANISH: Array<[RegExp, (...m: string[]) => string]> = [
  [/LLM line (\S+) ≠ (\S+)/, (_, a, b) => `la IA leyó la línea ${a} y el texto dice ${b}`],
  [/LLM read (\w+), rules read (\w+)/, (_, a, b) => `la IA lo leyó como ${KIND_ES(a)} y el texto como ${KIND_ES(b)}`],
  [/LLM side (\S+) ≠ (\S+)/, () => 'la IA leyó el otro lado de la apuesta'],
  [/LLM period (\S+) (?:≠ (\S+)|not in the text)/, () => 'la IA leyó otro periodo (tiempo/mitad) del que dice el texto'],
  [/total read as team total of "([^"]+)"/, (_, t) => `el total parece ser solo de ${t}`],
  [/inferred (\w+) \(rule [^)]*\) without confirmation/, (_, k) => `se dedujo ${KIND_ES(k)} sin confirmarlo`],
  // notas de src/markets (rules.ts / normalizer.ts), en inglés para el registro
  [/(?:double chance |european handicap )?side taken from the named team$/, () => 'no dice si el equipo es local o visita: se tomó por su nombre'],
  [/side \S+→\S+ from team "([^"]+)"$/, (_, t) => `el lado se tomó del equipo nombrado (${t})`],
  [/HT\/FT without a readable pair$/, () => 'medio tiempo/final sin un resultado legible'],
  [/period "([^"]+)" not supported$/, (_, p) => `el periodo «${p}» no se maneja`],
  [/set winner without set number$/, () => 'ganador de set sin decir qué set'],
  [/shots of a player .* not supported$/, () => 'los remates de un jugador no se manejan'],
  [/goalscorer without player name$/, () => 'goleador sin nombre del jugador'],
  [/several player stats in one selection.*$/, () => 'varias estadísticas de jugador juntas: no se manejan'],
  [/handicap without team$/, () => 'hándicap sin equipo'],
  [/total without over\/under$/, () => 'total sin decir más o menos'],
  [/score read without knowing which side it refers to$/, () => 'marcador sin saber de qué lado es'],
  [/alias "([^"]+)" → (\w+) but the selection reads as (\w+)$/, (_, a, k1, k2) => `«${a}» suele ser ${KIND_ES(k1)}, pero la selección se lee como ${KIND_ES(k2)}`],
  [/market of team "([^"]+)" \(from the AI\)$/, (_, t) => `mercado del equipo ${t} (según la IA)`],
  [/"([^"]+)" looks like "([^"]+)" \((\w+)\) — needs validation$/, (_, a, b, k) => `«${a}» se parece a «${b}» (${KIND_ES(k)}): falta confirmarlo`],
];
const toSpanish = (r: string) => SPANISH.reduce((t, [re, f]) => t.replace(re, (...m: string[]) => f(...m)), r);
/** Lo que siga en inglés tras traducir es una nota interna: no va al chat (2026-11-16: «side taken from the named team», tarjeta 49966). */
const ENGLISH = /\b(the|without|from|taken|supported|needs|should|found|missing|unknown|of|and|but|looks|reads?|named|side|with|by|is|are|was|picked|listed|to)\b/i;
export const cleanReasons = (reasons: string[] = [], max = 3) =>
  reasons.map(toSpanish).filter((r) => r && !TECHNICAL.test(r) && !/\bLLM\b/.test(r) && !ENGLISH.test(r)).slice(0, max).map((r) => (r.length > 110 ? `${r.slice(0, 107)}…` : r));

/**
 * La cuota que escribió el tipster, siempre en decimal con 2 decimales: «1.600» → 1.60, «-110» → 1.91, «+150» → 2.50, «5/2» → 3.50.
 * Si no se entiende con certeza, undefined (no se muestra un texto crudo que podría ser americano).
 */
export function tipOdds(raw: string | null | undefined): string | undefined {
  const t = raw?.trim();
  if (!t) return undefined;
  const p = parseOddsText(t) ?? parseOddsText(t.match(/[+-]\d{3,5}(?!\d)|\d+[.,]\d+|\d+\/\d+/)?.[0]);
  if (!p) return undefined;
  return formatOdds(p.format === 'decimal' ? p.decimal : Math.round(p.decimal * 100) / 100, 'decimal');
}

/** Lo que quede en inglés de las etiquetas canónicas («Over 2.5», «Yes») → español. */
const es = (t: string) => t.replace(/\bOver\b/g, 'Más de').replace(/\bUnder\b/g, 'Menos de').replace(/\bYes\b/g, 'Sí').replace(/\bDraw\b/g, 'Empate').replace(/\bHome\b/g, 'Local').replace(/\bAway\b/g, 'Visita');

/** De qué equipo es un mercado de equipo (total, remates, portería a cero…), con el nombre que dio el canal. */
function teamOf(leg: Leg): string | undefined {
  if (!TEAM_SCOPED_KINDS.has(leg.market.kind)) return undefined;
  const t = leg.market.team ?? (leg.selection.side === 'home' || leg.selection.side === 'away' ? leg.selection.side : undefined);
  return (t ? leg.event[t] : undefined) ?? leg.selection.team ?? undefined;
}

/** Qué se cuenta en un más/menos, para que el pick diga «Más de 2.5 goles» y no solo «Más de 2.5». */
const UNIT: Partial<Record<string, string>> = {
  corners_total: 'córners', team_corners: 'córners', cards_total: 'tarjetas', team_cards: 'tarjetas',
  shots_on_target_total: 'remates a puerta', team_shots_on_target: 'remates a puerta', shots_total: 'remates', team_shots: 'remates',
};
const SPORT_UNIT: Partial<Record<string, string>> = { soccer: 'goles', ice_hockey: 'goles', basketball: 'puntos', american_football: 'puntos', tennis: 'juegos', baseball: 'carreras' };
const unitOf = (leg: Leg) => UNIT[leg.market.kind] ?? (leg.market.kind === 'total' || leg.market.kind === 'team_total' ? SPORT_UNIT[leg.sport] : undefined);

/** El pick de una pierna en dos partes: lo que se apuesta (negritas) y el mercado (cursiva). En los de un equipo, el equipo va en el pick. */
export function legParts(leg: Leg, resolved?: BetResult['legs'][number]['resolved']): { pick: string; market: string } {
  const team = teamOf(leg);
  const unit = unitOf(leg);
  const withUnit = (sel: string) => (unit && /(más|menos) de [\d.,]+$/i.test(sel) ? `${sel} ${unit}` : sel);
  const withTeam = (raw: string) => {
    const sel = withUnit(raw);
    return team && sel && !sel.toLowerCase().includes(team.toLowerCase()) ? `${team} ${/^(Más|Menos) /.test(sel) ? sel[0]!.toLowerCase() + sel.slice(1) : sel}` : sel;
  };
  if (resolved) return { pick: withTeam(es(resolved.selection.name)), market: resolved.market.name.replace(/\s+/g, ' ') };
  const p = PERIOD_LABEL[leg.market.period];
  const sel = es(selectionLabel(leg.market.kind, leg.selection) || leg.raw?.selection || '');
  return { pick: withTeam(sel), market: `${KIND_LABEL[leg.market.kind]}${p ? ` · ${p}` : ''}` };
}

const eventLine = (leg: Leg, resolved?: BetResult['legs'][number]['resolved']) => escapeHtml(resolved?.event.name ?? legEventText(leg));
/** Hora del partido: la de la casa que lo resolvió (Playdoit, o cualquier otra que sí lo encontró), si no la del tipster. */
const startOf = (leg: Leg, i: number, resolved?: BetResult['legs'][number]['resolved'], others?: Array<BetResult | undefined>) =>
  resolved?.event.startTime ?? others?.map((o) => o?.legs[i]?.resolved?.event.startTime).find(Boolean) ?? leg.event.startTime;
const whenLine = (leg: Leg, resolved?: BetResult['legs'][number]['resolved'], others?: Array<BetResult | undefined>) => {
  const at = hhmm(startOf(leg, 0, resolved, others));
  const league = resolved?.event.league ?? others?.map((o) => o?.legs[0]?.resolved?.event.league).find(Boolean) ?? leg.league;
  return [at ? `🕔 ${at}` : '', league ? escapeHtml(league) : ''].filter(Boolean).join(' · ');
};

/** Bloque del/los pick(s): sencilla = partido grande + pick; combinada = lista numerada. `others`: lo que resolvieron las demás casas (hora del partido). */
export function picksBlock(bet: Bet, result?: BetResult, odds?: (i: number) => string | undefined, others?: Array<BetResult | undefined>): string[] {
  const icon = SPORT_ICON[bet.legs[0]?.sport ?? ''] ?? '🎯';
  const out: string[] = [];
  if (bet.legs.length === 1) {
    const leg = bet.legs[0]!;
    const r = result?.legs[0]?.resolved;
    const { pick, market } = legParts(leg, r);
    out.push(`${icon} <b>${eventLine(leg, r)}</b>`);
    const w = whenLine(leg, r, others);
    if (w) out.push(w);
    out.push('', `🎯 <b>${escapeHtml(pick)}</b>${odds?.(0) ? `  ·  ${odds(0)}` : ''}`, `<i>${escapeHtml(market)}</i>`);
    return out;
  }
  out.push(`${icon} <b>Combinada de ${bet.legs.length}</b>`, '');
  bet.legs.forEach((leg, i) => {
    const r = result?.legs[i]?.resolved;
    const { pick, market } = legParts(leg, r);
    const at = hhmm(startOf(leg, i, r, others));
    const o = odds?.(i) ?? (r?.selection.priceDecimal ? formatOdds(r.selection.priceDecimal) : tipOdds(leg.raw?.odds));
    out.push(`${NUM[i] ?? `${i + 1}.`} <b>${eventLine(leg, r)}</b>${at ? ` · ${at}` : ''}`, `      ${escapeHtml(pick)}${o ? ` · <b>${o}</b>` : ''} · <i>${escapeHtml(market)}</i>`);
  });
  return out;
}

const legOdds = (bet: Bet) => (i: number) => {
  const l = bet.legs[i];
  const raw = tipOdds(l?.raw?.odds);
  if (raw) return raw;
  if (!l?.odds) return undefined;
  const d = l.odds.format === 'american' ? (Math.abs(l.odds.value) >= 100 ? (l.odds.value > 0 ? 1 + l.odds.value / 100 : 1 + 100 / Math.abs(l.odds.value)) : NaN) : l.odds.value;
  return d > 1 ? formatOdds(Math.round(d * 100) / 100, 'decimal') : undefined;
};

/**
 * Tarjeta de revisión / aviso (🟡 revisar · 🟠 la segunda lectura no coincide · 🕒 atrasado · ⛔ riesgo). Arriba el canal (de quién
 * es), luego el pick y lo que no cuadra, y la leyenda al final, junto a los botones.
 */
export function reviewCard(o: { icon: string; title: string; subtitle?: string; bet?: Bet; reasons?: string[]; channel?: string; notes?: string[] }): string {
  const out: string[] = [];
  if (o.channel) out.push(`📢 <b>${escapeHtml(o.channel)}</b>`, '');
  if (o.bet) out.push(...picksBlock(o.bet, undefined, legOdds(o.bet)));
  if (o.bet?.meta?.deal === 'trato') out.push('🤝 <i>Trato: gratis; si gana, piden pagar la siguiente</i>');
  const reasons = cleanReasons(o.reasons);
  if (reasons.length) out.push(RULE, '⚠️ <b>Lo que no cuadra</b>', ...reasons.map((r) => `• ${escapeHtml(r)}`));
  for (const n of o.notes ?? []) out.push(n);
  out.push(reasons.length || o.notes?.length ? '' : RULE, `${o.icon} <b>${escapeHtml(o.title)}</b>`);
  if (o.subtitle) out.push(`<i>${escapeHtml(o.subtitle)}</i>`);
  return out.join('\n');
}

/** Por qué una casa no tiene el pick, en español y corto (los mensajes del motor vienen en inglés, para el registro). `alts` = las líneas que sí ofrece. */
export function whyNot(reason: string | undefined, alts?: string): string {
  const leg = (reason ?? '').match(/^leg (\d+): /)?.[1];
  const r = (reason ?? '').replace(/^leg \d+: /, '');
  const pre = leg ? `pierna ${leg}: ` : '';
  const line = r.match(/^line (\S+) not offered for (\w+)/);
  if (line) return `${pre}no tiene la línea ${line[1]} en ${KIND_ES(line[2]!)}${alts ? ` (sí tiene ${alts})` : ''}`;
  const mk = r.match(/^(\w+)\/\w+ not offered for/);
  if (mk) return `${pre}no ofrece ${KIND_ES(mk[1]!)} en ese partido`;
  if (/no está en «Crear apuesta»|no deja juntar/.test(r)) return `${pre}${r.replace(/ de Playdoit/, '')}`;
  // la causa real antes que «no encontré el partido»: un 403 de Cloudflare o una lista que dejó de actualizarse no son «no existe»
  if (/\b403\b|cloudflare|ACCESS_BLOCKED|CAPTCHA|challenge|acceso bloqueado/i.test(r)) return `${pre}bloqueó la lectura (Cloudflare): reintenta en un rato`;
  if (/index stale/i.test(r)) return `${pre}su lista de partidos está desactualizada (no se ha podido leer la casa)`;
  if (/index empty/i.test(r)) return `${pre}no pude leer su lista de partidos (llegó vacía)`;
  if (/timeout|timed out|exceeded|TIMEOUT|aborted/i.test(r)) return `${pre}no respondió a tiempo`;
  if (/could not look up|NETWORK|fetch failed|HTTP \d{3}|ECONN|ENOTFOUND|socket|network/i.test(r)) return `${pre}no se pudo leer la casa (falla de red)`;
  if (/no event matches|EVENT_NOT_FOUND|not indexed|not available/i.test(r)) return 'no encontré el partido';
  if (/^line .* not offered|LINE_NOT/i.test(r)) return 'no tiene esa línea';
  if (/not offered for|MARKET_NOT_FOUND/i.test(r)) return 'no ofrece ese mercado';
  if (/not in catalog|no soportado|MARKET_NOT_SUPPORTED/i.test(r)) return 'ese mercado/deporte no se lee ahí';
  if (/player .* not found/i.test(r)) return 'no encontré al jugador';
  if (/suspend/i.test(r)) return 'la selección está suspendida';
  if (/not open|en vivo|arranca en menos/i.test(r)) return 'ya empezó o está por empezar';
  if (/same event|repeats the selection|PARLAY_INCOMPATIBLE/i.test(r)) return `${pre}no combina piernas del mismo partido`;
  if (/matches neither/i.test(r)) return 'el equipo no es de ese partido';
  if (/ambiguous/i.test(r)) return 'hay dos partidos parecidos: no adivino';
  // nada técnico al chat (rutas, flechas, códigos, inglés): el detalle se queda en el registro
  if (/→|\/\w+\/|\bHTTP\b|Error\b|undefined|\b[A-Z]{3,}_[A-Z_]+\b/.test(r) || ENGLISH.test(r)) return `${pre}no se pudo consultar`;
  return r.length > 70 ? `${r.slice(0, 67)}…` : r || 'sin respuesta';
}
