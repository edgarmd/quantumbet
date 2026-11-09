import { describe, expect, it } from 'vitest';
import { parseMarketText } from '../../src/markets/rules.js';

describe('auditoría 2026-11-09: lecturas de captura', () => {
  it('«Más/menos de 1,5 · Más 1,5 Goles» es MÁS de 1.5 (85588)', () => {
    const r = parseMarketText('Total de goles - Más/menos de 1,5 · Más 1,5 Goles', { sport: 'soccer', home: 'Sabadell', away: 'Real Sociedad B' });
    expect(r.side).toBe('over');
    expect(r.line).toBe(1.5);
  });
  it('«2 opciones» no es la línea del hándicap (65076)', () => {
    const r = parseMarketText('Hándicap - Otras opciones - 2 opciones · ATL Falcons +9.5', { sport: 'american_football', home: 'Carolina Panthers', away: 'ATL Falcons' });
    expect(r.kind).toBe('handicap');
    expect(r.line).toBe(9.5);
  });
  it('«1° set - Total de juegos» es del primer set (51707)', () => {
    const r = parseMarketText('1° set - Total de juegos · Más de 8.5', { sport: 'tennis', participants: ['A', 'B'] });
    expect(r.period).toBe('set_1');
    expect(r.side).toBe('over');
    expect(r.line).toBe(8.5);
  });
  it('«1º tiempo» también', () => {
    expect(parseMarketText('1º tiempo - Total de goles · Más de 0.5', { sport: 'soccer', home: 'A', away: 'B' }).period).toBe('first_half');
  });
});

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

describe('auditoría 2026-11-09: reglas sin IA', () => {
  it('baloncesto «DET Pistons gana» es moneyline, no 1X2 (51687)', () => {
    const b = extractionToBet(ex([leg({ sport: 'basketball', home: 'LA Lakers', away: 'DET Pistons', team: 'DET Pistons', market_text: 'Resultado', selection_text: 'DET Pistons', suggested_kind: 'match_result', suggested_side: 'away' })]), norm, { requestId: 'a', receivedAt: new Date().toISOString() });
    expect(b.bet?.legs[0]?.market.kind).toBe('moneyline');
  });
  it('captura con «ACERTADO!» es un resultado, no un pick (68724)', () => {
    const l = leg({ sport: 'basketball', home: 'MIA Heat', away: 'SAC Kings', player: 'Darius Acuff Jr.', market_text: 'Puntos', selection_text: '20+ puntos', suggested_kind: 'player_points', suggested_value: '20+' });
    const sourceText = '[#68724 · 11:20 · PRINCIPAL · imagen 1] (sin texto)\n\nTexto leído por OCR en las imágenes (puede tener errores de lectura):\n--- imagen 1 ---\nDarius Acuff Jr. - 20+ puntos 1.35\nSTAKE 10 @1.80\nACERTADO!';
    expect(extractionToBet(ex([l]), norm, { requestId: 'a', receivedAt: new Date().toISOString(), sourceText })).toMatchObject({ status: 'NOT_A_BET', ignore: 'settled' });
    // «Ganancias» del cupón no es un resultado
    const pick = '[#1 · PRINCIPAL · imagen 1]\n\nTexto leído por OCR en las imágenes (puede tener errores de lectura):\n--- imagen 1 ---\nDarius Acuff Jr. - 20+ puntos 1.35\nImp:\nGanancias\n9.047,61€';
    expect(extractionToBet(ex([l]), norm, { requestId: 'a', receivedAt: new Date().toISOString(), sourceText: pick }).status).not.toBe('NOT_A_BET');
  });
});
