import { describe, expect, it } from 'vitest';
import { americanToDecimal, decimalToAmerican, decimalToAmericanDisplay, priceDeltaPct, samePrice, toDecimal } from '../../src/altenar/odds.js';
import { normalizeName, teamSimilarity } from '../../src/catalog/normalize.js';

describe('odds conversion', () => {
  it('converts American ↔ decimal', () => {
    expect(americanToDecimal(100)).toBe(2);
    expect(americanToDecimal(260)).toBeCloseTo(3.6);
    expect(americanToDecimal(-250)).toBeCloseTo(1.4);
    expect(americanToDecimal(-110)).toBeCloseTo(1.90909, 4);
    expect(decimalToAmerican(3.6)).toBeCloseTo(260);
    expect(decimalToAmerican(1.4)).toBeCloseTo(-250);
  });

  it('matches Playdoit display (truncated American)', () => {
    // values observed in the UI during research
    expect(decimalToAmericanDisplay(3.6)).toBe(260);
    expect(decimalToAmericanDisplay(3.6667)).toBe(266);
    expect(decimalToAmericanDisplay(2)).toBe(100);
    expect(decimalToAmericanDisplay(1.4)).toBe(-250);
  });

  it('treats display-equal prices as the same price', () => {
    expect(samePrice(3.6667, americanToDecimal(266))).toBe(true);
    expect(samePrice(1.9091, americanToDecimal(-110))).toBe(true);
    expect(samePrice(2.0, 2.1)).toBe(false);
    expect(priceDeltaPct(2, 1.9)).toBeCloseTo(-5);
    expect(toDecimal({ format: 'american', value: -110 })).toBeCloseTo(1.909, 3);
  });

  it('rejects invalid odds', () => {
    expect(() => americanToDecimal(50)).toThrow();
    expect(() => decimalToAmerican(1)).toThrow();
    // display helper: a closed selection (price 0) must never throw
    expect(decimalToAmericanDisplay(0)).toBe(0);
    expect(decimalToAmericanDisplay(1)).toBe(0);
  });
});

describe('name normalization', () => {
  it('strips accents, tabs, stopwords and parentheses', () => {
    expect(normalizeName('GB Packers\t').text).toBe('green bay packers');
    expect(normalizeName('Deportivo Alavés\t\t').text).toBe('deportivo alaves');
    expect(normalizeName('Club América').text).toBe('america');
    expect(normalizeName('NE  Patriots').text).toBe('new england patriots');
    expect(normalizeName('Manchester City (MADNESS)').text).toBe('manchester city');
  });

  it('detects secondary-team flags', () => {
    expect(normalizeName('Cruz Azul (F)').flags.women).toBe(true);
    expect(normalizeName('Atlante FC U21').flags.youth).toBe(true);
    expect(normalizeName('CF Monterrey Sub-21').flags.youth).toBe(true);
    expect(normalizeName('Estrella del Sur Reserves').flags.reserve).toBe(true);
    expect(normalizeName('All Boys B').flags.reserve).toBe(true);
    expect(normalizeName('Monterrey').flags).toEqual({ women: false, youth: false, reserve: false });
  });

  it('scores team names robustly', () => {
    expect(teamSimilarity('Monterrey', 'Monterrey')).toBe(1);
    expect(teamSimilarity('América', 'America')).toBe(1); // feed has no accent for Club América
    expect(teamSimilarity('Club América', 'America')).toBe(1);
    expect(teamSimilarity('Yankees', 'NY Yankees')).toBeGreaterThan(0.8);
    expect(teamSimilarity('New York Yankees', 'NY Yankees')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Kansas City Chiefs', 'KC Chiefs')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Green Bay Packers', 'GB Packers\t')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Vegas Golden Knights', 'VGS Golden Knights')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Man City', 'Manchester City')).toBe(1);
    expect(teamSimilarity('Rayados', 'Monterrey')).toBe(1);
    expect(teamSimilarity('Chivas', 'Guadalajara Chivas')).toBeGreaterThan(0.8);
    expect(teamSimilarity('Toluca', 'Deportivo Toluca')).toBeGreaterThan(0.8);
    expect(teamSimilarity('Las Vegas Raiders', 'LV Raiders')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Los Angeles Dodgers', 'LA Dodgers')).toBeGreaterThan(0.9);
    expect(teamSimilarity('Indiana Pacers', 'IND Pacers')).toBeGreaterThan(0.9);
    // same city, different franchise: the city must not carry the match (review finding #7)
    expect(teamSimilarity('Los Angeles Dodgers', 'LA Angels')).toBeLessThan(0.62);
    expect(teamSimilarity('New York Yankees', 'NY Mets')).toBeLessThan(0.62);
    expect(teamSimilarity('Chicago Cubs', 'CHI White Sox')).toBeLessThan(0.62);
    // Spanish article "la" is still a stopword in soccer names
    expect(normalizeName('Tigres de la UANL').text).toBe('tigres uanl');
    // different clubs must not look alike
    expect(teamSimilarity('Manchester City', 'Manchester United')).toBeLessThan(0.62);
    expect(teamSimilarity('Atlas', 'Atlante FC')).toBeLessThan(0.62);
    // 2026-10-22, alertas reales: prefijos, años, ciudades en otro idioma y etiquetas de 2 letras
    expect(teamSimilarity('TSG 1899 Hoffenheim', 'Hoffenheim')).toBeGreaterThanOrEqual(0.85);
    expect(teamSimilarity('Olympiacos Piraeus', 'Olympiacos')).toBeGreaterThanOrEqual(0.85);
    expect(teamSimilarity('AC Sparta Praha', 'AC Sparta Prague')).toBe(1);
    expect(teamSimilarity('Estudiantes de La Plata', 'Estudiantes LP')).toBeGreaterThanOrEqual(0.85);
    expect(teamSimilarity('Sporting CP', 'Sporting Gijón')).toBeLessThan(0.62);
    expect(teamSimilarity('Olympique Lyonnais', 'Olympique de Marsella')).toBeLessThan(0.62);
    expect(teamSimilarity('Monterrey', 'Atlante FC')).toBeLessThan(0.3);
  });
});

describe('abreviaturas inglesas de club (Benditas 2026-11-10: «Oxford United» / «Eastbourne Borough» no salían en Playdoit)', () => {
  it('Utd = United y Boro = Borough, sin confundir con el otro Oxford', () => {
    expect(teamSimilarity('Oxford United', 'Oxford Utd')).toBeGreaterThan(0.95);
    expect(teamSimilarity('Eastbourne Borough', 'Eastbourne Boro')).toBeGreaterThan(0.95);
    expect(teamSimilarity('Oxford United', 'Oxford Utd')).toBeGreaterThan(teamSimilarity('Oxford United', 'Oxford City'));
  });
});
