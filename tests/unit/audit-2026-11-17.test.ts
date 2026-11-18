import { describe, expect, it } from 'vitest';
import { findEvent } from '../../src/books/novibet/picks.js';
import type { NovibetMatch } from '../../src/books/novibet/feed.js';
import type { Extraction, ExtractedLeg } from '../../src/interpret/schema.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';
import { marketSeed } from '../../src/markets/dictionary.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { parseMarketText } from '../../src/markets/rules.js';
import { AliasStore } from '../../src/store/aliases.js';
import { Store } from '../../src/store/db.js';

// Auditoría de lecturas 2026-11-17: texto del tipster → mercado. Regla de oro: nunca adivinar el mercado.

const aliases = new AliasStore(Store.memory());
aliases.seed(marketSeed());
const norm = new MarketNormalizer(aliases);
const leg = (l: Partial<ExtractedLeg>): ExtractedLeg => ({
  sport: 'soccer', league: null, home: null, away: null, participants: [], event_text: null, event_time_raw: null, market_text: null, selection_text: null,
  line: null, odds_raw: null, team: null, player: null, suggested_kind: null, suggested_period: null, suggested_side: null, suggested_value: null,
  confidence: 0.95, ambiguity_reasons: [], ...l,
});
const ex = (legs: ExtractedLeg[], extra: Partial<Extraction> = {}): Extraction => ({ is_bet: true, bet_type: legs.length > 1 ? 'parlay' : 'single', legs, combined_odds_raw: null, stake_raw: null, units: null, separate_singles: false, overall_confidence: 0.95, ambiguity_reasons: [], is_paid_teaser: false, is_trato: false, missing: [], ...extra } as unknown as Extraction);
const ctx = { requestId: 'a', receivedAt: new Date().toISOString() };

describe('1. props NBA «N o más» / «al menos N» (51972, 51823 · PENDIENTE §10.1)', () => {
  const SA = { sport: 'basketball' as const, home: 'SA Spurs', away: 'UTA Jazz' };
  it('«7 o más asistencias» de un jugador es su prop 7+, no ganador', () => {
    const r = parseMarketText('Asistencias · 7 o más asistencias (Victor Wembanyama)', SA);
    expect(r).toMatchObject({ kind: 'player_assists', player: 'Victor Wembanyama', value: '7+' });
  });
  it('«al menos 7 asistencias» no es «menos de 7»', () => {
    const r = parseMarketText('Asistencias · al menos 7 asistencias Wembanyama', SA);
    expect(r).toMatchObject({ kind: 'player_assists', value: '7+' });
    expect(r.side).not.toBe('under');
  });
  it('un nombre con una estadística sin entender nunca es «ganador» (Wemby / Wagner tal cual llegaron)', () => {
    for (const [m, s, p] of [['asistencias', '7 o más asistencias (Wemby)', 'Wemby'], ['asistencias', '10 o más asistencias (Wagner)', 'Wagner']] as const) {
      const r = parseMarketText(`${m} · ${s}`, { sport: 'basketball', participants: [p] });
      expect(r.kind).not.toBe('moneyline');
    }
  });
  it('«2 o más goles» es más de 1.5', () => {
    expect(parseMarketText('Total de goles · 2 o más goles', { sport: 'soccer', home: 'A', away: 'B' })).toMatchObject({ kind: 'total', side: 'over', line: 1.5 });
  });
});

describe('2. hándicap de básquet con «puntos» conserva el signo (51538, 58930, 51908, 51928, 51969)', () => {
  const nba = (home: string, away: string, market: string, selection: string, extra: Partial<ExtractedLeg> = {}) =>
    norm.normalize({ sport: 'basketball', event: { home, away }, marketText: market, selectionText: selection, suggested: { kind: 'handicap', ...(extra as object) } });
  it('«Encuentro - Hándicap - BKN Nets +9.5 puntos» = hándicap BKN +9.5', () => {
    const r = nba('BKN Nets', 'NO Pelicans', 'Hándicap', 'Encuentro - Hándicap - BKN Nets +9.5 puntos');
    expect(r.leg?.market.kind).toBe('handicap');
    expect(r.leg?.selection).toMatchObject({ side: 'home', team: 'BKN Nets', line: 9.5 });
    expect(r.leg?.selection.player).toBeUndefined();
  });
  it('«POR Trail Blazers -3.5 puntos» = -3.5, nunca «menos de 3.5»', () => {
    const r = nba('POR Trail Blazers', 'SAC Kings', 'Hándicap', 'Encuentro - Hándicap - POR Trail Blazers -3.5 puntos');
    expect(r.leg?.selection).toMatchObject({ side: 'home', line: -3.5 });
    expect(r.status).toBe('OK');
  });
  it('«Hándicap: SA Spurs -3.5 Puntos» y «BOS Celtics -3.5 puntos» (visita)', () => {
    expect(nba('SA Spurs', 'UTA Jazz', 'Hándicap', 'Hándicap: SA Spurs -3.5 Puntos').leg?.selection).toMatchObject({ side: 'home', line: -3.5 });
    expect(nba('MIL Bucks', 'BOS Celtics', 'Hándicap', 'BOS Celtics -3.5 puntos').leg?.selection).toMatchObject({ side: 'away', line: -3.5 });
  });
  it('sin la palabra hándicap, «BKN Nets +8.5 puntos» tampoco es un prop del jugador «BKN»', () => {
    const r = parseMarketText('BKN Nets +8.5 puntos', { sport: 'basketball', home: 'BKN Nets', away: 'MEM Grizzlies' });
    expect(r).toMatchObject({ kind: 'handicap', line: 8.5, side: 'home' });
  });
});

describe('3. tenis «gana un set» (51886, 49133, 51874)', () => {
  it('«Sabalenka gana algún set» = gana al menos un set, no ganador del partido', () => {
    expect(parseMarketText('gana algún set · Sabalenka gana algún set', { sport: 'tennis', home: 'Andreeva', away: 'Sabalenka' })).toMatchObject({ kind: 'wins_a_set', side: 'yes', marketTeam: 'away', team: 'Sabalenka' });
  });
  it('«Un set Pegula»', () => {
    expect(parseMarketText('Un set · Pegula', { sport: 'tennis', participants: ['Pegula'] })).toMatchObject({ kind: 'wins_a_set', side: 'yes', team: 'Pegula' });
  });
  it('«Aryna Sabalenka - Sí · Jugador - Ganará 1 set» no es el ganador del 1er set', () => {
    const r = parseMarketText('Jugador - Ganará 1 set · Aryna Sabalenka - Sí', { sport: 'tennis', home: 'Aryna Sabalenka', away: 'Elina Svitolina' });
    expect(r).toMatchObject({ kind: 'wins_a_set', side: 'yes', marketTeam: 'home' });
    expect(r.period).toBeUndefined();
  });
  it('«Sinner gana 1° set» sigue siendo el ganador del primer set', () => {
    expect(parseMarketText('Sinner gana 1° set', { sport: 'tennis', home: 'Carlos Alcaraz', away: 'Jannik Sinner' })).toMatchObject({ kind: 'moneyline', period: 'set_1', side: 'away' });
  });
});

describe('4. tenis: totales de juegos de un set y «Jugador y menos de N» (51847, 51205)', () => {
  it('«menos de 10.5 juegos 2º set (Muchova)» es el total del 2º set, no juegos de Muchova', () => {
    const r = norm.normalize({ sport: 'tennis', event: { participants: ['Muchova'] }, marketText: 'juegos 2º set', selectionText: 'menos de 10.5 juegos 2º set (Muchova)', suggested: { kind: 'total', period: 'set_2', side: 'under', line: 10.5 } });
    expect(r.leg?.market).toMatchObject({ kind: 'total', period: 'set_2' });
    expect(r.leg?.selection).toMatchObject({ side: 'under', line: 10.5 });
    expect(r.status).toBe('OK');
  });
  it('«Muchova gana y menos de 10.5 juegos 2º set» en una sola pierna: no se adivina (no existe ese combinado)', () => {
    const r = parseMarketText('Muchova gana y menos de 10.5 juegos 2º set', { sport: 'tennis', home: 'Mirra Andreeva', away: 'Karolina Muchova' });
    expect(r.kind).toBeUndefined();
    expect(r.unsupportedMarket).toBeDefined();
  });
  it('«Encuentro - Resultado y total de juegos · Tomas Machac y menos de 21.5» = ganador y total del partido', () => {
    const r = parseMarketText('Encuentro - Resultado y total de juegos · Tomas Machac y menos de 21.5', { sport: 'tennis', home: 'Tomas Machac', away: 'Alex De Minaur' });
    expect(r).toMatchObject({ kind: 'result_total', value: 'home&under', line: 21.5 });
  });
  it('«Tomas Machac y menos de 21.5» a secas no es el total de juegos de Machac', () => {
    const r = parseMarketText('Tomas Machac y menos de 21.5', { sport: 'tennis', home: 'Tomas Machac', away: 'Alex De Minaur' });
    expect(r.kind).toBe('result_total');
    expect(r.confidence).toBeLessThan(0.9);
  });
});

describe('5. tenis «Ganará 2-0 (Apuestas al set)» = marcador exacto en sets (8777)', () => {
  it('Musetti 2-0 → correct_score 2:0, no hándicap de sets 0.0', () => {
    const r = parseMarketText('Apuestas al set · Lorenzo Musetti - Ganará 2 -0', { sport: 'tennis', home: 'Lorenzo Musetti', away: 'Toby Samuel' });
    expect(r).toMatchObject({ kind: 'correct_score', value: '2:0' });
    expect(r.line).toBeUndefined();
  });
  it('de la visita: 0:2', () => {
    expect(parseMarketText('Apuestas al set · Toby Samuel - Ganará 2-0', { sport: 'tennis', home: 'Lorenzo Musetti', away: 'Toby Samuel' }).value).toBe('0:2');
  });
});

describe('6. «Ambos equipos anotarán 90/100 puntos» (básquet) no es «ambos marcan» (52004, 51697, 67603)', () => {
  it('la gramática no lo convierte en btts y el normalizador lo manda a revisión sin pierna', () => {
    const r = parseMarketText('Ambos equipos anotarán 90 puntos · Ambos equipos anotarán 90 Puntos - Sí', { sport: 'basketball', home: 'ORL Magic', away: 'BOS Celtics' });
    expect(r.kind).toBeUndefined();
    const n = norm.normalize({ sport: 'basketball', event: { home: 'ORL Magic', away: 'BOS Celtics' }, marketText: 'Ambos equipos anotarán 90 puntos', selectionText: 'Sí', suggested: { kind: 'result_total' } });
    expect(n.status).toBe('REVIEW');
    expect(n.leg).toBeUndefined();
  });
  it('el pick se descarta como mercado que no se puede armar', () => {
    const l = leg({ sport: 'basketball', home: 'LA Lakers', away: 'DET Pistons', market_text: 'Ambos equipos anotarán 100 Puntos', selection_text: 'Ambos equipos anotarán 100 Puntos - Sí', suggested_kind: 'btts', suggested_side: 'yes' });
    expect(extractionToBet(ex([l]), norm, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'unsupported' });
    const l2 = leg({ sport: 'basketball', home: 'Real Madrid', away: 'Partizan', team: 'Real Madrid', market_text: 'Resultado y ambos equipos anotarán X puntos', selection_text: 'Real Madrid y ambos equipos anotarán 80' });
    expect(extractionToBet(ex([l2]), norm, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'unsupported' });
  });
  it('en fútbol «Ambos equipos anotarán · Sí» sigue siendo btts', () => {
    expect(parseMarketText('Ambos equipos anotarán · Sí', { sport: 'soccer', home: 'LAFC', away: 'LA Galaxy' })).toMatchObject({ kind: 'btts', side: 'yes' });
  });
});

describe('7. «Doble resultado» es descanso/final, nunca ganador (68805)', () => {
  it('«Doble resultado · Partizan - Partizan» = ht_ft home/home', () => {
    const r = norm.normalize({ sport: 'basketball', event: { home: 'Partizan', away: 'Baskonia' }, marketText: 'Doble resultado', selectionText: 'Partizan - Partizan', suggested: { kind: 'ht_ft', value: 'home/home' } });
    expect(r.leg?.market.kind).toBe('ht_ft');
    expect(r.leg?.selection.value).toBe('home/home');
  });
});

describe('8. hándicap asiático de cuarto (9396 «Países Bajos +1.0,+1.5»)', () => {
  const NL = { sport: 'soccer' as const, home: 'Alemania', away: 'Países Bajos' };
  it('+1.0,+1.5 y +1/+1.5 son +1.25, no +1', () => {
    expect(parseMarketText('Hándicap asiático · Países Bajos +1.0,+1.5', NL)).toMatchObject({ kind: 'handicap', side: 'away', line: 1.25 });
    expect(parseMarketText('Hándicap asiático · Países Bajos +1/+1.5', NL).line).toBe(1.25);
    expect(parseMarketText('Hándicap asiático · Alemania -0.5/-1', NL).line).toBe(-0.75);
  });
  it('con la IA diciendo 1.25 ya no hay desacuerdo de línea', () => {
    const r = norm.normalize({ sport: 'soccer', event: { home: 'Alemania', away: 'Países Bajos' }, marketText: 'Hándicap asiático', selectionText: 'Países Bajos +1.0,+1.5', suggested: { kind: 'handicap', side: 'away', line: 1.25 } });
    expect(r.leg?.selection.line).toBe(1.25);
    expect(r.status).toBe('OK');
  });
  it('«-1.5, 1.90» es línea y cuota, no un cuarto', () => {
    expect(parseMarketText('Hándicap · Atlas -1.5, 1.90', { sport: 'soccer', home: 'Atlas', away: 'Xolos' }).line).toBe(-1.5);
  });
});

describe('9. pick de jugador sin partido («Wemby 7+ · 4.10», 51972)', () => {
  it('se descarta por «no dice el partido», no se arma', () => {
    const l = leg({ sport: 'basketball', participants: ['Wemby'], player: 'Wemby', market_text: 'asistencias', selection_text: '7 o más asistencias', odds_raw: '4.10', suggested_kind: 'player_assists', suggested_value: '7+' });
    expect(extractionToBet(ex([l], { missing: ['event'] } as Partial<Extraction>), norm, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete', reasons: expect.arrayContaining(['pick incompleto: no dice el partido']) });
    // aunque la IA no marque «missing», el único «participante» es el propio jugador
    expect(extractionToBet(ex([l]), norm, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete' });
  });
  it('en tenis el jugador SÍ es el participante («Gana Djokovic segundo set»)', () => {
    const l = leg({ sport: 'tennis', participants: ['Djokovic'], player: 'Djokovic', market_text: 'Ganador 2º set', selection_text: 'Djokovic', suggested_kind: 'moneyline', suggested_period: 'set_2' });
    expect(extractionToBet(ex([l]), norm, ctx).ignore).toBeUndefined();
  });
});

describe('10. Novibet findEvent: ni simulados ni Sub-21/femenil por el equipo mayor', () => {
  const at = (iso: string) => ({ startDateTimeUtc: iso, startDateTimeUnix: 0, competitionId: 1, competition: 'Amistosos', region: 'Mundo', path: 'matches/x', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null });
  const now = Date.parse('2026-11-14T12:00:00Z');
  it('Alemania–Países Bajos no es «Alemania (SRL) vs. Países Bajos (SRL)»', () => {
    const feed: NovibetMatch[] = [
      { eventId: 1, home: 'Alemania (SRL)', away: 'Países Bajos (SRL)', ...at('2026-11-14T13:00:00+00:00'), competition: 'Simulated Reality League' },
      { eventId: 2, home: 'Alemania', away: 'Países Bajos', ...at('2026-11-14T19:45:00+00:00') },
    ];
    expect(findEvent({ home: 'Alemania', away: 'Países Bajos' }, feed, now)?.match.eventId).toBe(2);
    expect(findEvent({ home: 'Alemania', away: 'Países Bajos' }, feed.slice(0, 1), now)).toBeUndefined();
  });
  it('Bélgica–Italia no empareja «Italia Sub 21 vs. Bélgica Sub 21»', () => {
    const feed: NovibetMatch[] = [{ eventId: 3, home: 'Italia Sub 21', away: 'Bélgica Sub 21', ...at('2026-11-14T17:00:00+00:00') }];
    expect(findEvent({ home: 'Bélgica', away: 'Italia' }, feed, now)).toBeUndefined();
    // si el pick lo dice, sí
    expect(findEvent({ home: 'Bélgica Sub 21', away: 'Italia Sub 21' }, feed, now)?.match.eventId).toBe(3);
  });
  it('tampoco el femenil cuando el pick no lo dice', () => {
    const feed: NovibetMatch[] = [{ eventId: 4, home: 'Real Madrid (F)', away: 'Paris FC (F)', ...at('2026-11-14T18:45:00+00:00') }];
    expect(findEvent({ home: 'Real Madrid', away: 'Paris FC' }, feed, now)).toBeUndefined();
    expect(findEvent({ home: 'Real Madrid (F)', away: 'Paris FC (F)' }, feed, now)?.match.eventId).toBe(4);
  });
});

describe('captura de otro canal de Telegram = publicidad de pago (LADY DOBLE LL, S.P.R.T.S APSTS)', () => {
  it('detecta la cabecera «N suscriptores» / «Canal creado» y no confunde un boleto normal', async () => {
    const { telegramChannelScreenshot } = await import('../../src/interpret/to-bet.js');
    expect(telegramChannelScreenshot('CUOTA 3.00 LADY\n27 suscriptores\nCUOTA 3.00 LADY\nLa mando aquí chicos.\nSí 1.72\nPost')).toBe(true);
    expect(telegramChannelScreenshot('STAKAZO CUOTA 10.00 MA...\n60 suscriptores\nHoy\nCanal creado\nAquí dejaré la apuesta de pago.')).toBe(true);
    expect(telegramChannelScreenshot('6.000,00€ Sencillas\nReutilizar selecciones\nCompartir\n2.00\nImp:\nGanancias')).toBe(false);
    expect(telegramChannelScreenshot('Dinamarca vs Noruega\nAmbos equipos anotarán\nSí 1.72')).toBe(false);
  });
});
