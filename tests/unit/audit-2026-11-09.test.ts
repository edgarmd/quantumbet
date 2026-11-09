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

import { triageImage } from '../../src/ocr/triage.js';
describe('baloncesto de SM Apuestas y Rey Analista (2026-11-09)', () => {
  const nba = (market_text: string, selection_text: string, extra: Partial<ExtractedLeg> = {}) =>
    extractionToBet(ex([leg({ sport: 'basketball', league: 'NBA', home: 'ORL Magic', away: 'PHX Suns', market_text, selection_text, ...extra })]), norm, { requestId: 'a', receivedAt: new Date().toISOString() });
  it('combinados de jugador ya no se descartan', () => {
    const pa = nba('Puntos y asistencias', 'Anthony Black - 20+ puntos y asistencias', { player: 'Anthony Black', line: 19.5, suggested_kind: 'player_pra', suggested_side: 'over' });
    expect(pa.status).not.toBe('NOT_A_BET');
    expect(pa.bet?.legs[0]).toMatchObject({ market: { kind: 'player_pts_ast' }, selection: { side: 'over', line: 19.5 } });
    const pra = nba('Puntos, asistencias y rebotes', 'Jrue Holiday - 20+ puntos, asistencias y rebotes', { player: 'Jrue Holiday', line: 19.5, suggested_kind: 'player_pra', suggested_side: 'over' });
    expect(pra.bet?.legs[0]?.market.kind).toBe('player_pra');
    const pr = nba('Puntos y rebotes', 'Rudy Gobert - 20+ puntos y rebotes', { player: 'Rudy Gobert', line: 19.5, suggested_side: 'over' });
    expect(pr.bet?.legs[0]?.market.kind).toBe('player_pts_reb');
  });
  it('triples de un jugador se arman', () => {
    const t = nba('Triples anotados', '3+ triples anotados', { player: 'Darius Acuff Jr.', line: 2.5, suggested_side: 'over', suggested_value: '3+' });
    expect(t.bet?.legs[0]).toMatchObject({ market: { kind: 'player_threes' }, selection: { line: 2.5 } });
  });
  it('«Equipo DET» es el total del equipo, no un jugador (51699-2)', () => {
    const b = extractionToBet(ex([leg({ sport: 'basketball', home: 'DET Pistons', away: 'LA Lakers', market_text: 'Equipo - Totales', selection_text: 'DET Pistons - Más de 95.5 puntos', player: 'Equipo DET', line: 95.5, suggested_kind: 'player_points', suggested_side: 'over' })]), norm, { requestId: 'a', receivedAt: new Date().toISOString() });
    expect(b.bet?.legs[0]).toMatchObject({ market: { kind: 'team_total' }, selection: { side: 'over', line: 95.5, team: 'DET Pistons' } });
  });
  it('la captura del cupón «Grimes 3+ asistencias» pasa el filtro de fotos (51689)', () => {
    const ocr = '10.000,00€ Sencillas\nReutilizar\nCompartir\nselecciones\n• Quentin Grimes - 3+ asistencias\n1.68\nAsistencias\nLA Lakers\nLun 9 nov\nDET Pistons\n00:10\nImp:\nGanancias\n10.000,00€\n16.800,00€';
    expect(triageImage({ text: ocr, engine: 'vision', ms: 0 } as never).verdict).toBe('BET');
    // un boleto ya cobrado sigue siendo resultado
    expect(triageImage({ text: 'GANADOR\n300,00€ Simple\nRudy Gobert - 20+ puntos y rebotes 1.55\nImp:\nGanancias', engine: 'vision', ms: 0 } as never).verdict).toBe('PROOF');
  });
});

import fs from 'node:fs';
import { focusPiece, slipChunks, withOnlyChunk } from '../../src/interpret/split.js';
describe('álbum con 2 cupones (Rey Analista 51699): cada apuesta con su cupón y su cuota', () => {
  const text = fs.readFileSync('tests/fixtures/rey-51699-album.txt', 'utf8');
  const piece = (legs: Partial<ExtractedLeg>[]) => ex(legs.map((l) => leg({ sport: 'basketball', ...l })));
  it('parte el OCR en sus 2 cupones', () => {
    expect(slipChunks(text)).toHaveLength(2);
  });
  it('Jenkins → cupón 1 @1.53; Cunningham + DET → cupón 2 @1.50', () => {
    const a = focusPiece(text, piece([{ player: 'Daniss Jenkins', selection_text: 'Daniss Jenkins - 25+ puntos' }, { player: 'Daniss Jenkins', selection_text: 'Daniss Jenkins - 3+ asistencias' }]));
    expect(a).toMatchObject({ index: 0, odds: '1.53' });
    const b = focusPiece(text, piece([{ player: 'Cade Cunningham', selection_text: 'Cade Cunningham - 5+ rebotes' }, { team: 'DET Pistons', selection_text: 'DET Pistons - Más de 95.5 puntos' }]));
    expect(b).toMatchObject({ index: 1, odds: '1.50' });
    expect(withOnlyChunk(text, b!.chunk)).not.toMatch(/Jenkins/);
  });
  it('una publicación con un solo cupón no se toca', () => {
    expect(focusPiece('[#1] x\n\nTexto leído por OCR en las imágenes (puede tener errores de lectura):\n--- imagen 1 ---\n300,00€ Sencillas\nA - 1.50', piece([{ selection_text: 'A' }]))).toBeUndefined();
  });
});

describe('capturas en vivo (Rey Analista 51635/51643, 2026-11-09)', () => {
  it('se leen y llevan el aviso «en vivo»', () => {
    const l = leg({ sport: 'basketball', home: 'WAS Wizards', away: 'ATL Hawks', player: 'Trae Young', market_text: 'Asistencias', selection_text: 'Trae Young - 10+ asistencias', line: 9.5, suggested_side: 'over' });
    const src = '[#51635 · PRINCIPAL · imagen 1] (sin texto)\n\nTexto leído por OCR en las imágenes (puede tener errores de lectura):\n--- imagen 1 ---\n10.000,00 € Sencillas\nTrae Young - 10+ asistencias\n1.50\nAsistencias\n9.5\n6\n3° C 12:00\n1\n2\nMit.\nWAS Wizards\n32';
    const b = extractionToBet(ex([l]), norm, { requestId: 'a', receivedAt: new Date().toISOString(), sourceText: src });
    expect(b.status).not.toBe('NOT_A_BET');
    expect(b.warnings.join(' ')).toMatch(/EN VIVO/);
  });
});
