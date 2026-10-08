import { describe, expect, it } from 'vitest';
import { betwayRequestBlocked } from '../../src/books/betway/slip.js';

const blocked = (method: string, path: string, host = 'betway.mx') => betwayRequestBlocked(method, host, path);

describe('Betway cupón · guarda de red (deny by default)', () => {
  it('deja pasar lo que hace falta para armar el cupón', () => {
    expect(blocked('POST', '/mx/api/betting/betedge/row/betfactory/api/generatebets')).toBe(false);
    expect(blocked('POST', '/mx/api/sports/content/getEventDetails')).toBe(false);
    expect(blocked('GET', '/mx/es-mx/sports/event/17298591')).toBe(false);
    expect(blocked('POST', '/mx/global/collect')).toBe(false);
    expect(blocked('GET', '/mx/api/betting/anything/read')).toBe(false);
  });

  it('bloquea cualquier otro POST/PUT/DELETE bajo /betting/ (incluida una colocación con nombre desconocido)', () => {
    for (const path of ['/mx/api/betting/betedge/row/betfactory/api/placebets', '/mx/api/betting/anything/newendpoint', '/mx/api/betting/v2/bets', '/mx/api/betting/betedge/row/betfactory/api/generatebets/extra']) {
      expect(blocked('POST', path), path).toBe(true);
      expect(blocked('PUT', path), path).toBe(true);
    }
  });

  it('bloquea rutas de colocar/confirmar/retirar/depositar aunque no estén bajo /betting/', () => {
    for (const path of ['/mx/services/api/Bets/placebet', '/mx/api/confirmBet', '/mx/api/bet/place', '/mx/api/cashout/now', '/mx/api/payments/deposit', '/mx/api/withdraw']) expect(blocked('POST', path), path).toBe(true);
  });

  it('solo aplica a betway.mx', () => {
    expect(blocked('POST', '/mx/api/betting/x/placebets', 'www.google.com')).toBe(false);
    expect(blocked('POST', '/mx/api/betting/x/placebets', 'sp.betway.mx')).toBe(true);
  });
});
