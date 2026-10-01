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
