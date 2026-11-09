/**
 * Image triage: decide cheaply whether a photo probably contains a bet BEFORE the expensive
 * vision-LLM extraction. Signals, all local:
 *   - OCR text (Vision): odds-like numbers, market words, ticket words, team matchups
 *   - profit/proof screenshots ("Ganancia", "Cobrado", big amounts, "+48 unidades") → advertising
 *   - caption and surrounding messages (classified), and the tipster's known habits
 */
import { norm } from '../markets/text.js';
import type { OcrResult } from './vision.js';

export type ImageVerdict = 'BET' | 'NOT_BET' | 'PROOF' | 'UNSURE';

export interface Triage {
  verdict: ImageVerdict;
  score: number;
  reasons: string[];
  /** Odds tokens read by OCR (used later to cross-check the LLM's extraction). */
  odds: string[];
}

const ODDS_TOKEN = /(?:^|[\s(@])([+-]\d{3,4}|\d{1,2}[.,]\d{2,3})(?=$|[\s)])/g;
const MARKET = /\b(ganador|resultado|total|totales|mas de|menos de|over|under|handicap|ambos|doble oportunidad|empate|corners?|tiros de esquina|tarjetas|goleador|goles|puntos|rebotes|asistencias|triples|juegos|set|1x2|moneyline|spread|linea|cuota|momios?|seleccion|mercado)\b/;
const TICKET = /\b(boleto|ticket|apuesta total|apuesta|parlay|combinadas?|sencillas?|simples?|dobles|cupon|bet ?slip|stake|monto|ganancias?|ganancia potencial|posible ganancia|a ganar)\b/;
/** El cupón de bet365 y parecidos: casi siempre un pick (o su resultado, que SETTLED descarta aparte). «Grimes 3+ asistencias»
 * (Rey Analista, 2026-11-08) sacaba 1 punto y se tiraba sin leer. */
const SLIP = /reutilizar selecciones|crear apuesta|cerrar apuesta|\bimp:|su apuesta ha sido aceptada|\bN\+ (puntos|rebotes|asistencias|triples)/i;
const PLAYER_MILESTONE = /\b\d{1,2}\+\s*(puntos|rebotes|asistencias|triples|goles|tiros|remates)/;
const MATCHUP = /[\p{L}.]{3,}\s+(?:vs\.?|v\.?|@|-)\s+[\p{L}]{3,}/iu;
const PROOF = /\b(ganancia total|cobrado|cobrada|pagado|ganada ✅|ganadas|resultados de la|unidades (este|del)|profit|balance|historial|racha|retiro|retirado)\b/;
const SETTLED = /^\s*(GANADOR|GANADA|GANADO|PERDIDA|PERDIDO|WON|LOST|PAGADA|COBRADA)\s*$|^\s*(Ganada|Ganado|Perdida|Perdido|Pagada|Cobrada)\b/m;
const LIVE_TICKET = /posesion del balon|\b\d{1,3}:\d{2}\b.*\bposesion\b/;
const PROMO = /\b(vip|unete|suscribete|descuento|precio|t\.me\/|codigo|premium)\b/;

export function triageImage(ocr: OcrResult | undefined, hints: { captionBetLike?: boolean; contextBetLike?: boolean; tipsterImageFirst?: boolean } = {}): Triage {
  const reasons: string[] = [];
  let score = 0;
  const odds: string[] = [];
  if (hints.captionBetLike) { score += 2; reasons.push('caption'); }
  if (hints.contextBetLike) { score += 1.5; reasons.push('context'); }
  if (hints.tipsterImageFirst) { score += 1; reasons.push('tipster posts picks as images'); }
  if (ocr && ocr.engine !== 'none' && !ocr.error) {
    const t = norm(ocr.text);
    for (const m of ocr.text.matchAll(ODDS_TOKEN)) odds.push(m[1]!.replace(',', '.'));
    if (odds.length) { score += Math.min(3, odds.length); reasons.push(`${odds.length} odds-like numbers`); }
    if (MARKET.test(t)) { score += 1.5; reasons.push('market words'); }
    if (TICKET.test(t)) { score += 1.5; reasons.push('ticket words'); }
    if (MATCHUP.test(ocr.text)) { score += 2; reasons.push('matchup'); }
    if (SLIP.test(t)) { score += 2.5; reasons.push('betting slip'); }
    if (PLAYER_MILESTONE.test(t)) { score += 1.5; reasons.push('player milestone'); }
    // boleto ya resuelto o en juego: la casa le pone «GANADOR»/«GANADA»/«PERDIDA» arriba, o trae estadísticas en vivo
    // (minuto y posesión) — es un resultado, no un pick nuevo (visto en «SISTEMA DE FÚTBOL», 2026-10-21)
    const proof = PROOF.test(t) || SETTLED.test(ocr.text) || LIVE_TICKET.test(t);
    const promo = PROMO.test(t);
    if (proof || promo) {
      reasons.push(proof ? 'profit/proof screenshot' : 'promo text');
      // a "won" ticket or a weekly balance is advertising, not a new pick
      if (!MATCHUP.test(ocr.text) || proof) return { verdict: 'PROOF', score, reasons, odds };
    }
    if (!ocr.text.trim()) reasons.push('no text in image');
    if (score >= 4) return { verdict: 'BET', score, reasons, odds };
    if (score <= 1) return { verdict: 'NOT_BET', score, reasons, odds };
    return { verdict: 'UNSURE', score, reasons, odds };
  }
  // no OCR: decide from caption/context; unsure images still go to the LLM (it returns is_bet)
  return { verdict: score >= 2 ? 'BET' : 'UNSURE', score, reasons: [...reasons, 'no OCR'], odds };
}
