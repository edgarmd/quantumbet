import { describe, expect, it } from 'vitest';
import { novibetPlacementCandidate, novibetRequestBlocked } from '../../src/books/novibet/guard.js';
import { placeVerdict } from '../../src/books/novibet/slip.js';

describe('Novibet: el único clic de «Apostar» (2026-11-06)', () => {
  it('solo la llamada de colocar observada (POST /spt/betslips/betslip/submit) puede salir con el permiso de un uso', () => {
    // el guardia la bloquea siempre…
    expect(novibetRequestBlocked('POST', 'www.novibet.mx', '/spt/betslips/betslip/submit')).toBe(true);
    // …y es la única candidata
    expect(novibetPlacementCandidate('POST', 'www.novibet.mx', '/spt/betslips/betslip/submit')).toBe(true);
    for (const path of ['/spt/betslips/betslip/placebets', '/spt/betslips/cashout', '/api/payments/deposit', '/account/logout', '/spt/betslips/betslip/submit/extra']) {
      expect(novibetPlacementCandidate('POST', 'www.novibet.mx', path), path).toBe(false);
    }
    expect(novibetPlacementCandidate('POST', 'evil.example.com', '/spt/betslips/betslip/submit')).toBe(false);
    expect(novibetPlacementCandidate('GET', 'www.novibet.mx', '/spt/betslips/betslip/submit')).toBe(false);
  });

  it('veredicto según la respuesta y lo que dice el cupón', () => {
    expect(placeVerdict(200, 'Tu apuesta fue realizada con éxito · Boleto 3')).toBe('accepted');
    expect(placeVerdict(200, 'Boleto')).toBe('accepted');
    expect(placeVerdict(400, 'Boleto')).toBe('rejected');
    expect(placeVerdict(200, 'Las cuotas han cambiado · Aceptar cambios')).toBe('odds_changed');
    expect(placeVerdict(200, 'Saldo insuficiente')).toBe('insufficient');
    expect(placeVerdict(200, 'La selección está suspendida')).toBe('rejected');
    expect(placeVerdict(undefined, 'Boleto')).toBe('unknown');
  });
});
