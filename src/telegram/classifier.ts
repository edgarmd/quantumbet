/**
 * Message Classification — runs on EVERY message, before any expensive step (OCR, LLM).
 *
 * Deterministic and cheap (< 1 ms): weighted signals, not single keywords. "cuota", "stake", "over"
 * or "ganador" alone never make a bet; promotions of VIP groups, profit screenshots and results are
 * recognized as such. Labels:
 *
 *   BET       looks like a complete or nearly complete pick (matchup/market + odds/stake…)
 *   FRAGMENT  a piece that belongs to a nearby pick ("Cuota 1.85", "Stake 3/10", "Vamos con este")
 *   IMAGE     a photo whose caption/context does not decide it (image triage decides)
 *   RESULT    outcome of a previous pick (✅ ganada, ❌, "cobramos", "green")
 *   PROMO     advertising: VIP/paid groups, offers, links, profit boasts, bookmaker bonuses
 *   CHATTER   anything else
 */
import { norm } from '../markets/text.js';
import { hasPhoto, type TgMessage } from './model.js';

export type MessageLabel = 'BET' | 'FRAGMENT' | 'IMAGE' | 'RESULT' | 'PROMO' | 'CHATTER';

export interface Classification {
  label: MessageLabel;
  /** Bet evidence score (higher = more bet-like). */
  score: number;
  reasons: string[];
  features: {
    matchup: boolean;
    market: boolean;
    odds: boolean;
    stake: boolean;
    intro: boolean;
    promo: number;
    result: number;
    photo: boolean;
  };
}

const MATCHUP = /[\p{L}\d.]{2,}\s+(?:vs\.?|v\.?|x|contra|@|-|–)\s+[\p{L}\d]{2,}/iu;
const MARKET = /\b(ml|moneyline|money line|gana|ganador|ganar|victoria|over|under|mas de|menos de|altas?|bajas?|o\d|u\d|handicap|hcp|ah|spread|linea|ambos (equipos )?(marcan|anotan)|btts|gg|doble oportunidad|1x|x2|dnb|empate|draw|corners?|tiros de esquina|tarjetas|goleador|anota|puntos|pts|rebotes|asistencias|triples|juegos|games|sets?|1x2|resultado final|marcador exacto|total|totales|run ?line|puck ?line|primer tiempo|1t|2t|1h|2h|q[1-4])\b/;
/** Team + signed line ("Celtics -5.5", "Atlas +0.5"): a handicap pick. */
const TEAM_LINE = /\p{L}{3,}\s+[+-]\d{1,2}(?:[.,]\d{1,2})?(?!\d)/u;
const ODDS = /(?:\([+-]\d{3,4}\)|@\s?\d{1,2}[.,]\d{1,3}\b|\bcuota:?\s*\d{1,2}[.,]\d{1,3}\b|\bmomio:?\s*[+-]?\d{2,4}\b|(?:^|\s)[+-]\d{3,4}\b|\bodds?:?\s*\d{1,2}[.,]\d{1,3}\b|\b\d[.,]\d{2}\b)/;
const STAKE = /\b(stake|unidad(es)?|units?|\d+(\.\d+)?\s*u\b|\d{1,2}\s*\/\s*10\b|monto|inversion|apuesta de \$?\d+)/;
const INTRO = /\b(vamos con|va(mos)? por|pick( del dia| de hoy)?|apuesta( del dia| de hoy)?|pronostico (gratuito|gratis|del dia)|apuesta (gratuita|gratis) (de|para|del)|veo valor en|jugada|parlay|parley|combinada|combinado|sencilla|single|reto|free ?pick|pick gratis|mi pick|analisis|hoy juega|nos vamos con)\b/;
const SPORT_EMOJI = /[⚽🏀🎾🏈⚾🏒]/u;
/** Capitalized words that are NOT pick vocabulary: a named team/player ("Monterrey ML @ 2.00"). */
const NOT_NAMES = new Set(['cuota', 'stake', 'mercado', 'seleccion', 'selección', 'pick', 'parlay', 'parley', 'hoy', 'vamos', 'apuesta', 'total', 'over', 'under', 'ml', 'vip', 'today', 'combinada', 'sencilla', 'momio', 'monto', 'jugada', 'free', 'gratis', 'resultado', 'ganador', 'handicap', 'hándicap', 'más', 'menos', 'ambos', 'final', 'green', 'la', 'el', 'los', 'las', 'de', 'del', 'con', 'por', 'y']);
/** Un equipo/jugador escrito en Tipo Título («Atalanta», «Real Madrid»): más fiable que las MAYÚSCULAS de los ganchos. */
function namedTitle(raw: string): boolean {
  for (const w of raw.match(/\b\p{Lu}\p{Ll}{2,}/gu) ?? []) if (!NOT_NAMES.has(w.toLowerCase()) && !COMMON_TITLE.has(w.toLowerCase())) return true;
  return false;
}
const COMMON_TITLE = new Set(['como', 'muy', 'esta', 'este', 'para', 'pero', 'aqui', 'hoy', 'ayer', 'familia', 'buenos', 'buenas', 'gracias', 'atentos', 'recordar', 'apostar', 'entrar', 'click', 'link', 'grupo', 'canal', 'trato', 'modo', 'cuota', 'stake', 'veo', 'argumento', 'deporte', 'pronóstico', 'pronostico', 'gratis', 'gratuito', 'gratuita', 'si', 'yo', 'os', 'te', 'mis', 'otra', 'otro', 'una', 'uno', 'ya', 'todo', 'todos', 'que', 'qué', 'cómo', 'muchos', 'mañana', 'noche', 'semana', 'jueves', 'viernes', 'sábado', 'domingo', 'lunes', 'martes', 'miércoles']);

function namedSelection(raw: string): boolean {
  for (const w of raw.match(/\p{Lu}[\p{L}]{2,}/gu) ?? []) if (!NOT_NAMES.has(w.toLowerCase())) return true;
  return false;
}

const PROMO_WORDS: Array<[RegExp, number, string]> = [
  [/\b(vip|premium|privado|exclusivo)\b/, 1, 'vip'],
  [/\b(suscri\w*|unete|inscribete|registrate|ingresa al|entra al|acceso|cupos?|lugares disponibles)\b/, 1.5, 'join'],
  [/\b(precio|costo|pago|paga|mensual(idad)?|semanal|membresia|paquete|oferta|descuento|promo(cion)?|codigo|cupon de)\b/, 1.5, 'price'],
  [/\b(escribeme|mandame|dm|inbox|whatsapp|informes|info al)\b/, 1, 'contact'],
  [/\b(garantizad[oa]s?|100% seguro|fijas?|amarrad[oa]s?|sin riesgo)\b/, 1, 'guarantee'],
  [/\b(bono|freebet|free bet|apuesta gratis|deposita|deposito|casa de apuestas|registro en)\b/, 1.5, 'bookmaker promo'],
  [/\b(resultados de la (semana|mes)|balance|profit|ganancias?|rentabilidad|unidades (este|del) (mes|semana)|racha|yield|roi)\b/, 1.5, 'track record'],
  [/\b(testimonio|gracias por confiar|clientes|miembros|seguidores)\b/, 1.5, 'testimonial'],
];

/**
 * Picks de PAGO y sus ganchos (medido contra 375 mensajes reales etiquetados, tests/fixtures/telegram/etiquetado-2026-10.jsonl):
 * plazas/cupos, «modo trato», amaños/pactados/«info 100 %», stakazos de pago (diamante, estelar…), grupos privados, retos,
 * precios y enlaces de cobro. Cuentan como publicidad: no gastan OCR ni modelo ni llegan como aviso.
 */
const PAID_WORDS: Array<[RegExp, number, string]> = [
  [/\b(plazas?|cupos?)\b/, 2, 'plazas/cupos (pago)'],
  [/\b(modo trato|trato (pago|stakazo|ufc|del dia|de hoy)|el trato|aceptas el trato|super trato|trato [\w ]{2,25} disponible|ultimo trato|pagas cuando ganes|regalar un trato)\b/, 2, 'trato (pago)'],
  [/\b(amanos?|amanado|pactado|chivatazo|info(rmacion)? (100|privilegiada|top|real|muy top)|mega ?info|tengo info|ya ganada|partido unico)\b/, 2, 'amaño/info (pago)'],
  [/\b(megapack|mega reto|reto (seguro|x\d+|hasta)|haremos el reto|metodo seguro)\b/, 2, 'reto/pack (pago)'],
  [/\bstakazo (\d+ )?(diamante|estelar|nocturno|garantia|nations|historico|cuota \d)|stake 500\b/, 1.5, 'stakazo de pago'],
  [/\b(grupos? (vip|premium|privados?|stakazo)|servicios? (premium|privados?)|en el (vip|premium)|del vip|las de pago|apuesta de pago|grupo de pago)\b/, 1.5, 'grupo de pago'],
  [/(\d+(?:[.,]\d+)?\s?(€|eur\b|euros|dolares|usd)|\$\s?\d{2,3}[.,]\d{3}|\b\d+ ?€)/, 1, 'precio'],
  [/(t\.me\/\+|t\.me\/joinchat|premiumpay|kunfupay|overoption|tipsterpage|hotmart|pay\.|store\.)/, 2, 'enlace de pago/grupo'],
  [/🔒|🔐/u, 1, 'candado'],
];

/** Publicidad de casas / afiliados: «Cuota Winamax 📲 Click aquí 🔞 +18 Juego responsable», «crea tu cuenta», «bono». */
const AFFILIATE_WORDS: Array<[RegExp, number, string]> = [
  [/\b(click aqui|haz click|crea tu cuenta|reclama tus|registrate aqui|bono de bienvenida|juego responsable|se aplica t&c|la comunidad numero)\b/, 2, 'afiliado'],
];

const RESULT_WORDS: Array<[RegExp, number, string]> = [
  [/✅|✔️|☑️/u, 1, '✅'],
  [/❌|✖️|🔴/u, 1, '❌'],
  [/\b(ganada|ganado|acertada|cobrada|cobramos|ganamos|green|verde|win|winner ✅|pagada|se cobro|cumplida)\b/, 1.5, 'won'],
  [/\b(perdida|perdimos|fallada|red|roja|se nos fue|no entro|no se dio|lose|lost)\b/, 1.5, 'lost'],
  [/\b(nula|void|push|reembolso|cashout|cash out)\b/, 1.5, 'void'],
  [/\b(resumen (de|del) (hoy|ayer|la semana|sabado|domingo|lunes|martes|miercoles|jueves|viernes)|resumen apuestas|ultim[ao]s (apuestas|pronosticos|stakazos)|lectura perfecta|racha|pleno|plenazo|verdazo|en verde|para dentro|ya dentro|acertad[oa]s?|fallad[oa]|exhibicion|sin despeinarnos|doblete|numeros hablan|llevamos \d+\/\d+|\d+\/\d+ (apuestas|seguidas))\b/, 2, 'resumen/racha'],
  [/\b(win|ganado|ganada)\b.*✅|✅.*\b(win|ganado|ganada)\b/u, 1, 'ganada'],
  [/@\s?\d[.,]\d+ dentro|\bdentro\s?!/, 1.5, 'dentro'],
  // formatos vistos en los canales del 8 al 21 de octubre
  [/💔/u, 1, '💔'],
  [/\b(resumen de (las|nuestras) apuestas|estadisticas (de las )?apuestas|balance (provisional|neto|semanal|mensual)|\d+ verdes y \d+ rojos|% de acierto|\+?\d+(?:[.,]\d+)? ?€ ganados|que paso con (el|la) (stakazo|cuota|apuesta)|ya se gano|se queda nula|con solo las apuestas gratuitas|resumen de la semana)\b/, 2, 'resumen/racha'],
  [/\b(ft|final|termino|finalizo|resultado:?)\b\s*\d+\s*[-:]\s*\d+/, 1, 'final score'],
];

const score = (t: string, list: Array<[RegExp, number, string]>, reasons: string[]) =>
  list.reduce((a, [re, w, why]) => (re.test(t) ? (reasons.push(why), a + w) : a), 0);

export interface ClassifierContext {
  /** Validated tipster pattern matched this message (boost). */
  validatedPattern?: boolean;
}

export function classifyMessage(m: Pick<TgMessage, 'text' | 'media' | 'photos' | 'urls' | 'forwarded'>, ctx: ClassifierContext = {}): Classification {
  const raw = m.text ?? '';
  const t = norm(raw);
  const reasons: string[] = [];
  const photo = hasPhoto(m as TgMessage);
  const promoReasons: string[] = [];
  const resultReasons: string[] = [];
  const paid = score(t + ' ' + raw, PAID_WORDS, promoReasons);
  // el pie de afiliado («código promocional», «click aquí») es publicidad, pero no tapa un pick que venga arriba
  let promo = score(t, PROMO_WORDS, promoReasons) + paid + score(t, AFFILIATE_WORDS, promoReasons) + Math.min(2, (m.urls?.length ?? 0) * 1);
  if (m.urls?.length) promoReasons.push(`${m.urls.length} link(s)`);
  const checks = (raw.match(/✅|✔️/gu) ?? []).length;
  // varias líneas que empiezan con ✅/❌/💔 = lista de picks ya calificados («✅ Under 17.5 @2.00 · 💔 Swiatek segundo set»)
  const markedLines = raw.split('\n').filter((l) => /^\s*[•▫️-]?\s*(✅|❌|💔|✔️|☑️|✖️)/u.test(l)).length;
  let result = score(t + ' ' + raw, RESULT_WORDS, resultReasons) + (checks >= 3 ? (resultReasons.push(`${checks}×✅`), 2) : 0) + (markedLines >= 2 ? (resultReasons.push(`${markedLines} líneas calificadas`), 2) : 0);
  const f = {
    matchup: MATCHUP.test(raw) || MATCHUP.test(t),
    market: MARKET.test(t) || TEAM_LINE.test(raw),
    odds: ODDS.test(t),
    stake: STAKE.test(t),
    intro: INTRO.test(t),
    promo,
    result,
    photo,
  };
  // captura con un pie corto que celebra («PAM ✅✅», «Otro ✅ para la colección») y sin mercado ni cuota: boleto ya ganado
  if (photo && checks >= 1 && t.length <= 60 && !f.odds && !f.market) { result += 2; resultReasons.push('captura celebrando'); }
  let bet = 0;
  if (f.matchup) { bet += 2; reasons.push('matchup'); }
  if (f.market) { bet += 1.5; reasons.push('market words'); }
  if (f.odds) { bet += 1.5; reasons.push('odds'); }
  if (f.stake) { bet += 1; reasons.push('stake'); }
  if (f.intro) { bet += 1; reasons.push('pick intro'); }
  if (SPORT_EMOJI.test(raw)) { bet += 0.5; reasons.push('sport emoji'); }
  if (!f.matchup && namedSelection(raw) && (f.market || f.odds)) { bet += 1; reasons.push('named selection'); }
  if (ctx.validatedPattern) { bet += 2; reasons.push('validated tipster pattern'); }
  // promotion talk dilutes bet evidence; a real pick rarely carries links or prices
  if (promo >= 2) bet -= 1;

  const out = (label: MessageLabel, extra: string[] = []): Classification => ({ label, score: +bet.toFixed(2), reasons: [...reasons, ...extra], features: f });

  // de pago / gancho (plazas, trato, amaño, enlaces de cobro): manda aunque traiga cuota y mercado… SALVO que el mensaje revele el
  // pick (partido o equipo en Tipo Título + mercado + cuota): el stakazo GRATIS de un «modo trato» (lo metes; si gana, piden pagar la
  // siguiente) o un pick con link al pie. Amaños, plazas y retos nunca: lo que venden no está en el mensaje.
  const revealed = f.odds && f.market && (f.matchup || namedTitle(raw)) && !/amano|pactado|plazas?|cupos?|megapack|reto|ya ganada|info(rmacion)? (100|privilegiada|top)/.test(t);
  if (paid >= 2 && !revealed) return out('PROMO', promoReasons);
  if (paid >= 2) return out('BET', [/trato/.test(t) ? 'trato con el pick a la vista' : 'pick a la vista con publicidad']);
  // results: a pick being graded (✅ + "ganada") — unless it clearly also carries a NEW pick with odds
  const newPick = f.odds && f.market && (f.matchup || namedSelection(raw));
  if (result >= 2 && !(newPick && result < 3)) return out('RESULT', resultReasons);
  // advertising wins over weak bet evidence; strong picks with a small promo footer stay picks
  if (promo >= 2.5 && bet < 5) return out('PROMO', promoReasons);
  if (promo >= 1.5 && bet < 3) return out('PROMO', promoReasons);
  const complete = (f.matchup || f.market) && (f.odds || f.stake || f.market);
  const named = !f.matchup && namedSelection(raw);
  if (bet >= 3.5 && complete) return out('BET');
  if (photo) return out('IMAGE', f.intro ? ['caption intro'] : []);
  const short = t.replace(/\s+/g, ' ').length <= 60;
  if ((f.odds || f.stake || f.intro) && short && !f.matchup && !(named && f.market && f.odds)) return out('FRAGMENT');
  if (bet >= 3 && (f.matchup || f.market)) return out('BET', ['weak']);
  if (f.intro && short) return out('FRAGMENT');
  return out('CHATTER');
}
