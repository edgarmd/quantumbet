/**
 * Regresiones del 2026-11-06 (reenvío del día completo y auditoría doble): cada caso es un error real que llegó al bot.
 */
import { describe, expect, it } from 'vitest';
import type { Extraction, ExtractedLeg } from '../../src/interpret/schema.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';
import { splitExtraction } from '../../src/interpret/split.js';
import { marketSeed } from '../../src/markets/dictionary.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { normalizeName, teamSimilarity } from '../../src/catalog/normalize.js';
import { emptyQuiniela, listIsParlay } from '../../src/app/orchestrator.js';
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

describe('auditoría 2026-11-06', () => {
  it('aces de un tenista (Ben Shelton hará 15 o más aces) no se convierten en «ganador»: mercado que no se arma', () => {
    for (const [m, s] of [['aces', '15 aces'], ['Jugador - Ace - Logros', 'Ben Shelton hará 15 o más aces'], ['aces', 'cuatro aces']] as const) {
      const b = read([leg({ sport: 'tennis', participants: ['Shelton'], player: 'Shelton', market_text: m, selection_text: s, line: 14.5, suggested_kind: 'total', suggested_side: 'over' })]);
      expect(b.status, s).toBe('NOT_A_BET');
      expect(b.ignore, s).toBe('unsupported');
    }
  });

  it('tenis: «Shelton» no es «Sheldon» (personas: el apellido va exacto); en equipos se siguen aceptando erratas', () => {
    expect(teamSimilarity('Shelton', 'Max Sheldon', { exact: true })).toBeLessThan(0.5);
    expect(teamSimilarity('Shelton', 'Ben Shelton', { exact: true })).toBeGreaterThanOrEqual(0.86);
    expect(teamSimilarity('Shelton', 'Max Sheldon')).toBeGreaterThan(0.8); // sin exact (clubes) sigue tolerando erratas
  });

  it('Las Benditas «PRONÓSTICOS +1.5 GOLES · Equipo — +1.5» es más de 1.5 goles del PARTIDO, no hándicap', () => {
    const b = read([leg({ home: 'VVV-Venlo', market_text: '+1.5 GOLES', selection_text: 'VVV-Venlo — +1.5', line: 1.5, suggested_kind: 'total', suggested_side: 'over' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'total' }, selection: { side: 'over', line: 1.5 } });
    expect(b.bet?.legs[0]?.selection.team).toBeUndefined();
  });

  it('un hándicap escrito como tal sigue siendo hándicap (no se toca)', () => {
    const b = read([leg({ sport: 'basketball', home: 'MIL Bucks', away: 'WAS Wizards', market_text: 'Hándicap', selection_text: 'Bucks +8.5', team: 'MIL Bucks', line: 8.5, suggested_kind: 'handicap', suggested_side: 'home' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'handicap' }, selection: { line: 8.5 } });
    const g = read([leg({ home: 'Atlas', away: 'América', market_text: 'Hándicap asiático', selection_text: 'Atlas +1.5 goles', team: 'Atlas', line: 1.5, suggested_kind: 'handicap', suggested_side: 'home' })]);
    expect(g.bet?.legs[0]?.market.kind).toBe('handicap');
  });

  it('«Equipo — Gana/Emp» es doble oportunidad (nunca ganador con lado 1X)', () => {
    const b = read([leg({ home: 'SK Rapid', market_text: 'Gana/Emp', selection_text: 'Gana/Emp', team: 'SK Rapid', suggested_kind: 'double_chance', suggested_side: 'home_or_draw' })]);
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'double_chance' }, selection: { side: 'home_or_draw' } });
  });

  it('las listas de Las Benditas son UNA combinada; otro canal o «sencillas» escrito se respetan', () => {
    expect(listIsParlay('LAS BENDITAS FIJAS FREE ⚽🍀', '🎯 PRONÓSTICOS +1.5 GOLES')).toBe(true);
    expect(listIsParlay('LAS BENDITAS FIJAS FREE ⚽🍀', 'Hoy van como SENCILLAS')).toBe(false);
    expect(listIsParlay('Rey Analista', 'lista')).toBe(false);
    expect(listIsParlay('Mi Canal', 'lista', 'mi canal, otro')).toBe(true);
  });

  it('la captura dice «APLAZADO»: no se apuesta; el tipster diciendo que otro se aplazó no tumba el pick', () => {
    const l = leg({ home: 'CD Castellón', away: 'Eibar', market_text: '1ª mitad - Goles', selection_text: 'Más de 0 goles en la 1ª mitad', line: 0.5, suggested_kind: 'total', suggested_period: 'first_half', suggested_side: 'over' });
    const at = (sourceText: string) => extractionToBet(ex([l]), norm, { requestId: 'a', receivedAt: new Date().toISOString(), sourceText });
    expect(at('APUESTA GRATUITA\nTexto leído por OCR en las imágenes: CD Castellón Vie 6 nov Eibar 20:30 APLAZADO')).toMatchObject({ status: 'NOT_A_BET', ignore: 'postponed' });
    expect(at('El de ayer fue aplazado, hoy vamos con este\nTexto leído por OCR en las imágenes: CD Castellón Eibar 20:30').ignore).toBeUndefined();
  });

  it('nombres: ł/ø/đ ya no se pierden; ciudades en español (Cracovia, Praga) y alias del canal', () => {
    expect(normalizeName('Wisła Kraków').text).toBe('wisla krakow');
    expect(normalizeName('Bodø/Glimt').tokens).toContain('bodo');
    // «Wisła Cracovia» es Wisła Kraków, no KS Cracovia (antes el lado salía volteado)
    expect(teamSimilarity('Wisła Cracovia', 'Wisla Krakow')).toBeGreaterThan(teamSimilarity('Wisła Cracovia', 'KS Cracovia'));
    expect(teamSimilarity('Sparta Praga', 'Sparta Praha')).toBe(1);
    expect(teamSimilarity('Estrella Roja', 'FK Crvena Zvezda')).toBe(1);
    expect(teamSimilarity('TNS', 'The New Saints')).toBe(1);
  });

  it('quiniela de marcador exacto sin marcadores: se descarta sin IA; con marcadores no', () => {
    const vacia = '(sin texto)\nTexto leído por OCR en las imágenes: - QUINIELA - JORNADA ESPECIAL PRONÓSTICOS VIP FECHAS: 06.11 - 08.11 RESULTADO EXACTO 1 SEVILLA VS ALAVÉS 2 MÁLAGA VS R. RACING CLUB 10 ATLÉTICO DE MADRID VS BARCELONA TELEGRAM: @DM7ALLSPORTS';
    expect(emptyQuiniela(vacia)).toBe(true);
    expect(emptyQuiniela(vacia.replace('SEVILLA VS ALAVÉS', 'SEVILLA VS ALAVÉS 2 - 1'))).toBe(false);
    expect(emptyQuiniela('Sevilla vs Alavés más de 1.5 goles @1.50')).toBe(false);
  });

  it('dos cupones en una publicación (X2 sencilla + «Crear apuesta» de 3) son DOS apuestas, no una combinada de 4', () => {
    const x2 = leg({ home: 'Derby County', away: 'Bolton', market_text: 'Doble oportunidad', selection_text: 'X2', odds_raw: '1.50', suggested_kind: 'double_chance', suggested_side: 'draw_or_away', bet_group: 1 });
    const bb = [
      leg({ home: 'Everton', away: 'Coventry', market_text: 'Doble oportunidad', selection_text: 'Everton o empate', bet_group: 2 }),
      leg({ home: 'Everton', away: 'Coventry', market_text: 'Coventry - Goles', selection_text: 'Menos de 1.5', bet_group: 2 }),
      leg({ home: 'Everton', away: 'Coventry', market_text: 'Everton - Córners', selection_text: 'Más de 1', bet_group: 2 }),
    ];
    const parts = splitExtraction({ ...ex([x2, ...bb]), combined_odds_raw: '1.50' });
    expect(parts.map((p) => [p.bet_type, p.legs.length, p.combined_odds_raw])).toEqual([['single', 1, null], ['parlay', 3, null]]);
    // sin grupos: igual que siempre
    expect(splitExtraction(ex(bb.map((l) => ({ ...l, bet_group: 0 }))))).toHaveLength(1);
    expect(splitExtraction({ ...ex([x2, bb[0]!].map((l) => ({ ...l, bet_group: 0 }))), separate_singles: true })).toHaveLength(2);
  });

  it('🎮 en el mensaje = esports aunque la IA diga fútbol', () => {
    const l = leg({ sport: 'soccer', participants: ['Lyon'], team: 'Lyon', market_text: 'GANA', selection_text: 'Lyon', suggested_kind: 'moneyline', suggested_side: 'home' });
    expect(extractionToBet(ex([l]), norm, { requestId: 'a', receivedAt: new Date().toISOString(), sourceText: 'GANA LYON STAKE 100. 🎮' })).toMatchObject({ status: 'NOT_A_BET', ignore: 'unsupported' });
  });
});
