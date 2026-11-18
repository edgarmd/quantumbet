/**
 * Extraction (LLM) → Bet v2. Each leg goes through the market normalizer; the bet is prepared
 * automatically only when every leg is OK. Anything uncertain becomes NEEDS_REVIEW with reasons.
 */
import { parseOddsText } from '../altenar/odds.js';
import { MarketNormalizer, type NormalizeResult } from '../markets/normalizer.js';
import { BetSchema, type Bet, type Leg } from '../model/bet.js';
import { OU_KINDS } from '../model/market.js';
import { normalizeName } from '../catalog/normalize.js';
import type { Extraction, ExtractedLeg } from './schema.js';

export type InterpretedStatus = 'OK' | 'REVIEW' | 'NOT_A_BET' | 'UNRECOGNIZED';

/** Por qué un mensaje que parecía pick NO se avisa: de pago, incompleto (sin partido o sin selección) o de un deporte que no se apuesta. */
export type IgnoreReason = 'paid' | 'incomplete' | 'unsupported' | 'postponed' | 'settled';

export interface InterpretedBet {
  status: InterpretedStatus;
  /** Con NOT_A_BET: por qué se descarta en silencio (sin aviso). */
  ignore?: IgnoreReason;
  bet?: Bet;
  /** Per-leg normalization outcome (same order as the extraction legs). */
  legs: NormalizeResult[];
  reasons: string[];
  warnings: string[];
  confidence: number;
}

export interface ToBetContext {
  requestId: string;
  receivedAt: string;
  channel?: string;
  messageIds?: string[];
  rawText?: string;
  imagePaths?: string[];
  /** Resolve a stake from units / explicit amount (risk module). */
  stakeFor?: (e: Extraction) => number | undefined;
  /** Everything the tip really says (messages + OCR). Odds the model extracted must appear in it. */
  sourceText?: string;
}

/** Deportes que el motor no apuesta: un pick de estos sin `sport` se descarta en silencio (los demás sin `sport` van a revisión). */
/**
 * Mercados que el sistema no arma (ni Playdoit ni Novibet en el catálogo): especiales por minuto, líder tras N juegos en tenis,
 * clasificar/avanzar, estadísticas de jugador que no son goles/puntos/rebotes/asistencias/triples (robos, tapones, paradas, tiros
 * a puerta de un jugador, puntos+asistencias), «ambos reciben tarjeta». También lo que el modelo marcó «mercado no soportado».
 */
/** «Crear apuesta» / totales de 3 opciones: sus líneas enteras son N.5 (más de 0 = más de 0.5). */
const THREE_WAY = /crear apuesta|3 opciones|tres opciones/;
const PROMO_BANNER = /juega con responsabilidad|autoprohibicion|sin diversion no hay juego|apuesta \d+ ?€? ?gana \d+|bono de bienvenida|cuota mejorada|supercuota/;
const UNSUPPORTED_MARKET = /mercado no soportado|antes del minuto|antes del min\b|proximo gol antes|lider (tras|despues|luego)|clasifica|se clasific|avanza de ronda|pasa de ronda|\brobos?\b|\btapones?\b|\bparadas?\b|atajadas|jugador realiza|realiza \d+\+? tiros|ambos equipos recibir|ambos reciben tarjeta|\baces?\b|dobles? faltas?|ambos (?:equipos )?(?:anotan|anotaran|marcan|marcaran)\s+(?:x|\d+)\s*(?:puntos|pts)\b/;
const UNSUPPORTED = /\b(lol|lcs|lec|emea|valorant|cs2?|counter.?strike|dota|mapa \d|esports?|e-sports|padel|f1|formula 1|gran premio|gp \w+|motogp|ufc|mma|boxeo|ping ?pong|tenis de mesa|dardos|darts|inhibidores|coches)\b/;

/**
 * El modelo admite que el mercado no se ve y lo dedujo de la cuota, los % de una encuesta o la posición del botón.
 * Acotado a propósito: «se deduce del argumento» (el tipster lo escribe en el texto) sigue siendo un pick válido.
 */
const GUESSED_MARKET = /(mercado|seleccion|pick)[^.;]{0,40}(inferid|tapad|ocult|borros|censurad|no (es )?visible|no se ve|no se lee)|(inferid|deducid|asumid|se asume|se infiere)[^.;]{0,50}(porcentaje|encuesta|sondeo|votacion|posicion del boton|por la cuota)|\b(encuesta|sondeo|votacion)\b/;
/** Cuota decimal suelta («3,00», «@1.80»): no es una selección. «+1.5» (con signo) sí es una línea escrita. */
const PRICE_ONLY = /^@?\s*\d{1,3}[.,]\d{2}$/;
/** La pierna no dice qué se apuesta: mercado y selección vacíos o solo la cuota. */
const onlyPrice = (l: ExtractedLeg) => {
  const parts = [l.market_text, l.selection_text].map((t) => t?.trim()).filter((t): t is string => !!t);
  return parts.length > 0 && parts.every((t) => PRICE_ONLY.test(t) || (!!l.odds_raw && t === l.odds_raw.trim()));
};

/** Digits of an odds token, format-insensitive ("+100" ~ "100", "1,85" ~ "1.85"). */
const oddsKey = (s: string) => s.replace(',', '.').replace(/^\+/, '').replace(/\s/g, '');

/** Odds the model returned that do not appear anywhere in the source (possible hallucination / misread). */
export function missingOdds(x: Extraction, source: string): string[] {
  const tokens = new Set([...source.matchAll(/[+-]?\d{1,4}(?:[.,]\d{1,3})?/g)].map((m) => oddsKey(m[0])));
  const out: string[] = [];
  for (const raw of [...x.legs.map((l) => l.odds_raw), x.combined_odds_raw]) {
    if (!raw) continue;
    const k = oddsKey(raw.replace(/^@/, ''));
    if (!tokens.has(k) && !tokens.has(k.replace(/^-/, ''))) out.push(raw);
  }
  return out;
}

function rawLeg(l: ExtractedLeg) {
  const odds = parseOddsText(l.odds_raw);
  const participants = l.participants.filter((p) => p?.trim() && p !== l.home && p !== l.away);
  const event = {
    home: l.home?.trim() || undefined,
    away: l.away?.trim() || undefined,
    participants: !l.home && !l.away && participants.length ? participants.slice(0, 2) : undefined,
  };
  if (!event.home && !event.away && !event.participants && l.team) event.participants = [l.team];
  return {
    sport: l.sport!,
    league: l.league ?? undefined,
    event,
    eventText: l.event_text ?? undefined,
    marketText: l.market_text ?? undefined,
    selectionText: [l.selection_text, l.player && l.selection_text && !l.selection_text.includes(l.player) ? `(${l.player})` : undefined].filter(Boolean).join(' ') || undefined,
    line: l.line ?? undefined,
    odds: odds ? (odds.format === 'american' ? { format: 'american' as const, value: odds.american! } : { format: 'decimal' as const, value: odds.decimal }) : undefined,
    oddsText: l.odds_raw ?? undefined,
    suggested: {
      kind: l.suggested_kind ?? undefined,
      period: l.suggested_period ?? undefined,
      side: l.suggested_side ?? undefined,
      team: l.team ?? undefined,
      player: l.player ?? undefined,
      value: l.suggested_value ?? undefined,
      line: l.line ?? undefined,
    },
  };
}

export function extractionToBet(x: Extraction, normalizer: MarketNormalizer, ctx: ToBetContext): InterpretedBet {
  const reasons = [...x.ambiguity_reasons];
  const warnings: string[] = [];
  if (!x.is_bet || !x.legs.length) return { status: 'NOT_A_BET', legs: [], reasons: reasons.length ? reasons : ['el mensaje no es una apuesta'], warnings, confidence: x.overall_confidence };
  const ignored = (ignore: IgnoreReason, why: string): InterpretedBet => ({ status: 'NOT_A_BET', ignore, legs: [], reasons: [why, ...reasons], warnings, confidence: x.overall_confidence });
  // un trato con el pick a la vista es apostable aunque el modelo lo marque también como gancho
  if (x.is_paid_teaser && !x.is_trato) return ignored('paid', 'pick de pago: lo anuncia pero no lo revela');
  // sin partido identificable (ni equipos, ni jugador, ni evento escrito) o sin selección, no hay nada que apostar
  // un equipo o jugador nombrado basta aunque no se diga el rival («Gana Djokovic segundo set», «Portugal gana o empata»): el
  // resolvedor busca su partido. El «missing: event» del modelo solo cuenta si de verdad nadie está nombrado.
  const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const noEvent = (l: ExtractedLeg) => !l.home?.trim() && !l.away?.trim() && !l.participants.some((p) => p?.trim()) && !l.team?.trim() && !l.player?.trim() && !l.event_text?.trim();
  const named = (l: ExtractedLeg) => !!(l.home || l.away || l.team || l.player || l.participants.length);
  // un JUGADOR de un deporte de equipos sin su partido («Wemby 7+ · 4.10», missing: event, 51972) no basta: el resolvedor busca
  // equipos, y «Wemby» no lo es. En tenis el jugador sí es el participante.
  const tok = (s: string) => fold(s).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w.length >= 3);
  const samePerson = (a: string, b: string) => { const A = tok(a); const B = tok(b); return A.some((w) => B.some((v) => v === w || (w.length >= 4 && v.length >= 4 && (v.startsWith(w.slice(0, 4)) || w.startsWith(v.slice(0, 4)))))); };
  const playerOnly = (l: ExtractedLeg) => l.sport !== 'tennis' && !!l.player?.trim() && !l.home?.trim() && !l.away?.trim() && !l.team?.trim() && !l.event_text?.trim()
    && (x.missing?.includes('event') || l.participants.every((p) => !p?.trim() || samePerson(p, l.player!)));
  if ((x.missing?.includes('event') && !x.legs.some(named)) || x.legs.some(noEvent) || x.legs.some(playerOnly)) return ignored('incomplete', 'pick incompleto: no dice el partido');
  if (x.missing?.includes('selection') || x.legs.every((l) => !l.selection_text && !l.market_text)) return ignored('incomplete', 'pick incompleto: no dice la selección');
  // regla del usuario (2026-11-06): si ni la captura ni el mensaje dicen QUÉ se apuesta, no se adivina. Caso Sevilla–Alavés:
  // mercado tapado, solo dos botones 3,00 / 1,80 con %; la IA «asumió» Sevilla ganador (estaba a 1,35). Se descarta como incompleto.
  if (x.legs.some((l) => onlyPrice(l)) || [...x.ambiguity_reasons, ...x.legs.flatMap((l) => l.ambiguity_reasons)].some((a) => GUESSED_MARKET.test(fold(a)))) {
    return ignored('incomplete', 'pick incompleto: la captura no muestra qué se apuesta (no se adivina)');
  }
  // una sola pierna de un deporte que no se apuesta tumba la combinada (no se puede armar); el mensaje también delata el deporte (🎮 🏓 «pádel»)
  const sourceUnsupported = !!ctx.sourceText && (UNSUPPORTED.test(fold(ctx.sourceText)) || /🎮|🏓|🏎/u.test(ctx.sourceText));
  // sin deporte NI liga: casi siempre esports con nombres de equipo («Aurora vs 9z»); con liga (Liga MX) va a revisión como antes
  const unsupported = (l: ExtractedLeg) => !l.sport && (!l.league || sourceUnsupported || UNSUPPORTED.test(fold([l.league, l.event_text, l.market_text, l.selection_text, ...l.participants, ...l.ambiguity_reasons, ...x.ambiguity_reasons].filter(Boolean).join(' '))));
  // 🎮 / 🏓 en el mensaje del canal son esports / ping pong aunque la IA le ponga fútbol al «Lyon» (llm:eval 2026-11-06: «GANA LYON STAKE 100. 🎮»)
  if (ctx.sourceText && /🎮|🏓/u.test(ctx.sourceText.split(/texto le[ií]do por ocr/i)[0] ?? '')) return ignored('unsupported', 'deporte que no se apuesta (esports, pádel, F1, ping pong…)');
  if (x.legs.some(unsupported)) return ignored('unsupported', 'deporte que no se apuesta (esports, pádel, F1, ping pong…)');
  // mercados que no se pueden armar (auditoría 2026-10-22): nunca se convierten en otro parecido; el pick no se avisa
  const marketOf = (l: ExtractedLeg) => fold([l.market_text, l.selection_text, ...l.ambiguity_reasons].filter(Boolean).join(' '));
  const badLeg = x.legs.find((l) => UNSUPPORTED_MARKET.test(marketOf(l)));
  if (badLeg) return ignored('unsupported', `mercado que no se puede armar: «${[badLeg.market_text, badLeg.selection_text].filter(Boolean).join(' ').slice(0, 80)}»`);
  // la propia captura dice que el partido se aplazó (Pro Analyst Castellón–Eibar, 2026-11-06): lectura correcta, pero no se apuesta
  // solo lo que dice la CAPTURA (el cupón de la casa marca «APLAZADO»), no el texto del tipster («el de ayer se aplazó, hoy…»)
  const ocrPart = ctx.sourceText?.split(/texto le[ií]do por ocr/i).slice(1).join(' ');
  if (ocrPart && /\b(aplazad[oa]|pospuest[oa]|postponed)\b/.test(fold(ocrPart))) return ignored('postponed', 'partido aplazado (lo dice la captura): no se apuesta');
  // captura del celular de OTRO canal de Telegram («CUOTA 3.00 LADY · 27 suscriptores», «Canal creado», barra «Post»): es la
  // publicidad / prueba de un pick de pago mandado en otro grupo, no un pick para apostar (LADY DOBLE LL y S.P.R.T.S APSTS, 2026-11-17)
  if (ocrPart && telegramChannelScreenshot(ocrPart)) return ignored('paid', 'pick de pago: es la captura de otro canal de Telegram (publicidad de su grupo), no un pick para apostar');
  // la captura de un pick YA ganado («ACERTADO!», «GANADA ✅»): es presumir el resultado, no un pick nuevo (SM Apuestas 68724, 2026-11-09)
  if (ocrPart && /\bacertad[oa]s?\b|\b(ganad[oa]|cobrad[oa])\s*[!✅]|✅\s*(ganad|acertad|cobrad)/iu.test(fold(ocrPart))) return ignored('settled', 'es el resultado de un pick ya jugado (dice ACERTADO/GANADA), no un pick nuevo');
  // captura EN VIVO (marcador con reloj: «3° C 12:00», «2° Tiempo - 84:02», «HT»): se puede meter, pero avisando (2026-11-09)
  const live = !!ocrPart && /\b\d\s*[°º]?\s*c\s+\d{1,2}:\d{2}\b|\b(1er|2[°º]?|primer|segundo)\s*tiempo\s*-\s*\d{1,3}:\d{2}\b|^\s*(ht|descanso|en vivo|en directo|live)\s*$/im.test(fold(ocrPart));
  if (live) warnings.push('captura EN VIVO: el partido ya está corriendo, la cuota cambia rápido');
  // publicidad de una casa (banner con su leyenda legal), no un pick del canal
  if (ctx.sourceText && PROMO_BANNER.test(fold(ctx.sourceText))) return ignored('unsupported', 'publicidad de una casa, no un pick del canal');

  const results: NormalizeResult[] = [];
  const legs: Leg[] = [];
  let review = false;
  if (ctx.sourceText) {
    const miss = missingOdds(x, ctx.sourceText);
    if (miss.length) {
      review = true;
      reasons.push(`la cuota ${miss.join(', ')} no aparece en el mensaje ni en el texto de la imagen`);
    }
  }
  x.legs.forEach((l, i) => {
    const tag = x.legs.length > 1 ? `pierna ${i + 1}: ` : '';
    if (!l.sport) {
      results.push({ status: 'REVIEW', confidence: 0, notes: ['deporte no identificado'], warnings: [] });
      reasons.push(`${tag}deporte no identificado`);
      review = true;
      return;
    }
    const r = normalizer.normalize(rawLeg(l), { betId: ctx.requestId });
    // «Más de 0.0 · 3 opciones», «Menos de 6 goles» de un «Crear apuesta»: más de N (o menos de N) de 3 vías = N±0.5
    if (r.leg && THREE_WAY.test(fold(`${ctx.sourceText ?? ''} ${l.market_text ?? ''}`)) && r.leg.selection.line !== undefined && Number.isInteger(r.leg.selection.line) && OU_KINDS.has(r.leg.market.kind)) {
      const side = r.leg.selection.side;
      if (side === 'over' || side === 'under') r.leg.selection.line += side === 'over' ? 0.5 : -0.5;
    }
    results.push(r);
    reasons.push(...l.ambiguity_reasons.map((a) => `${tag}${a}`));
    if (l.ambiguity_reasons.length) review = true;
    warnings.push(...r.warnings.map((w) => `${tag}${w}`));
    if (r.status !== 'OK') {
      review = true;
      reasons.push(...r.notes.map((n) => `${tag}${n}`));
    }
    if (l.odds_raw && !parseOddsText(l.odds_raw)) {
      review = true;
      reasons.push(`${tag}cuota «${l.odds_raw}» ilegible`);
    }
    if (r.leg) legs.push(r.leg);
    // revisión cruzada: el mensaje dice «GANA <el otro equipo>» y la pierna va al equipo contrario (auditoría, NBA 14293)
    const leg0 = r.leg;
    if (leg0 && ctx.sourceText && leg0.selection.team && leg0.event.home && leg0.event.away && ['moneyline', 'match_result', 'draw_no_bet'].includes(leg0.market.kind)) {
      const key = (n: string) => normalizeName(n).tokens.reduce((a, b) => (b.length > a.length ? b : a), '');
      const mine = key(leg0.selection.team);
      const other = [leg0.event.home, leg0.event.away].map(key).find((k) => k && k !== mine);
      const src = fold(ctx.sourceText);
      if (other && new RegExp(`\\bgana(?:r|ra)?\\s+(?:el |la |los )?(?:\\w+\\s+)?${other}\\b`).test(src) && !new RegExp(`\\bgana(?:r|ra)?\\s+(?:el |la |los )?(?:\\w+\\s+)?${mine}\\b`).test(src)) {
        review = true;
        reasons.push(`${tag}el mensaje dice que gana el otro equipo: revisa a quién va la apuesta`);
      }
    }
  });

  // dos estadísticas de jugador en una selección («Dončić puntos y asistencias»): no existe ese mercado; nunca se arma solo una parte
  if (results.some((r) => r.notes.some((n) => /several player stats/.test(n)))) return ignored('unsupported', 'prop combinado de jugador (dos estadísticas): no se puede armar');
  if (results.some((r) => r.status === 'UNRECOGNIZED')) {
    return { status: 'UNRECOGNIZED', legs: results, reasons, warnings, confidence: x.overall_confidence };
  }
  if (legs.length !== x.legs.length) return { status: 'REVIEW', legs: results, reasons, warnings, confidence: x.overall_confidence };

  const type = legs.length > 1 ? 'parlay' : 'single';
  if (x.bet_type !== 'unknown' && x.bet_type !== type) {
    review = true;
    reasons.push(`el modelo dice ${x.bet_type === 'parlay' ? 'parlay' : 'sencilla'} pero hay ${legs.length} selecciones`);
  }
  const combined = parseOddsText(x.combined_odds_raw);
  const stake = ctx.stakeFor?.(x);
  const candidate = {
    version: 2 as const,
    requestId: ctx.requestId,
    receivedAt: ctx.receivedAt,
    type,
    legs,
    odds: type === 'parlay' && combined ? (combined.format === 'american' ? { format: 'american' as const, value: combined.american! } : { format: 'decimal' as const, value: combined.decimal }) : undefined,
    stake: stake ? { amount: stake } : undefined,
    source: { channel: ctx.channel, messageIds: ctx.messageIds, rawText: ctx.rawText?.slice(0, 8000), imagePaths: ctx.imagePaths },
    meta: { confidence: x.overall_confidence, ambiguities: reasons.length ? reasons : undefined, ...(x.is_trato ? { deal: 'trato' as const } : {}) },
  };
  const parsed = BetSchema.safeParse(candidate);
  if (!parsed.success) {
    return { status: 'REVIEW', legs: results, reasons: [...reasons, ...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)], warnings, confidence: x.overall_confidence };
  }
  return { status: review ? 'REVIEW' : 'OK', bet: parsed.data, legs: results, reasons, warnings, confidence: x.overall_confidence };
}

/** El texto OCR trae la cabecera de un canal o grupo de Telegram («27 suscriptores», «1.2K miembros») o su pantalla de inicio. */
export function telegramChannelScreenshot(ocr: string): boolean {
  const t = ocr.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const header = /(^|\n)\s*[\d.,]+\s*k?\s+(suscriptores|subscribers|miembros|members)\s*($|\n)/.test(t);
  const chrome = /(^|\n)\s*(post|mensaje|message|publicar|difundir|broadcast)\s*($|\n)|canal creado|channel created/.test(t);
  return header || (chrome && /\bapuesta de pago\b|\bla mando aqui\b|\bvip\b/.test(t));
}
