/**
 * Human text for bets and results, shared by the Telegram cards and the CLI (one wording).
 * Plain text; callers add emphasis (HTML for Telegram, ANSI for the terminal).
 */
import { formatOdds } from '../altenar/odds.js';
import { legEventText, type Bet, type Leg } from '../model/bet.js';
import { KIND_LABEL, PERIOD_LABEL, selectionLabel } from '../model/market.js';
import type { AvailabilityReport, BetResult, LegOutcome, MarketOption } from '../model/result.js';
import { localTime } from '../store/db.js';

export const price = (d: number | null | undefined) => (d && d > 1 ? formatOdds(d) : '—');
const priceShort = (d: number) => `${d.toFixed(2)}`;

export function legLabel(l: Leg): string {
  const p = PERIOD_LABEL[l.market.period];
  const sel = selectionLabel(l.market.kind, l.selection) || l.raw?.selection || '';
  return `${KIND_LABEL[l.market.kind]}${p ? ` ${p}` : ''}: ${sel}`.trim();
}

const REASON: Record<AvailabilityReport['reason'], string> = {
  MARKET_NOT_OFFERED: 'mercado no ofrecido',
  LINE_NOT_OFFERED: 'línea no disponible',
  SELECTION_NOT_OFFERED: 'selección no disponible',
  PLAYER_NOT_FOUND: 'jugador no encontrado en el mercado',
  SUSPENDED: 'suspendida',
  EVENT_CLOSED: 'evento cerrado',
};

const STATUS_ES: Record<LegOutcome['status'], string> = {
  RESOLVED: 'ok', UNAVAILABLE: 'no disponible', NOT_FOUND: 'evento no encontrado', AMBIGUOUS: 'ambiguo', SUSPENDED: 'suspendida',
  INCOMPATIBLE: 'no combinable', REJECTED: 'cuota rechazada', ERROR: 'error',
};

function options(av: AvailabilityReport, max = 8): string {
  const shown = av.available.filter((o) => o.open).slice(0, max);
  if (!shown.length) return 'nada abierto ahora';
  return shown.map((o: MarketOption) => `${o.label} @ ${priceShort(o.priceDecimal)}`).join(' · ') + (av.available.length > max ? ` · (+${av.available.length - max})` : '');
}

/** Lines for the availability report ("what IS offered"). */
export function availabilityLines(av: AvailabilityReport): string[] {
  const out = [`Solicitado: ${av.requested.label || av.requested.kind}`, `Estado: ${REASON[av.reason].toUpperCase()}`];
  out.push(av.marketFound ? `Mercado encontrado: ${av.marketFound.name.replace(/\s+/g, ' ')} (${av.event.name})` : `Mercado: no ofrecido en ${av.event.name}`);
  if (av.available.length) out.push(`Disponible: ${options(av)}`);
  if (av.lastKnown) out.push(`Última cuota conocida de ${av.requested.label}: ${priceShort(av.lastKnown.priceDecimal)} (${localTime(av.lastKnown.observedAt)}${av.lastKnown.open ? '' : ', cerrada'})`);
  return out;
}

/** Full result description: header + one block per leg + totals + warnings. */
export function resultLines(bet: Bet | undefined, r: BetResult): string[] {
  const n = r.legs.length || bet?.legs.length || 0;
  const kind = r.type === 'parlay' ? `PARLAY ${n}` : 'SINGLE';
  const head: Record<BetResult['status'], string> = {
    READY: `✓ ${kind} · listo en el cupón (${Math.round(r.timings.totalMs)} ms)`,
    UNAVAILABLE: `⚠ ${kind} · NO SE PUDO CONFIGURAR`,
    REJECTED: `⚠ ${kind} · cuota fuera de política`,
    FAILED: `✗ ${kind} · error`,
  };
  const out = [head[r.status]];
  r.legs.forEach((o, i) => {
    const leg = bet?.legs[i];
    const res = o.resolved;
    const ev = res?.event.name ?? o.event?.name ?? (leg ? legEventText(leg) : '?');
    const what = res ? `${res.market.name.replace(/\s+/g, ' ')}: ${res.selection.name} @ ${price(res.selection.priceDecimal)}` : leg ? legLabel(leg) : '';
    const mark = o.status === 'RESOLVED' ? '•' : '✗';
    out.push(`${mark} ${n > 1 ? `${i + 1}. ` : ''}${ev} — ${what}${o.status !== 'RESOLVED' ? ` [${STATUS_ES[o.status]}]` : ''}`);
    if (o.error && o.status !== 'RESOLVED' && !o.availability) out.push(`   ${o.error.message}`);
    if (o.availability) for (const l of availabilityLines(o.availability)) out.push(`   ${l}`);
  });
  if (!r.legs.length && r.error) out.push(`   ${r.error.code}: ${r.error.message}`);
  else if (r.error && !r.failedLegs.length) out.push(`   ${r.error.code}: ${r.error.message}`);
  if (r.combined) out.push(`Momio combinado ${price(r.combined.priceDecimal)}${r.combined.tipDecimal ? ` · tip ${r.combined.tipDecimal.toFixed(2)} (${r.combined.deltaPct! >= 0 ? '+' : ''}${r.combined.deltaPct}%)` : ''}`);
  if (r.stake) out.push(`Monto $${r.stake}`);
  for (const w of r.warnings.filter((w) => ['ODDS_CHANGED', 'NOT_LOGGED_IN', 'COMBINED_ODDS_MISMATCH', 'LLM_MARKET'].includes(w.code)).slice(0, 5)) out.push(`⚠ ${w.message}`);
  return out;
}

/** Motivos internos del validador/normalizador (en inglés, con rutas de campos): no se muestran en el chat. */
const TECHNICAL = /\bevent: need|legs\.\d|event\.(home|away)|String must contain|\bLLM (read|side)|rules read|read as team total/;

/** Interpreted bet waiting for a human decision. */
export function reviewLines(bet: Bet | undefined, reasons: string[], title = '🟡 Apuesta para revisar'): string[] {
  const out = [title];
  if (bet?.meta?.deal === 'trato') out.push('🤝 Trato: gratis; si gana, piden pagar la siguiente (esa la decides tú)');
  if (bet) bet.legs.forEach((l, i) => out.push(`${bet.legs.length > 1 ? `${i + 1}. ` : '• '}${legEventText(l)} — ${legLabel(l)}${l.odds ? ` · ${l.raw?.odds ?? l.odds.value}` : ''}`));
  for (const r of reasons.filter((x) => !TECHNICAL.test(x)).slice(0, 4)) out.push(`⚠ ${r.length > 120 ? `${r.slice(0, 117)}…` : r}`);
  return out;
}
