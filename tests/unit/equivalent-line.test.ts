import { describe, expect, it } from 'vitest';
import { equivalentLineOnly } from '../../src/interpret/equivalent-line.js';

describe('equivalentLineOnly: la misma línea escrita de otra forma no es discrepancia', () => {
  it('«Más de 4» ↔ 4.5 (Sabadell, 2026-11-09)', () => {
    expect(equivalentLineOnly('La selección en la imagen dice Más de 4 y se leyó como Más de 4.5')).toBe(true);
    expect(equivalentLineOnly('La captura dice más de 4 y la línea interpretada es 4.5')).toBe(true);
    expect(equivalentLineOnly('La captura dice 20+ puntos y se leyó como más de 19.5')).toBe(true);
  });
  it('líneas distintas sí son discrepancia', () => {
    expect(equivalentLineOnly('La captura dice más de 4 y se leyó como 5.5')).toBe(false);
    expect(equivalentLineOnly('La captura dice 20+ puntos y se leyó como 20.5')).toBe(false);
    expect(equivalentLineOnly('La cuota del mensaje es 1.85, no 1.58')).toBe(false);
    expect(equivalentLineOnly('El partido es Sabadell vs Eibar, no Real Sociedad B')).toBe(false);
  });
});
