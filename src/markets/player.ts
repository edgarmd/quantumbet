import { jaroWinkler } from '../catalog/normalize.js';
import { norm } from './text.js';

/** Tokens with consecutive initials merged ("T. J. Shorts" → ["tj", "shorts"]). */
function tokens(s: string): string[] {
  const raw = norm(s.replace(/[.,]/g, ' ')).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean);
  const out: string[] = [];
  let initials = false;
  for (const t of raw) {
    if (t.length === 1 && initials) out[out.length - 1] += t;
    else out.push(t);
    initials = t.length === 1 || (initials && t.length === 1);
  }
  return out;
}

/**
 * Similarity between a player name from a tip and a feed name, in [0,1]. Feed names look like
 * "TJ Shorts", "Raphinha", "Alcaraz C" or "Bublik, Alexander".
 *
 * Precision rules (a different player is the worst outcome):
 *   - identical tokens → 1 · every tip token present (full names) → 0.95
 *   - surname only ("Tatum") → 0.85 (other players with that surname make it ambiguous)
 *   - surname + matching first initial ("L. James") → 0.9
 *   - surname + a CONTRADICTING first name or initial ("Jalen" vs "Jaylin", "J." vs "Aaron") → 0
 *   - anything else stays below the acceptance threshold (≤ 0.78)
 */
export function playerSimilarity(query: string, candidate: string): number {
  const q = tokens(query);
  const c = tokens(candidate);
  if (!q.length || !c.length) return 0;
  if (q.join(' ') === c.join(' ')) return 1;
  const cset = new Set(c);
  if (q.length > 1 && q.every((t) => cset.has(t))) return 0.95;
  const qSur = q[q.length - 1]!;
  const surnameHit = c.some((t) => t === qSur || (qSur.length >= 5 && jaroWinkler(t, qSur) >= 0.95));
  if (surnameHit) {
    const qFirst = q.filter((t) => t !== qSur);
    const cFirst = c.filter((t) => t !== qSur && !(qSur.length >= 5 && jaroWinkler(t, qSur) >= 0.95));
    if (!qFirst.length) return c.length === 1 ? 1 : 0.85;
    if (!cFirst.length) return 0.85;
    const a = qFirst[0]!;
    const b = cFirst[0]!;
    if (a.length === 1 || b.length === 1) return a[0] === b[0] ? 0.9 : 0; // initial vs name/initial
    if (a === b) return 0.95;
    if (a.length >= 3 && b.startsWith(a)) return 0.9; // "Nico" / "Nicolas"
    return 0; // two different first names: a different player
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
