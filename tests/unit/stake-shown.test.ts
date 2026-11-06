import { describe, expect, it } from 'vitest';
import { stakeShown } from '../../src/verify/pick-ledger.js';

describe('stakeShown: el monto que se ve en la captura', () => {
  it('cabecera del cupón estilo bet365', () => {
    expect(stakeShown('--- imagen 1 ---\n300,00€ Sencillas\nReutilizar selecciones\nCerrar apuesta 280,00€')).toBe('300,00€');
    expect(stakeShown('1.000,00€ Crear apuesta\nGanancias\n2.500,00€')).toBe('1.000,00€');
  });
  it('«Imp:» con el monto en la línea siguiente; ignora cash-out y promos', () => {
    expect(stakeShown('👉🏽 GANA 200€ GRATIS DE APUESTA AQUÍ\nCerrar apuesta 90,00€\nImp:\n200,00€\nGanancias\n310,00€')).toBe('200,00€');
  });
  it('stake del mensaje', () => {
    expect(stakeShown('Real Madrid gana\n🍀 STAKE 2')).toBe('stake 2');
    expect(stakeShown('♻️ STAKE  3 SOBRE 🔟\n300,00€ Sencillas')).toBe('300,00€ · stake 3');
  });
  it('sin monto claro → nada', () => {
    expect(stakeShown('Over 2.5 goles @1.80')).toBeUndefined();
    expect(stakeShown(null)).toBeUndefined();
  });
});

import { nameVariants } from '../../src/verify/pick-ledger.js';
describe('nameVariants: SofaScore busca en inglés', () => {
  it('selecciones y ciudades', () => {
    expect(nameVariants('Croacia')).toContain('Croatia');
    expect(nameVariants('República Checa')).toContain('Czechia');
    expect(nameVariants('Bayer Leverkusen')).toEqual(['Bayer Leverkusen']);
    expect(nameVariants('Inter de Milán')).toContain('inter Milan');
    expect(nameVariants('Bayern de Múnich')).toContain('bayern München');
  });
});

describe('stakeShown: «Apuesta / Retorno» y stakazo', () => {
  it('cupón con Apuesta y Retorno en líneas separadas', () => {
    expect(stakeShown('🎁 MI NUEVO STAKAZO 20 GRATUITO\nDoble\n1.80\nApuesta\nRetorno\n20.000,00€\n36.000,00€\nCash Out 18.810,11€')).toBe('20.000,00€ · stake 20');
  });
});

import { teamScore } from '../../src/books/novibet/picks.js';
import * as L from '../../src/verify/pick-ledger.js';
describe('juveniles y filiales no cuentan', () => {
  it('la regla', () => {
    const re = /\b(u-?\d{2}|sub-?\d{2}|reserves?|youth|women|femenil|fem|\(w\)|\(f\)|b|ii)\s*$|\b(u-?\d{2}|sub-?\d{2}|women|femenil)\b/i;
    expect(re.test('Liverpool U19')).toBe(true);
    expect(re.test('Real Madrid Castilla')).toBe(false);
    expect(re.test('Bayern München II')).toBe(true);
    expect(re.test('Liverpool')).toBe(false);
    expect(teamScore('Liverpool', 'Liverpool')).toBeGreaterThan(0.5);
    expect(L.nameVariants).toBeTypeOf('function');
  });
});
