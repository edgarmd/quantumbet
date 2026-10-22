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
import { formatOdds } from '../altenar/odds.js';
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
];
const toSpanish = (r: string) => SPANISH.reduce((t, [re, f]) => t.replace(re, (...m: string[]) => f(...m)), r);
export const cleanReasons = (reasons: string[] = [], max = 3) =>
  reasons.map(toSpanish).filter((r) => r && !TECHNICAL.test(r) && !/\bLLM\b/.test(r)).slice(0, max).map((r) => (r.length > 110 ? `${r.slice(0, 107)}…` : r));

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
const whenLine = (leg: Leg, resolved?: BetResult['legs'][number]['resolved']) => {
  const at = hhmm(resolved?.event.startTime ?? leg.event.startTime);
  const league = resolved?.event.league ?? leg.league;
  return [at ? `🕔 ${at}` : '', league ? escapeHtml(league) : ''].filter(Boolean).join(' · ');
};

/** Bloque del/los pick(s): sencilla = partido grande + pick; combinada = lista numerada. */
export function picksBlock(bet: Bet, result?: BetResult, odds?: (i: number) => string | undefined): string[] {
  const icon = SPORT_ICON[bet.legs[0]?.sport ?? ''] ?? '🎯';
  const out: string[] = [];
  if (bet.legs.length === 1) {
    const leg = bet.legs[0]!;
    const r = result?.legs[0]?.resolved;
    const { pick, market } = legParts(leg, r);
    out.push(`${icon} <b>${eventLine(leg, r)}</b>`);
    const w = whenLine(leg, r);
    if (w) out.push(w);
    out.push('', `🎯 <b>${escapeHtml(pick)}</b>${odds?.(0) ? `  ·  ${odds(0)}` : ''}`, `<i>${escapeHtml(market)}</i>`);
    return out;
  }
  out.push(`${icon} <b>Combinada de ${bet.legs.length}</b>`, '');
  bet.legs.forEach((leg, i) => {
    const r = result?.legs[i]?.resolved;
    const { pick, market } = legParts(leg, r);
    const at = hhmm(r?.event.startTime ?? leg.event.startTime);
    const o = odds?.(i) ?? (r?.selection.priceDecimal ? formatOdds(r.selection.priceDecimal) : leg.raw?.odds ? escapeHtml(leg.raw.odds) : undefined);
    out.push(`${NUM[i] ?? `${i + 1}.`} <b>${eventLine(leg, r)}</b>${at ? ` · ${at}` : ''}`, `      ${escapeHtml(pick)}${o ? ` · <b>${o}</b>` : ''} · <i>${escapeHtml(market)}</i>`);
  });
  return out;
}

const legOdds = (bet: Bet) => (i: number) => {
  const l = bet.legs[i];
  const raw = l?.raw?.odds?.trim();
  if (raw) return escapeHtml(raw);
  return l?.odds ? (l.odds.format === 'decimal' ? l.odds.value.toFixed(2) : formatOdds(l.odds.format === 'american' ? (l.odds.value > 0 ? 1 + l.odds.value / 100 : 1 + 100 / Math.abs(l.odds.value)) : l.odds.value)) : undefined;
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
  if (/timeout|exceeded|NETWORK/i.test(r)) return 'no respondió a tiempo';
  return r.length > 70 ? `${r.slice(0, 67)}…` : r || 'sin respuesta';
}
