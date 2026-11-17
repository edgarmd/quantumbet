import { describe, expect, it } from 'vitest';
import { EventIndex } from '../../src/catalog/event-index.js';
import { IndexRefresher } from '../../src/catalog/index-refresher.js';
import { EngineError } from '../../src/engine/errors.js';
import type { AltenarClient } from '../../src/altenar/client.js';

/** Auditoría 2026-11-17: desde el 10-nov la API de Playdoit daba 403 y el log tenía 0 líneas «index refresh … failed». */
function setup(fail: () => boolean) {
  const warns: Array<{ msg: string; meta?: unknown }> = [];
  const infos: string[] = [];
  const log = { debug() {}, info: (m: string) => infos.push(m), warn: (msg: string, meta?: unknown) => warns.push({ msg, meta }), error() {}, child() { return log; } } as never;
  const call = async () => {
    if (fail()) throw new EngineError('NETWORK_ERROR', 'widget/GetEvents → HTTP 403');
    return { events: [] };
  };
  const client = { liveNow: call, upcoming: call, eventsByChamp: call, sportMenu: async () => ({ champs: [] }) } as unknown as AltenarClient;
  const r = new IndexRefresher(client, new EventIndex(), { leagues: [], champIds: [1, 2], sportIds: [66, 67], leagueRefreshMs: 60_000, liveRefreshMs: 10_000, upcomingRefreshMs: 120_000 }, log);
  return { r, warns, infos };
}

describe('IndexRefresher: los fallos se registran y se exponen para la salud', () => {
  it('todo con 403 → una línea al empezar (no una por vuelta), lastError con la causa y sin lastSuccessAt', async () => {
    const { r, warns } = setup(() => true);
    for (let k = 0; k < 30; k++) await r.refreshLive();
    expect(warns).toHaveLength(1);
    expect(warns[0]!.msg).toBe('index refresh live failed');
    expect(String((warns[0]!.meta as { error: string }).error)).toMatch(/2\/2 requests failed: widget\/GetEvents → HTTP 403/);
    const st = r.status();
    expect(st.lastSuccessAt).toBeUndefined();
    expect(st.lastError).toMatch(/HTTP 403/);
    expect(st.failingSince).toBeTypeOf('number');
  });

  it('vuelve a funcionar → lastSuccessAt, failingSince se limpia y una línea de recuperación', async () => {
    let down = true;
    const { r, infos } = setup(() => down);
    await r.refreshUpcoming();
    down = false;
    await r.refreshUpcoming();
    const st = r.status();
    expect(st.lastSuccessAt).toBeTypeOf('number');
    expect(st.failingSince).toBeUndefined();
    expect(infos.some((m) => /index refresh upcoming recovered after 1 failed passes/.test(m))).toBe(true);
  });

  it('una parte falla → cuenta como actualizado (trajo datos) pero guarda el error', async () => {
    let n = 0;
    const { r, warns } = setup(() => n++ % 2 === 0);
    await r.refreshLeagues();
    const st = r.status();
    expect(st.lastSuccessAt).toBeTypeOf('number');
    expect(st.lastError).toMatch(/1\/2 requests failed/);
    expect(warns).toHaveLength(0);
  });
});
