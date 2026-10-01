/**
 * The `apuestas` menu and its listados (día / mes / historial), rendered for Telegram.
 *
 * House style (the user's rule): clean and minimal. The ONLY emojis allowed are the ones that are part
 * of a channel's own name, plus ✅ for a won bet and ❌ for a lost one. Nothing else.
 *
 * Each bet line: título · canal (as the group header) · cuota · resultado (only once settled) · estado
 * (apostada por el bot / no). Bets are grouped by channel so a channel's picks stay together.
 */
import type { BetListRow } from '../store/bets.js';
import { escapeHtml, type Button } from '../notify/notifier.js';

const price = (p: number | null): string => (p && p > 1 ? p.toFixed(2) : '—');
const resultMark = (r: BetListRow['result']): string => (r === 'won' ? ' · ✅' : r === 'lost' ? ' · ❌' : '');
const placedNote = (r: BetListRow): string => (r.placedBook ? `apostada por el bot (${cap(r.placedBook)})` : 'no apostada por el bot');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function menuCard(): { html: string; buttons: Button[][] } {
  return {
    html: ['<b>Apuestas</b>', 'Elige qué quieres ver:'].join('\n'),
    buttons: [[{ text: 'Apuestas del día', data: 'ab:day' }], [{ text: 'Listado del mes', data: 'ab:month' }], [{ text: 'Historial completo', data: 'ab:all' }]],
  };
}

/** Groups rows by channel (already channel-ordered) into "Canal\n• línea" blocks. */
function groupByChannel(rows: BetListRow[]): string[] {
  const out: string[] = [];
  let channel: string | undefined;
  for (const r of rows) {
    if (r.channel !== channel) {
      channel = r.channel;
      out.push(`\n<b>${escapeHtml(channel)}</b>`);
    }
    out.push(`• ${escapeHtml(r.title)} · cuota ${price(r.price)}${resultMark(r.result)} · ${placedNote(r)}`);
  }
  return out;
}

/** "Apuestas del día": two buckets only — still bettable vs not any more. */
export function dayListCard(rows: BetListRow[], now: number): string {
  if (!rows.length) return ['<b>Apuestas del día</b>', '', 'Sin apuestas hoy.'].join('\n');
  const openable = rows.filter((r) => canStillBet(r, now));
  const closed = rows.filter((r) => !canStillBet(r, now));
  const lines = ['<b>Apuestas del día</b>'];
  lines.push('', `<b>Se pueden realizar (${openable.length})</b>`, ...(openable.length ? groupByChannel(openable) : ['Ninguna.']));
  lines.push('', `<b>Ya no se pueden (${closed.length})</b>`, ...(closed.length ? groupByChannel(closed) : ['Ninguna.']));
  return lines.join('\n');
}

export function rangeListCard(title: string, rows: BetListRow[]): string {
  if (!rows.length) return [`<b>${escapeHtml(title)}</b>`, '', 'Sin apuestas en este periodo.'].join('\n');
  const won = rows.filter((r) => r.result === 'won').length;
  const lost = rows.filter((r) => r.result === 'lost').length;
  const placed = rows.filter((r) => r.placedBook).length;
  const head = `${rows.length} apuestas · ${placed} apostadas por el bot${won || lost ? ` · ✅ ${won} · ❌ ${lost}` : ''}`;
  return [`<b>${escapeHtml(title)}</b>`, head, ...groupByChannel(rows)].join('\n');
}

/** An event in the future is still bettable; one already started/ended is not. Unknown kickoff: a
 *  recently received, still-open bet counts as bettable, anything else as closed (never over-promise). */
export function canStillBet(r: BetListRow, now: number): boolean {
  const open = r.status === 'READY' || r.status === 'NEEDS_REVIEW';
  if (r.startsAt) return Date.parse(r.startsAt) > now && open;
  return false;
}
