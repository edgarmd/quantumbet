/**
 * One extraction → the bets it really is. Usually one; «separate_singles» = one single per leg; and, since 2026-11-06, legs with
 * different `bet_group` = one bet per group (a single X2 and a 3-leg «Crear apuesta» posted together by Rey Analista came out
 * as ONE 4-leg parlay). Each piece keeps the message-level fields; a group's combined odds are not known (the house prices it).
 */
import type { Extraction } from './schema.js';

export function splitExtraction(x: Extraction): Extraction[] {
  const groups = [...new Set(x.legs.map((l) => l.bet_group ?? 0))];
  if (x.legs.length > 1 && groups.length > 1) {
    return groups.sort((a, b) => a - b).map((g) => {
      const legs = x.legs.filter((l) => (l.bet_group ?? 0) === g);
      return { ...x, legs, bet_type: legs.length > 1 ? 'parlay' : 'single', separate_singles: false, combined_odds_raw: null };
    });
  }
  if (x.separate_singles && x.legs.length > 1) return x.legs.map((l) => ({ ...x, bet_type: 'single', separate_singles: false, legs: [l], combined_odds_raw: null }));
  return [x];
}

// ── Una publicación con 2+ cupones (álbum de Rey Analista, 2026-11-09) ────────────────────────────────────────────────────────
// El OCR de las fotos de un álbum llega junto; cada cupón empieza con «10.000,00€ Crear apuesta» / «300,00€ Sencillas» / «Doble».
// Para cada apuesta separada se busca SU cupón: la cuota impresa (antes quedaba sin cuota) y el texto/foto que debe ver el verificador
// (veía los dos cupones y marcaba discrepancias falsas).
const SLIP_HEAD = /^\s*[\d.,]+\s*€?\s*(crear apuesta|sencillas?|simples?|dobles?|triples?|combinadas?|m[uú]ltiples?)\b/i;
const OCR_MARK = /texto le[ií]do por ocr[^\n]*\n/i;
const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Los cupones del OCR, en orden (uno por foto en un álbum de bet365). */
export function slipChunks(text: string): string[] {
  const m = text.match(OCR_MARK);
  if (!m) return [];
  const ocr = text.slice(m.index! + m[0].length).replace(/^--- imagen \d+ ---$/gm, '');
  const out: string[] = [];
  let cur: string[] = [];
  for (const line of ocr.split('\n')) {
    if (SLIP_HEAD.test(line) && cur.some((l) => l.trim())) { out.push(cur.join('\n')); cur = []; }
    cur.push(line);
  }
  if (cur.some((l) => l.trim())) out.push(cur.join('\n'));
  return out;
}

/** El cupón de esta apuesta (el que más nombra a sus jugadores/equipos/selecciones) y la cuota impresa en él. */
export function focusPiece(text: string, piece: Extraction): { index: number; chunk: string; odds?: string } | undefined {
  const chunks = slipChunks(text);
  if (chunks.length < 2) return undefined;
  const words = piece.legs.flatMap((l) => [l.player, l.team, l.selection_text].filter((x): x is string => !!x).flatMap((s) => fold(s).split(/[^a-z0-9.+]+/))).filter((w) => w.length >= 4 || /\d/.test(w));
  const scores = chunks.map((c) => { const f = fold(c); return words.filter((w) => f.includes(w)).length; });
  const best = Math.max(...scores);
  if (best <= 0 || scores.filter((s) => s === best).length > 1) return undefined;
  const index = scores.indexOf(best);
  const chunk = chunks[index]!;
  // «• CREAR APUESTA / 1.53»: la cuota del Bet Builder; un cupón sencillo ya trae la cuota en su pierna
  const odds = piece.legs.length > 1 ? chunk.match(/crear apuesta\s*\n\s*(\d{1,3}[.,]\d{2,3})\b/i)?.[1]?.replace(',', '.') : undefined;
  return { index, chunk, ...(odds ? { odds } : {}) };
}

/** El transcript con solo el OCR de ese cupón (para el verificador). */
export function withOnlyChunk(text: string, chunk: string): string {
  const m = text.match(OCR_MARK);
  return m ? `${text.slice(0, m.index! + m[0].length)}--- imagen ---\n${chunk.trim()}` : text;
}
