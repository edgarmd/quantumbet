/**
 * Errores de tipeo en nombres de equipo ("aranaense" → Athletico PR): se busca entre los equipos que de
 * verdad juegan pronto (el índice de Playdoit), se PREGUNTA antes de aceptar y lo confirmado se recuerda
 * como alias validado para que la próxima vez ya se entienda. Nunca se sustituye en silencio.
 */
import { STATIC_TEAM_ALIASES } from '../catalog/aliases.js';
import { jaroWinkler, normalizeName, teamSimilarity } from '../catalog/normalize.js';
import type { Bet } from '../model/bet.js';

export interface TeamGuess {
  name: string;
  score: number;
}

/** Un nombre así de parecido ya lo entiende el resolver de eventos: no hace falta corregir nada. */
export const KNOWN_SCORE = 0.9;
/** Con menos que esto no se sugiere nada. */
export const MIN_SCORE = 0.55;

/** Equipos del índice más parecidos a lo escrito (tolera errores de tipeo y apodos). */
export function rankTeams(query: string, pool: string[], limit = 3): TeamGuess[] {
  const q = normalizeName(query).text;
  // un apodo mal escrito ("aranaense" ≈ "paranaense") cuenta por el equipo al que apunta
  const viaAlias = Object.entries(STATIC_TEAM_ALIASES)
    .map(([k, targets]) => ({ jw: jaroWinkler(q, k), targets }))
    .filter((a) => a.jw >= 0.88);
  const scored = [...new Set(pool)].map((name) => {
    let score = teamSimilarity(query, name);
    for (const a of viaAlias) for (const t of a.targets) score = Math.max(score, teamSimilarity(t, name) * a.jw);
    return { name, score };
  });
  return scored.filter((x) => x.score >= MIN_SCORE).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Textos de equipo/jugador que la apuesta pide buscar, sin repetir. */
export function teamTexts(bet: Bet): string[] {
  const out = new Set<string>();
  for (const l of bet.legs) for (const t of [l.event.home, l.event.away, ...(l.event.participants ?? []), l.selection.team]) if (t) out.add(t);
  return [...out];
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Cambia un nombre por otro en las líneas que escribió el usuario (palabra completa, sin importar mayúsculas). */
export function replaceTeam(lines: string[], from: string, to: string): string[] {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(from)}(?![\\p{L}\\p{N}])`, 'giu');
  return lines.map((l) => l.replace(re, to));
}
