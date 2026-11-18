import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideGuard, readPulse, writePulse, type GuardInput, type Pulse } from '../../src/service/guard.js';

const NOW = Date.parse('2026-11-18T16:00:00Z');
const pulse = (o: Partial<Pulse> = {}): Pulse => ({ host: 'MacA', pid: 100, at: NOW - 30_000, startedAt: NOW - 3600_000, problems: [], ...o });
const base = (o: Partial<GuardInput> = {}): GuardInput => ({ host: 'MacA', now: NOW, stoppedByHand: false, loaded: true, pid: 100, pidAgeMs: 3600_000, pulse: pulse(), ...o });

describe('guardia — revisión externa cada 7 h', () => {
  it('todo bien: no hace nada (y en silencio)', () => {
    expect(decideGuard(base())).toEqual({ action: 'none', reason: 'todo bien' });
  });

  it('respeta lo que decidiste: detenido a mano o el mando en la otra Mac', () => {
    expect(decideGuard(base({ stoppedByHand: true, loaded: false, pid: undefined })).action).toBe('none');
    expect(decideGuard(base({ holder: 'MacB', loaded: false, pid: undefined }))).toMatchObject({ action: 'none', reason: expect.stringMatching(/MacB/) });
    // encendido a mano (desde la otra Mac): arranca aunque el mando lo tenga otra
    expect(decideGuard(base({ holder: 'MacB', takeOver: true, loaded: false, pid: undefined })).action).toBe('start');
  });

  it('apagado sin querer → lo levanta', () => {
    expect(decideGuard(base({ loaded: false, pid: undefined })).action).toBe('start');
    expect(decideGuard(base({ pid: undefined })).action).toBe('start');
    expect(decideGuard(base({ holder: 'MacA', pid: undefined })).action).toBe('start');
  });

  it('vivo pero colgado (sin señal de vida) → reinicia; recién arrancado → espera', () => {
    expect(decideGuard(base({ pulse: pulse({ at: NOW - 25 * 60_000 }) }))).toMatchObject({ action: 'restart', reason: expect.stringMatching(/25 min/) });
    expect(decideGuard(base({ pulse: undefined })).action).toBe('restart');
    expect(decideGuard(base({ pulse: pulse({ pid: 99 }), pidAgeMs: 2 * 60_000 })).action).toBe('none'); // señal del proceso anterior
    expect(decideGuard(base({ pulse: undefined, pidAgeMs: 2 * 60_000 })).action).toBe('none');
  });

  it('Telegram sin leer > 30 min → reinicia; otros avisos (Playdoit, Novibet) los atiende el propio servicio', () => {
    const tg = { key: 'telegram', label: 'Lectura de Telegram', since: NOW - 45 * 60_000, text: 'desconectado de Telegram' };
    expect(decideGuard(base({ pulse: pulse({ problems: [tg] }) })).action).toBe('restart');
    expect(decideGuard(base({ pulse: pulse({ problems: [{ ...tg, since: NOW - 5 * 60_000 }] }) })).action).toBe('none');
    expect(decideGuard(base({ pulse: pulse({ problems: [{ key: 'novibet', label: 'Novibet', since: NOW - 9 * 3600_000, text: '403' }] }) }))).toMatchObject({ action: 'none', reason: expect.stringMatching(/Novibet/) });
  });

  it('la señal de vida se escribe y se lee (escritura atómica)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-guard-'));
    expect(readPulse(dir)).toBeUndefined();
    writePulse(dir, pulse());
    expect(readPulse(dir)).toEqual(pulse());
    fs.rmSync(dir, { recursive: true });
  });
});
