import { describe, expect, it } from 'vitest';
import { NOVIBET_PLACE_TEXT, novibetRequestBlocked } from '../../src/books/novibet/guard.js';

const blocked = (method: string, path: string, host = 'www.novibet.mx') => novibetRequestBlocked(method, host, path);

describe('Novibet cupón · guarda de red (deny by default)', () => {
  it('deja pasar lecturas y las tres llamadas observadas para armar el cupón (abrir, agregar/quitar, guardar monto)', () => {
    expect(blocked('GET', '/spt/feed/marketviews/location/v2/4324/5117425/0/')).toBe(false);
    expect(blocked('GET', '/spt/betslips/betslip/anything')).toBe(false);
    expect(blocked('OPTIONS', '/spt/betslips/betslip/getorcreate')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/getorcreate')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/toggleitem')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/saveamounts')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/clear')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/mergeBetContextSelections')).toBe(false);
    expect(blocked('POST', '/spt/betslips/betslip/togglebetbuilder')).toBe(false);
    expect(blocked('POST', '/nat/config/api/telemetry')).toBe(false);
  });

  it('cierra cualquier otro POST/PUT/DELETE bajo /spt/betslips/ (incluida la colocación, con nombre desconocido)', () => {
    for (const path of ['/spt/betslips/betslip/placebet', '/spt/betslips/betslip/confirm', '/spt/betslips/betslip/toggleitem/extra', '/spt/betslips/betslip/saveamounts2', '/spt/betslips/betslip/clearall', '/spt/betslips/betslip/mergeBetContextSelections/x', '/spt/betslips/v2/anything']) {
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(blocked(method, path), `${method} ${path}`).toBe(true);
    }
  });

  it('bloquea colocar/confirmar/retirar/depositar/cuenta aunque no estén bajo /betslips/', () => {
    for (const path of ['/ngapi/placebet', '/spt/api/confirm-bet', '/spt/bets/place', '/spt/checkout', '/cas/cashout/now', '/payments/deposit', '/api/withdraw', '/account/profile', '/ngapi/auth/logout', '/ngapi/changepassword']) {
      expect(blocked('POST', path), path).toBe(true);
    }
  });

  it('solo aplica a novibet.mx, salvo que se pidan bloquear las escrituras ajenas', () => {
    expect(novibetRequestBlocked('POST', 'challenges.cloudflare.com', '/turnstile/v0/api')).toBe(false);
    expect(novibetRequestBlocked('POST', 'claude.ai', '/api/auth/logout')).toBe(false);
    expect(novibetRequestBlocked('POST', 'claude.ai', '/api/auth/logout', { blockForeignWrites: true })).toBe(true);
    expect(novibetRequestBlocked('GET', 'claude.ai', '/', { blockForeignWrites: true })).toBe(false);
    expect(novibetRequestBlocked('POST', 'api.novibet.mx', '/x/placebet')).toBe(true);
    expect(novibetRequestBlocked('POST', 'notnovibet.mx', '/x/placebet')).toBe(false);
  });

  it('reconoce el texto de los botones que colocan la apuesta', () => {
    for (const t of ['Realizar apuesta', 'Apostar ahora', 'Apostar', 'Confirmar apuesta', 'Aceptar y realizar apuesta']) expect(NOVIBET_PLACE_TEXT.test(t), t).toBe(true);
    for (const t of ['Más de 2.5', '2.50', 'Añadir al cupón', 'Apuestas deportivas']) expect(NOVIBET_PLACE_TEXT.test(t), t).toBe(false);
  });
});
