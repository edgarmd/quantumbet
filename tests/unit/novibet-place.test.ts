import { describe, expect, it } from 'vitest';
import { novibetPlacementCandidate, novibetRequestBlocked } from '../../src/books/novibet/guard.js';
import { placeVerdict } from '../../src/books/novibet/slip.js';

describe('Novibet: el único clic de «Apostar» (2026-11-06)', () => {
  it('la llamada de colocar sigue bloqueada por el guardia; solo el permiso de un uso la deja salir', () => {
    // nombres posibles (nunca observados): el guardia los bloquea siempre…
    for (const path of ['/spt/betslips/betslip/placebets', '/spt/betslips/betslip/submit', '/spt/betslips/betslip/place']) {
      expect(novibetRequestBlocked('POST', 'www.novibet.mx', path)).toBe(true);
      // …y son candidatas para el permiso de un solo uso
      expect(novibetPlacementCandidate('POST', 'www.novibet.mx', path)).toBe(true);
    }
  });

  it('nunca deja salir cuenta, pagos, retiros, cash-out ni cerrar sesión, ni otros hosts, ni lecturas', () => {
    for (const path of ['/spt/betslips/cashout', '/api/payments/deposit', '/account/logout', '/account-api/withdraw', '/user/changepassword', '/spt/limits']) {
      expect(novibetPlacementCandidate('POST', 'www.novibet.mx', path)).toBe(false);
    }
    expect(novibetPlacementCandidate('POST', 'evil.example.com', '/spt/betslips/betslip/placebets')).toBe(false);
    expect(novibetPlacementCandidate('GET', 'www.novibet.mx', '/spt/betslips/betslip/placebets')).toBe(false);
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
