import { describe, expect, it } from 'vitest';
import { parseHandicapLabel, parsePrice, parseTotalLabel } from '../../src/books/ivibet/parse.js';

describe('ivibet parse.parsePrice', () => {
  it('parses decimal odds', () => {
    expect(parsePrice('1.15')).toBe(1.15);
    expect(parsePrice(' 5.4 ')).toBe(5.4);
    expect(parsePrice('1,88')).toBe(1.88);
  });
  it('rejects non-odds text', () => {
    expect(parsePrice('-')).toBeUndefined();
    expect(parsePrice('Alcaraz, Carlos')).toBeUndefined();
    expect(parsePrice('')).toBeUndefined();
  });
  it('rejects odds <= 1 (not a real price)', () => {
    expect(parsePrice('1')).toBeUndefined();
    expect(parsePrice('0.5')).toBeUndefined();
  });
});

describe('ivibet parse.parseTotalLabel', () => {
  it('parses "más de X" as over', () => {
    expect(parseTotalLabel('más de 20.5')).toEqual({ side: 'over', line: 20.5 });
  });
  it('parses "menos de X" as under', () => {
    expect(parseTotalLabel('menos de 17')).toEqual({ side: 'under', line: 17 });
  });
  it('is case-insensitive', () => {
    expect(parseTotalLabel('MÁS DE 11')).toEqual({ side: 'over', line: 11 });
  });
  it('returns undefined for unrelated text', () => {
    expect(parseTotalLabel('Alcaraz, Carlos')).toBeUndefined();
    expect(parseTotalLabel('Hándicap de juego')).toBeUndefined();
  });
});

describe('ivibet parse.parseHandicapLabel', () => {
  it('parses signed lines', () => {
    expect(parseHandicapLabel('+4.5')).toBe(4.5);
    expect(parseHandicapLabel('-4.5')).toBe(-4.5);
  });
  it('returns undefined without an explicit sign', () => {
    expect(parseHandicapLabel('4.5')).toBeUndefined();
  });
  it('returns undefined for non-numeric text', () => {
    expect(parseHandicapLabel('Michelsen, Alex')).toBeUndefined();
  });
});
