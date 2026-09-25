/** The daily log ("QUANTUMBET — 25 SEP 2026"): one indexed query, plain text. */
import type { BetRow, DaySummary } from '../store/bets.js';
import { localTime } from '../store/db.js';

const MONTHS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];

export function dayTitle(day: string): string {
  const [y, m, d] = day.split('-');
  return `QUANTUMBET — ${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

const MARK: Record<string, string> = {
  READY: '✓', PLACED: '✓', DISMISSED: '·', EXPIRED: '·', CHANGED: '·', RELEASED: '·',
  UNAVAILABLE: '⚠', REJECTED: '⚠', NEEDS_REVIEW: '?', RECEIVED: '…',
  FAILED: '✗', UNRECOGNIZED: '✗', RISK_BLOCKED: '⛔', IGNORED: ' ',
};

const NOTE: Record<string, string> = {
  PLACED: 'colocada', DISMISSED: 'descartada', EXPIRED: 'expiró sin colocar', UNAVAILABLE: 'no disponible', REJECTED: 'cuota rechazada',
  NEEDS_REVIEW: 'en revisión', FAILED: 'error', UNRECOGNIZED: 'no reconocida', RISK_BLOCKED: 'bloqueada por riesgo', RECEIVED: 'procesando',
};

export function betLine(r: BetRow, withId = false): string {
  const note = NOTE[r.status];
  const extra = r.status === 'READY' || r.status === 'PLACED' ? (r.prepare_ms ? `  ${Math.round(r.prepare_ms)} ms` : '') : '';
  const err = r.status === 'FAILED' && r.error_leg !== null ? ` (pierna ${r.error_leg + 1})` : '';
  return `${MARK[r.status] ?? ' '} ${localTime(r.created_at)}  ${r.summary ?? r.type}${note && r.status !== 'READY' ? ` — ${note}${err}` : ''}${extra}${withId ? `   ${r.id}` : ''}`;
}

export function dayLog(s: DaySummary, opts: { last?: number; ids?: boolean } = {}): string[] {
  const pad = (label: string, n: number) => `${label.padEnd(20)}${String(n).padStart(4)}`;
  const out = [dayTitle(s.day), '', pad('Apuestas recibidas', s.received), pad('Preparadas', s.prepared), pad('Parlays', s.parlays), pad('Singles', s.singles), pad('No disponibles', s.unavailable), pad('Errores', s.errors)];
  if (s.review) out.push(pad('En revisión', s.review));
  if (s.placed) out.push(pad('Colocadas', s.placed));
  out.push('', '─'.repeat(28), '', 'Últimas apuestas', '');
  const rows = s.rows.filter((r) => r.status !== 'IGNORED').slice(-(opts.last ?? 15));
  if (!rows.length) out.push('  (sin apuestas)');
  for (const r of rows) out.push(betLine(r, opts.ids));
  return out;
}
