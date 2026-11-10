import { describe, expect, it } from 'vitest';
import { claimText, decideStart, Leadership, parseClaim, underLaunchd } from '../../src/service/leader.js';

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } } as never;
const board = (initial?: string) => { let v = initial; return { read: async () => v, write: async (t: string) => { v = t; }, get: () => v }; };

describe('un solo equipo con QuantumBet: el último que enciendes manda', () => {
  it('el mando se lee de vuelta', () => {
    const t = claimText('MacBook-Air', new Date('2026-11-10T15:02:11Z'));
    expect(t).toBe('QuantumBet activo en MacBook-Air · desde 2026-11-10 09:02:11');
    expect(parseClaim(t)).toEqual({ host: 'MacBook-Air', since: '2026-11-10 09:02:11' });
    expect(parseClaim('Bot de avisos')).toBeUndefined();
  });

  it('encender a mano toma el mando aunque lo tenga otro equipo', async () => {
    const b = board(claimText('Otra-Mac', new Date()));
    expect((await decideStart({ ...b, host: 'Esta-Mac' }, true)).run).toBe(true);
  });

  it('un arranque automático (reinicio de la Mac, launchd) no le quita el mando a otro equipo', async () => {
    const b = board(claimText('Otra-Mac', new Date()));
    expect(await decideStart({ ...b, host: 'Esta-Mac' }, false)).toEqual({ run: false, holder: expect.objectContaining({ host: 'Otra-Mac' }) });
    // el mando era suyo, está libre o no se puede leer → sigue
    expect((await decideStart({ ...board(claimText('Esta-Mac', new Date())), host: 'Esta-Mac' }, false)).run).toBe(true);
    expect((await decideStart({ ...board(), host: 'Esta-Mac' }, false)).run).toBe(true);
    expect((await decideStart({ read: async () => { throw new Error('sin red'); }, host: 'Esta-Mac' }, false)).run).toBe(true);
  });

  it('cuando otro equipo toma el mando, este avisa y apaga solo su servicio (una vez)', async () => {
    const b = board();
    const sent: string[] = [];
    let stops = 0;
    const a = new Leadership({ ...b, host: 'Mac-A', notify: async (h) => sent.push(h), stop: () => { stops++; }, log: silent }, claimText('Mac-A', new Date('2026-11-10T14:00:00Z')));
    await a.start();
    expect(await a.check()).toBe(false); // sigue siendo suyo
    await b.write(claimText('Mac-B', new Date('2026-11-10T15:00:00Z')));
    expect(await a.check()).toBe(true);
    await a.check();
    expect(stops).toBe(1);
    expect(sent[0]).toMatch(/se encendió en <b>Mac-B<\/b>.*Apago el servicio en <b>Mac-A<\/b>/s);
  });

  it('una descripción del bot cambiada a mano no apaga nada', async () => {
    const b = board();
    let stops = 0;
    const a = new Leadership({ ...b, host: 'Mac-A', notify: async () => 0, stop: () => { stops++; }, log: silent }, claimText('Mac-A', new Date()));
    await a.start();
    await b.write('Bot de avisos de apuestas');
    expect(await a.check()).toBe(false);
    expect(stops).toBe(0);
    a.close();
  });

  it('launchd se reconoce por su etiqueta', () => {
    expect(underLaunchd({ XPC_SERVICE_NAME: 'com.quantumbet.run' })).toBe(true);
    expect(underLaunchd({ XPC_SERVICE_NAME: '0' })).toBe(false);
  });
});
