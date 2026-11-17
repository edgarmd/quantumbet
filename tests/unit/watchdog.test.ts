import { describe, expect, it } from 'vitest';
import { formatUptime, Watchdog } from '../../src/app/watchdog.js';

describe('Watchdog (24/7 alerts through the bot)', () => {
  it('alerts once after the grace period and once more on recovery — never a message per check', async () => {
    let now = Date.parse('2026-10-01T18:00:00Z');
    let problem: string | undefined = 'sin leer canales';
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'tg', label: 'Lectura de Telegram', graceMs: 120_000, check: () => problem }], send: async (t) => sent.push(t), now: () => now });
    await w.tick();
    now += 60_000; await w.tick();
    expect(sent).toEqual([]);
    now += 61_000; await w.tick();
    now += 60_000; await w.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/Lectura de Telegram.*12:00.*sin leer canales/);
    problem = undefined;
    now += 60_000; await w.tick(); await w.tick();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/se recuperó/);
  });

  it('a probe that throws counts as unhealthy', async () => {
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'pd', label: 'Navegador', graceMs: 0, check: () => { throw new Error('page crashed'); } }], send: async (t) => sent.push(t) });
    await w.tick();
    expect(sent[0]).toMatch(/page crashed/);
  });

  it('sends the daily heartbeat once, at the configured local hour', async () => {
    let now = Date.parse('2026-10-02T14:59:00Z'); // 08:59 CDMX
    const sent: string[] = [];
    const w = new Watchdog({ probes: [], send: async (t) => sent.push(t), heartbeat: () => ['🟢 sigue activo'], heartbeatHour: 9, timeZone: 'America/Mexico_City', now: () => now });
    await w.tick();
    now += 60_000; await w.tick();
    now += 60_000; await w.tick();
    expect(sent).toEqual(['🟢 sigue activo']);
    now += 24 * 3600_000; await w.tick();
    expect(sent).toHaveLength(2);
  });

  it('formats uptime for humans', () => {
    expect(formatUptime(5 * 60_000)).toBe('5 min');
    expect(formatUptime(125 * 60_000)).toBe('2 h 5 min');
    expect(formatUptime(3 * 86_400_000 + 4 * 3_600_000)).toBe('3 d 4 h');
  });
});

import { heartbeatHeader, plainCause } from '../../src/app/watchdog.js';

describe('Watchdog — auditoría 2026-11-17', () => {
  it('repeatMs: mientras dure, recuerda cada pocas horas (no un solo aviso perdido en el chat)', async () => {
    let now = Date.parse('2026-11-10T15:00:00Z'); // 09:00 CDMX
    let problem: string | undefined = 'índice de Playdoit sin actualizar desde hace 3 h (causa: Cloudflare bloquea la lectura (403))';
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'idx', label: 'Lista de partidos de Playdoit', graceMs: 0, repeatMs: 3 * 3600_000, check: () => problem }], send: async (t) => sent.push(t), now: () => now });
    await w.tick();
    for (let m = 0; m < 6 * 60; m++) { now += 60_000; await w.tick(); }
    expect(sent).toHaveLength(3); // 09:00, 12:00, 15:00
    expect(sent[0]).toMatch(/⚠️ <b>Lista de partidos de Playdoit<\/b> con problemas desde las 09:00: .*403/);
    expect(sent[1]).toMatch(/sigue con problemas \(desde las 09:00\)/);
    problem = undefined;
    now += 60_000; await w.tick();
    expect(sent.at(-1)).toMatch(/✅ <b>Lista de partidos de Playdoit<\/b> se recuperó/);
  });

  it('sin repeatMs sigue siendo un solo aviso', async () => {
    let now = Date.parse('2026-11-10T15:00:00Z');
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'x', label: 'X', graceMs: 0, check: () => 'mal' }], send: async (t) => sent.push(t), now: () => now });
    for (let m = 0; m < 600; m++) { await w.tick(); now += 60_000; }
    expect(sent).toHaveLength(1);
  });

  it('Mac dormida (tapa cerrada en batería: ~45 s despierta cada 16 min) → ni ⚠️ ni ✅; al despertar, UN 💤 con los picks atrasados', async () => {
    let now = Date.parse('2026-11-14T04:00:00Z'); // 22:00 CDMX del 13
    let reading = true;
    const sent: string[] = [];
    const backlogCalls: Array<[number, number]> = [];
    const w = new Watchdog({
      probes: [{ key: 'tg', label: 'Lectura de Telegram', graceMs: 120_000, check: () => (reading ? undefined : 'sin leer canales desde 22:00') }],
      send: async (t) => sent.push(t),
      now: () => now,
      timeZone: 'America/Mexico_City',
      backlog: (from, to) => { backlogCalls.push([from, to]); return 4; },
    });
    await w.tick();
    const slept = now;
    // tres días de siestas: cada 16 min despierta un tick, con la lectura atrasada
    reading = false;
    for (let k = 0; k < 3 * 24 * 60 / 16; k++) { now += 16 * 60_000; await w.tick(); }
    expect(sent).toEqual([]);
    // despierta de verdad (corriente): ticks cada minuto; la lectura se pone al día al segundo minuto
    const woke = now;
    for (let m = 0; m < 10; m++) { now += 60_000; if (m === 1) reading = true; await w.tick(); }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^💤 <b>La Mac estuvo dormida<\/b> de 13\/11 22:00 a 16\/11 \d\d:\d\d; 4 picks quedaron atrasados\./);
    expect(sent[0]).toMatch(/tapa cerrada y en batería/);
    expect(backlogCalls).toEqual([[slept, woke]]);
    expect(sent.join('\n')).not.toMatch(/⚠️|✅/);
  });

  it('tras despertar, una falla real sí avisa (la espera vuelve a contar desde el despertar)', async () => {
    let now = Date.parse('2026-11-14T04:00:00Z');
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'tg', label: 'Lectura de Telegram', graceMs: 120_000, check: () => 'desconectado de Telegram' }], send: async (t) => sent.push(t), now: () => now });
    await w.tick();
    now += 30 * 60_000; await w.tick(); // salto
    for (let m = 0; m < 2; m++) { now += 60_000; await w.tick(); }
    expect(sent).toEqual([]); // aún asentándose (3 min tras el último salto)
    for (let m = 0; m < 4; m++) { now += 60_000; await w.tick(); }
    expect(sent.some((t) => t.startsWith('💤'))).toBe(true);
    expect(sent.filter((t) => t.startsWith('⚠️'))).toHaveLength(1);
  });

  it('un tick un poco tarde (event loop ocupado) no es «dormida»', async () => {
    let now = Date.parse('2026-11-14T04:00:00Z');
    const sent: string[] = [];
    const w = new Watchdog({ probes: [{ key: 'x', label: 'X', graceMs: 0, check: () => 'mal' }], send: async (t) => sent.push(t), now: () => now });
    await w.tick();
    now += 3 * 60_000; await w.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^⚠️/);
  });
});

describe('resumen diario y causas (auditoría 2026-11-17)', () => {
  it('🟢 solo si nada falla; si no, 🔴/🟡 diciendo qué', () => {
    expect(heartbeatHeader([])).toEqual(['🟢 <b>QuantumBet sigue activo</b>']);
    const red = heartbeatHeader([{ level: 'yellow', text: 'Navegador de Playdoit: la página no está lista' }, { level: 'red', text: 'Playdoit: índice sin actualizar desde hace 7 días' }]);
    expect(red[0]).toMatch(/^🔴/);
    expect(red[1]).toBe('🔴 Playdoit: índice sin actualizar desde hace 7 días');
    expect(red[2]).toBe('🟡 Navegador de Playdoit: la página no está lista');
    expect(heartbeatHeader([{ level: 'yellow', text: 'Navegador de Playdoit: no iniciado' }])[0]).toMatch(/^🟡/);
  });
  it('la causa en simple', () => {
    expect(plainCause('4/4 requests failed: widget/GetEvents → HTTP 403')).toBe('Cloudflare bloquea la lectura (403)');
    expect(plainCause('fetch failed')).toMatch(/falla de red/);
    expect(plainCause(undefined)).toBe('sin detalle');
  });
});
