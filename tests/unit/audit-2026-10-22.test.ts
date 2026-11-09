/**
 * Regresiones de la auditoría doble del 2026-10-22 (dos revisores independientes contra 64 picks reales): cada caso es un patrón
 * que ambos marcaron como error. Si una de estas falla, una alerta volvería a decir algo distinto de lo que publicó el canal.
 */
import { describe, expect, it } from 'vitest';
import type { Extraction, ExtractedLeg } from '../../src/interpret/schema.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';
import { marketSeed } from '../../src/markets/dictionary.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { AliasStore } from '../../src/store/aliases.js';
import { Store } from '../../src/store/db.js';

const aliases = new AliasStore(Store.memory());
aliases.seed(marketSeed());
const norm = new MarketNormalizer(aliases);
const leg = (l: Partial<ExtractedLeg>): ExtractedLeg => ({
  sport: 'soccer', league: null, home: null, away: null, participants: [], event_text: null, event_time_raw: null, market_text: null, selection_text: null,
  line: null, odds_raw: null, team: null, player: null, suggested_kind: null, suggested_period: null, suggested_side: null, suggested_value: null,
  confidence: 0.95, ambiguity_reasons: [], ...l,
});
const ex = (legs: ExtractedLeg[]): Extraction => ({ is_bet: true, bet_type: legs.length > 1 ? 'parlay' : 'single', legs, combined_odds_raw: null, stake_raw: null, units: null, separate_singles: false, overall_confidence: 0.95, ambiguity_reasons: [], is_paid_teaser: false, is_trato: false, missing: [] } as unknown as Extraction);
const read = (legs: ExtractedLeg[]) => extractionToBet(ex(legs), norm, { requestId: 'a', receivedAt: new Date().toISOString() });

describe('auditoría 2026-10-22', () => {
  it('«Club Brugge KV - Goles totales Más/Menos · Más de 0.5» es el total de goles de Brujas (aunque la IA no ponga el equipo)', () => {
    const b = read([leg({ home: 'Club Brugge KV', away: 'RC Lens', market_text: 'Club Brugge KV - Goles totales Más/Menos', selection_text: 'Más de 0.5', line: 0.5, suggested_kind: 'team_total', suggested_side: 'over' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'team_total', team: 'home' }, selection: { side: 'over', line: 0.5 } });
  });

  it('el lado lo manda el equipo nombrado: «Estudiantes de La Plata +2» (hándicap 3 formas) es la visita aunque la IA diga home', () => {
    const b = read([leg({ home: 'Flamengo RJ', away: 'Estudiantes de La Plata', market_text: 'Hándicap Resultado del Partido', selection_text: 'Estudiantes de La Plata +2', line: 2, team: 'Estudiantes de La Plata', suggested_kind: 'euro_handicap', suggested_side: 'home' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'euro_handicap' }, selection: { side: 'away', line: 2 } });
  });

  it('mercados que no se pueden armar no se avisan ni se convierten en otro: gol antes del minuto, líder tras N juegos, robos, paradas, tiros de jugador, clasifica', () => {
    for (const [m, s] of [['Inter anota antes del minuto 30', 'Sí'], ['1º set - líder tras 4 juegos', 'Empate'], ['Lu Dort - Robos', 'Más de 1.5'], ['Courtois - Paradas', 'Más de 3.5'], ['Kylian Mbappé: Jugador realiza 2+ Tiros a Puerta', 'Sí'], ['Palmeiras Clasifica', 'Palmeiras']] as const) {
      const b = read([leg({ home: 'A', away: 'B', market_text: m, selection_text: s, suggested_kind: 'moneyline', suggested_side: 'home' })]);
      expect(b.status, m).toBe('NOT_A_BET');
      expect(b.ignore, m).toBe('unsupported');
    }
  });

  it('no se adivina: mercado tapado, solo botones con cuota / encuesta → incompleto (Sevilla–Alavés 2026-11-06)', () => {
    const sevilla = { home: 'Sevilla FC', away: 'Alavés', team: 'Sevilla FC', odds_raw: '3,00', suggested_kind: 'moneyline' as const, suggested_side: 'home' as const };
    expect(read([leg({ ...sevilla, selection_text: '3,00' })])).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete' });
    expect(read([leg({ ...sevilla, selection_text: 'Sevilla FC', ambiguity_reasons: ['Mercado inferido por los porcentajes y cuotas visibles en la captura de votación'] })])).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete' });
    // escrito por el tipster: sí se avisa
    expect(read([leg({ home: 'A FC', away: 'B FC', team: 'A FC', market_text: '+1.5', selection_text: '+1.5', line: 1.5, suggested_kind: 'team_total', suggested_side: 'over' })]).ignore).toBeUndefined();
    expect(read([leg({ ...sevilla, selection_text: 'Sevilla FC', ambiguity_reasons: ['El mercado de victoria no está explícitamente nombrado, se deduce del argumento.'] })]).ignore).toBeUndefined();
  });

  it('«Menos de 12.0 córners» escrito con .0 es línea asiática: se queda en 12 aunque la IA diga 11.5', () => {
    const b = read([leg({ home: 'A FC', away: 'B FC', market_text: 'Total de córners', selection_text: 'Menos de 12.0', line: 11.5, suggested_kind: 'corners_total', suggested_side: 'under' })]);
    expect(b.bet?.legs[0]?.selection.line).toBe(12);
  });

  it('3ª pasada: hándicap europeo sin «team» del modelo → el lado sale del equipo escrito (nunca Flamengo +2 por «home»)', () => {
    const b = read([leg({ home: 'Flamengo RJ', away: 'Estudiantes de La Plata', market_text: 'Hándicap Resultado del Partido', selection_text: 'Estudiantes de La Plata +2', line: 2, suggested_kind: 'euro_handicap', suggested_side: 'home' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'euro_handicap' }, selection: { side: 'away', team: 'Estudiantes de La Plata', line: 2 } });
  });

  it('3ª pasada: banner de una casa no se avisa; el prop combinado de jugador sí se arma desde el 2026-11-09 (Playdoit lo ofrece en la NBA)', () => {
    const banner = extractionToBet(ex([leg({ participants: ['Real Madrid'], market_text: 'Real Madrid gana y ambos equipos anotan', selection_text: 'Sí', suggested_kind: 'result_btts' })]), norm, { requestId: 'b', receivedAt: new Date().toISOString(), sourceText: '*betfair APUESTA 10€ GANA30€ ESPECIAL LA LIGA … JUEGA CON RESPONSABILIDAD +18 AutoProhibición' });
    expect(banner).toMatchObject({ status: 'NOT_A_BET', ignore: 'unsupported' });
    const combo = read([leg({ sport: 'basketball', home: 'Dallas Mavericks', away: 'Phoenix Suns', market_text: 'Luka Dončić puntos y asistencias', selection_text: 'Más de 40.5', line: 40.5, player: 'Luka Dončić', suggested_kind: 'player_points', suggested_side: 'over' })]);
    expect(combo.status).not.toBe('NOT_A_BET');
    expect(combo.bet?.legs[0]).toMatchObject({ market: { kind: 'player_pts_ast' }, selection: { player: 'Luka Dončić', side: 'over', line: 40.5 } });
  });

  it('3ª pasada: líneas enteras de «Crear apuesta» / 3 opciones = N±0.5 aunque el modelo deje N', () => {
    const src = '3.000,00€ Crear apuesta … Menos de 6 goles · Total de goles';
    const b = extractionToBet(ex([leg({ home: 'Real Madrid', away: 'RB Leipzig', market_text: 'Total de goles', selection_text: 'Menos de 6 goles', line: 6, suggested_kind: 'total', suggested_side: 'under' })]), norm, { requestId: 'c', receivedAt: new Date().toISOString(), sourceText: src });
    expect(b.bet?.legs[0]?.selection.line).toBe(5.5);
  });

  it('4ª pasada: «TOTAL - MÁS DE 4.5 (TARJETAS AMARILLAS)» son tarjetas aunque el alias «TOTAL» diga total', () => {
    const b = read([leg({ home: 'Getafe', away: 'Lugano', market_text: 'TOTAL', selection_text: 'MÁS DE 4.5 (TARJETAS AMARILLAS)', line: 4.5, suggested_kind: 'cards_total', suggested_side: 'over' })]);
    expect(b).toMatchObject({ status: 'OK', bet: { legs: [{ market: { kind: 'cards_total' }, selection: { side: 'over', line: 4.5 } }] } });
  });

  it('4ª pasada: el mensaje dice «GANA WASHINGTON WIZARDS» y la pierna va a Bucks → a revisión, nunca directo', () => {
    const b = extractionToBet(ex([leg({ sport: 'basketball', home: 'Washington Wizards', away: 'Milwaukee Bucks', market_text: 'Ganador', selection_text: 'Milwaukee Bucks', team: 'Milwaukee Bucks', suggested_kind: 'moneyline', suggested_side: 'away' })]), norm, { requestId: 'd', receivedAt: new Date().toISOString(), sourceText: 'WAS Wizards 2.00 Ganador · MIL Bucks · GANA WASHINGTON WIZARDS (NBA)' });
    expect(b.status).toBe('REVIEW');
    expect(b.reasons.join(' ')).toMatch(/gana el otro equipo/);
  });
});
