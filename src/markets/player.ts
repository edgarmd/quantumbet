import { jaroWinkler } from '../catalog/normalize.js';
import { norm } from './text.js';

const tokens = (s: string) => norm(s).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((t) => t.length > 0);

/**
 * Similarity between a player name from a tip and a feed name, in [0,1]. Feed names look like
 * "TJ Shorts", "Raphinha", "Alcaraz C" or "Bublik, Alexander". Rules, strongest first:
 * every tip token present → 1; same surname + same first initial → 0.92; surname only → 0.82;
 * otherwise Jaro-Winkler of the joined names (never above 0.8 unless nearly identical).
 */
export function playerSimilarity(query: string, candidate: string): number {
  const q = tokens(query.replace(/\./g, ' '));
  const c = tokens(candidate.replace(/,/g, ' '));
  if (!q.length || !c.length) return 0;
  if (q.join(' ') === c.join(' ')) return 1;
  const cset = new Set(c);
  if (q.every((t) => cset.has(t))) return q.length === 1 ? (c.length === 1 ? 1 : 0.85) : 1;
  const qSur = q[q.length - 1]!;
  const long = q.filter((t) => t.length > 1);
  const surnameHit = c.some((t) => t === qSur || (qSur.length >= 5 && jaroWinkler(t, qSur) >= 0.94));
  if (surnameHit) {
    const initials = q.filter((t) => t !== qSur).map((t) => t[0]);
    const cInitials = c.filter((t) => t !== qSur).map((t) => t[0]);
    if (initials.length && initials.every((i) => cInitials.includes(i))) return 0.92;
    if (long.length <= 1) return 0.82;
    return 0.75;
  }
  const jw = jaroWinkler(q.join(' '), c.join(' '));
  return jw >= 0.97 ? 0.9 : Math.min(0.78, jw * 0.8);
}

/** "TJ Shorts (VAL) Más De 15.5" → { player: "TJ Shorts", team: "VAL" } */
export function playerFromOddName(name: string): { player: string; team?: string } | undefined {
  const s = name.replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.*?)\s*\(([^)]{2,5})\)\s*(m[aá]s|menos|over|under)\b/i);
  if (m) return { player: m[1]!.trim(), team: m[2] };
  return undefined;
}

/** "Goleador - Raphinha (BRA)" / "Puntos totales del jugador (incl. prórroga) - TJ Shorts (VAL)" → "Raphinha" */
export function playerFromMarketName(name: string): { player: string; team?: string } | undefined {
  const s = name.replace(/\s+/g, ' ').trim();
  const i = s.lastIndexOf(' - ');
  if (i < 0) return undefined;
  const tail = s.slice(i + 3);
  const m = tail.match(/^(.*?)\s*(?:\(([^)]{2,5})\))?\s*(?:\(incl\..*\))?$/i);
  if (!m || !m[1]) return undefined;
  return { player: m[1].trim(), team: m[2] };
}
