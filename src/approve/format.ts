/**
 * Telegram HTML cards for the ticket flow, in the exact shapes the user asked for 2026-10-01: the
 * tipster's own title/line always shown (never only the resolved canonical description), explicit
 * stake buttons, a clear note when a line was swapped for a safer one, and a plain "combine?"
 * question when a parlay leg gets rescued from a different tipster.
 */
import { escapeHtml, type Button } from '../notify/notifier.js';
import { legEventText, type Leg } from '../model/bet.js';
import type { SportKey } from '../model/market.js';
import type { BookQuote } from './ports.js';
import type { SaferLineChoice } from '../markets/safer-line.js';

const SPORT_EMOJI: Record<SportKey, string> = {
  tennis: '🎾', soccer: '⚽', basketball: '🏀', american_football: '🏈', baseball: '⚾', ice_hockey: '🏒',
};

const STAKE_AMOUNTS = [20, 30, 40, 50, 60, 80] as const;

/** The tipster's own words, never only the canonical description — the user must see "+5.5", not just
 * "handicap away". Falls back to the resolved text only for whatever piece the tip didn't spell out. */
export function tipsterTitle(leg: Leg, channel: string | undefined): string {
  const emoji = SPORT_EMOJI[leg.sport] ?? '🏟️';
  const event = leg.raw?.event ?? legEventText(leg);
  const market = leg.raw?.market ?? leg.market.kind;
  const selection = leg.raw?.selection ?? '';
  const parts = [market, selection].filter(Boolean).join(' ');
  return `${emoji} ${event} — ${parts} — ${channel ?? 'tipster'}`;
}

function money(n: number | undefined): string {
  return n === undefined ? '—' : `$${n.toFixed(2)}`;
}

/** First screen: title + one line per book that resolved, with its price and real balance (or "no
 * disponible" if that book's balance read isn't wired yet — never a config fallback number). */
export function proposalCard(title: string, quotes: BookQuote[], saferNotes: Map<string, SaferLineChoice>): { html: string; buttons: Button[][] } {
  const lines = [`<b>${escapeHtml(title)}</b>`, '', 'Casas activas:'];
  const buttons: Button[][] = [];
  for (const q of quotes) {
    const leg = q.result.legs[0];
    const price = leg?.resolved?.selection.priceDecimal;
    const ok = leg?.status === 'RESOLVED' && price !== undefined;
    const dot = ok ? '🟢' : '⚪';
    const balance = q.balance !== undefined ? `saldo ${money(q.balance)}` : 'saldo no disponible aún';
    lines.push(`${dot} ${cap(q.book)} — ${ok ? `cuota ${price!.toFixed(2)}` : 'no disponible'} — ${balance}`);
    const safer = saferNotes.get(q.book);
    if (safer && safer.option.line !== undefined) lines.push(`   ⚠ Encontré estos mercados disponibles que te dan más margen aunque la cuota baje (línea ${fmtLine(safer.option.line)} en vez de ${fmtLine(safer.requestedLine)})`);
    if (ok) buttons.push([{ text: `${cap(q.book)} ${price!.toFixed(2)}`, data: `tkbook:__ID__:${q.book}` }]);
  }
  if (!buttons.length) lines.push('', 'Ninguna casa activa la tiene disponible ahora mismo.');
  return { html: lines.join('\n'), buttons };
}

export function amountCard(title: string, chosenBook: string | undefined, price: number | undefined, balance: number | undefined): { html: string; buttons: Button[][] } {
  const lines = [`<b>${escapeHtml(title)}</b>`];
  if (chosenBook) {
    const balanceText = balance !== undefined ? `saldo ${money(balance)}` : 'saldo no disponible aún';
    lines.push(`Casa elegida: ${cap(chosenBook)}${price !== undefined ? ` — cuota ${price.toFixed(2)}` : ''} — ${balanceText}`);
  }
  lines.push('', '¿Cuánto apostamos?');
  const rows: Button[][] = [];
  for (let i = 0; i < STAKE_AMOUNTS.length; i += 3) rows.push(STAKE_AMOUNTS.slice(i, i + 3).map((a) => ({ text: `$${a}`, data: `tkamt:__ID__:${a}` })));
  rows.push([{ text: 'Otro monto', data: 'tkoth:__ID__' }]);
  return { html: lines.join('\n'), buttons: rows };
}

export function awaitingAmountCard(): string {
  return 'Escribe el monto (solo el número), ej: 45';
}

export function executedCard(title: string, book: string, price: number, stake: number): string {
  const payout = price * stake;
  return [
    '✅ Apostado de verdad' + ` — ${cap(book)}`,
    escapeHtml(title),
    `Cuota ${price.toFixed(2)} · Monto $${stake} · Pago potencial $${payout.toFixed(2)}`,
    `Aprobado remotamente por Telegram · ${new Date().toLocaleString('es-MX')}`,
  ].join('\n');
}

export function executionFailedCard(book: string, reason: string): { html: string; buttons: Button[][] } {
  return { html: `✗ No se pudo colocar — ${cap(book)}\n${escapeHtml(reason)}. No se arriesgó nada.`, buttons: [[{ text: '🔄 Regenerar', data: 'tkregen:__ID__' }]] };
}

export function expiredCard(title: string): { html: string; buttons: Button[][] } {
  return { html: `${escapeHtml(title)}\n⏱ Este ticket expiró. Cuotas y saldos pueden haber cambiado.`, buttons: [[{ text: '🔄 Regenerar', data: 'tkregen:__ID__' }]] };
}

export interface CombineInfo {
  originalChannel: string;
  originalCombined: number;
  resolvedLeg: { label: string; price: number };
  missingLeg: { label: string };
  candidateChannel: string;
  candidateLeg: { label: string; price: number };
}

export function combineOfferCard(info: CombineInfo): { html: string; buttons: Button[][] } {
  const newCombined = info.resolvedLeg.price * info.candidateLeg.price;
  const lines = [
    '🔀 Pierna no disponible en ninguna casa — ¿combinar con otro tipster?',
    `Parlay original (${escapeHtml(info.originalChannel)}) — cuota ${info.originalCombined.toFixed(2)}`,
    `  1. ${escapeHtml(info.resolvedLeg.label)} — ✓ disponible — cuota ${info.resolvedLeg.price.toFixed(2)}`,
    `  2. ${escapeHtml(info.missingLeg.label)} — ✗ no disponible en ninguna casa`,
    '',
    `Encontrado en "${escapeHtml(info.candidateChannel)}" (mensaje reciente): ${escapeHtml(info.candidateLeg.label)} — cuota ${info.candidateLeg.price.toFixed(2)}`,
    '',
    `¿Combinar pierna 2 (${escapeHtml(info.candidateChannel)}, ${info.candidateLeg.price.toFixed(2)}) con pierna 1 (${escapeHtml(info.originalChannel)}, ${info.resolvedLeg.price.toFixed(2)})?`,
    `Nueva cuota combinada: ${info.resolvedLeg.price.toFixed(2)} × ${info.candidateLeg.price.toFixed(2)} = ${newCombined.toFixed(2)}`,
  ];
  return { html: lines.join('\n'), buttons: [[{ text: '✅ Combinar', data: 'tkcomb1:__ID__' }, { text: '❌ No combinar', data: 'tkcomb0:__ID__' }]] };
}

/** Every card above is built with a placeholder `__ID__` in its button data (the ticket id isn't known
 * until the row is created) — this fills it in right before sending. */
export function withTicketId<T extends { buttons: Button[][] }>(card: T, ticketId: string): T {
  return { ...card, buttons: card.buttons.map((row) => row.map((b) => ({ ...b, data: b.data.replace('__ID__', ticketId) }))) };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function fmtLine(n: number): string {
  return n >= 0 ? `+${n}` : String(n);
}
