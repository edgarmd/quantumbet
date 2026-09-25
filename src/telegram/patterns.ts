/**
 * Tipster format patterns. Each chat's picks share a shape:
 *   Tipster A:  "⚽ T vs T / Mercado: W / Cuota: O / Stake: N"
 *   Tipster B:  "🔥 PICK / T ML @ O / Stake Nu"
 *   Tipster C:  "[imagen]"
 * The signature keeps structure (emoji, labels, separators, number/odds slots) and drops content.
 * New signatures are stored as DETECTED; only VALIDATED ones (qb telegram patterns approve) raise
 * the classifier's confidence. Nothing is learned silently.
 */
import { norm } from '../markets/text.js';
import { hasPhoto, type TgMessage } from './model.js';

const LABELS = /\b(cuota|momio|stake|mercado|seleccion|partido|evento|pick|apuesta|parlay|parley|combinada|liga|hora|monto|unidades?|odds|market|bet|selection)\b/g;
const MARKET = /\b(ml|moneyline|over|under|mas de|menos de|handicap|ambos marcan|btts|doble oportunidad|gana|ganador|total)\b/g;

/** Structural signature of one message (stable across picks of the same tipster). */
export function signature(m: Pick<TgMessage, 'text' | 'media' | 'photos'>): string {
  const lines = (m.text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
  const shape = lines.map((l) => {
    const emoji = [...l.matchAll(/\p{Extended_Pictographic}/gu)].map((x) => x[0]).slice(0, 2).join('');
    let t = norm(l)
      .replace(/[+-]?\d+(?:[.,]\d+)?/g, 'N')
      .replace(/@\s*N/g, '@O');
    const labels = [...t.matchAll(LABELS)].map((x) => x[1]!.toUpperCase());
    const markets = t.match(MARKET) ? 'M' : '';
    const sep = /\bvs\b|\s-\s|\s@\s/.test(t) ? 'VS' : '';
    const slots = (t.match(/@O|N/g) ?? []).join('');
    return [emoji, labels.join('+'), markets, sep, slots, /:/.test(l) ? ':' : ''].filter(Boolean).join('|') || '·';
  });
  return `${hasPhoto(m as TgMessage) ? 'IMG/' : ''}${shape.join(' ⏎ ')}`;
}
