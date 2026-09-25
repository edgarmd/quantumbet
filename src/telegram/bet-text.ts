/** Cheap pre-filter (ported from betbot): does a text-only message look like a bet? */
const KEYWORDS = /\b(momio|cuota|moneyline|money\s*line|handicap|hándicap|over|under|parlay|parley|combinada|doble|straight|ml|hcp|total|más de|mas de|menos de|ambos|btts|stake|pick|apuesta|gana|ganador|spread|linea|línea|corners?|tarjetas|goles|puntos|juegos|set)\b/i;
const ODDS = /[+-]\d{3,4}\b|\b\d\.\d{2,3}\b|@\s?\d/;

export function looksLikeBetText(text: string | undefined): boolean {
  if (!text || text.trim().length < 3) return false;
  return KEYWORDS.test(text) || ODDS.test(text);
}
