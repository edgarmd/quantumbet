import { describe, expect, it } from 'vitest';
import type { Cookie } from 'playwright';
import { sessionCookiesToKeep } from '../../src/browser/keep-login.js';
import { watchLogins } from '../../src/app/system.js';
import { silentLogger } from '../../src/observability/logger.js';

const NOW_S = 1_800_000_000;
const cookie = (name: string, domain: string, expires: number): Cookie => ({ name, value: 'x', domain, path: '/', expires, httpOnly: true, secure: true, sameSite: 'Lax' });

describe('el login de las casas sobrevive al reinicio (2026-11-06)', () => {
  it('Playdoit: JSESSIONID (cookie de sesión) recibe caducidad; lo demás y otros dominios no se tocan', () => {
    const out = sessionCookiesToKeep([cookie('JSESSIONID', 'www.playdoit.mx', -1), cookie('_cfuvid', '.playdoit.mx', -1), cookie('_ga', '.playdoit.mx', NOW_S + 100), cookie('s', '.biahosted.com', -1), cookie('t', 'notplaydoit.mx', -1)], /(?:^|\.)playdoit\.mx$/i, NOW_S);
    expect(out.map((c) => c.name)).toEqual(['JSESSIONID', '_cfuvid']);
    expect(out[0]!.expires).toBe(NOW_S + 30 * 86_400);
    // ya fechada: no se vuelve a tocar
    expect(sessionCookiesToKeep([out[0]!], /(?:^|\.)playdoit\.mx$/i, NOW_S + 10)).toEqual([]);
  });

  it('avisa por el bot una vez al perderse la sesión y otra al volver; «no se sabe» no cambia nada', async () => {
    const said: string[] = [];
    let pd: boolean | undefined = true;
    let nv: boolean | undefined;
    const tick = watchLogins({ playdoit: async () => pd, novibet: async () => nv }, async (t) => { said.push(t); }, silentLogger);
    await tick();
    expect(said).toEqual([]);
    pd = false; await tick(); await tick();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/Playdoit: no hay sesión iniciada/);
    pd = undefined; await tick();
    pd = true; await tick();
    expect(said[1]).toMatch(/Playdoit: sesión iniciada otra vez/);
    nv = false; await tick();
    expect(said[2]).toMatch(/Novibet: no hay sesión iniciada/);
  });
});
