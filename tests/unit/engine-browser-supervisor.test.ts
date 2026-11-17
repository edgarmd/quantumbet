import { describe, expect, it } from 'vitest';
import type { BrowserSession } from '../../src/browser/session.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';
import { FixtureClient, buildIndex } from '../helpers/fixtures.js';

/** Sesión falsa: solo lo que usa el supervisor. */
class FakeSession {
  open = true;
  ready = true;
  closed = 0;
  recovered = 0;
  constructor(private readonly failStart = false) {}
  get isOpen() { return this.open; }
  async start() { if (this.failStart) throw new Error('perfil en uso'); this.open = true; }
  async close() { this.closed++; this.open = false; }
  async health() { return { ready: this.ready }; }
  async recover() { this.recovered++; this.ready = true; }
}

class TestEngine extends PlaydoitEngine {
  made: FakeSession[] = [];
  failNext = 0;
  protected override makeSession(): BrowserSession {
    const s = new FakeSession(this.failNext-- > 0);
    this.made.push(s);
    return s as unknown as BrowserSession;
  }
}

function make() {
  let warmed = 0;
  const refresher = { warmUp: async () => { warmed++; }, start() {}, stop() {}, ingestChamp: async () => 0 };
  const engine = new TestEngine(loadConfig({}, {}), { client: new FixtureClient().asClient(), index: buildIndex(), refresher, logger: silentLogger, metrics: new MetricsSink(null) });
  const first = new FakeSession();
  engine.session = first as unknown as BrowserSession;
  const events: Array<{ type: string }> = [];
  engine.events.on('browser', (e) => events.push(e));
  return { engine, first, events, warmed: () => warmed };
}

describe('supervisor de la ventana de Playdoit', () => {
  it('ventana abierta y lista: no hace nada', async () => {
    const { engine, events } = make();
    await engine.superviseBrowser(1_000);
    expect(engine.made).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('ventana cerrada (2026-11-10): la reabre, rehace el índice por la página y avisa', async () => {
    const { engine, first, events, warmed } = make();
    first.open = false;
    await engine.superviseBrowser(1_000);
    expect(first.closed).toBe(1);
    expect(engine.made).toHaveLength(1);
    expect(engine.session).toBe(engine.made[0]);
    expect(warmed()).toBe(1);
    expect(events).toEqual([{ type: 'reopened' }]);
  });

  it('si no abre, espera cada vez más entre intentos (5, 10 min…) y avisa del fallo', async () => {
    const { engine, first, events } = make();
    first.open = false;
    engine.failNext = 2;
    const t0 = 1_000_000;
    await engine.superviseBrowser(t0);
    expect(events.at(-1)).toMatchObject({ type: 'reopen_failed', retryInMin: 5 });
    await engine.superviseBrowser(t0 + 60_000); // dentro de la espera: no reintenta
    expect(engine.made).toHaveLength(1);
    await engine.superviseBrowser(t0 + 5 * 60_000);
    expect(engine.made).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'reopen_failed', retryInMin: 10 });
    await engine.superviseBrowser(t0 + 15 * 60_000);
    expect(engine.made).toHaveLength(3);
    expect(events.at(-1)).toEqual({ type: 'reopened' });
  });

  it('abierta pero sin montar el sportsbook más de 10 min: recarga una vez', async () => {
    const { engine, first } = make();
    first.ready = false;
    await engine.superviseBrowser(0);
    await engine.superviseBrowser(5 * 60_000);
    expect(first.recovered).toBe(0);
    await engine.superviseBrowser(10 * 60_000);
    expect(first.recovered).toBe(1);
    expect(engine.made).toHaveLength(0);
  });
});
