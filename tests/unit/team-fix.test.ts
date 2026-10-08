import { describe, expect, it } from 'vitest';
import { rankTeams, replaceTeam } from '../../src/cli/team-fix.js';

const POOL = ['Athletico PR', 'Atlético MG', 'Fluminense', 'Palmeiras', 'Flamengo', 'RCD Mallorca', 'UD Las Palmas'];

describe('team-fix · errores de tipeo en equipos', () => {
  it('un nombre bien escrito ya se conoce (no hay que corregir)', () => {
    expect(rankTeams('Fluminense', POOL)[0]).toMatchObject({ name: 'Fluminense' });
    expect(rankTeams('Fluminense', POOL)[0]!.score).toBeGreaterThanOrEqual(0.9);
  });

  it('"aranaense" (Paranaense mal escrito) apunta a Athletico PR', () => {
    const r = rankTeams('aranaense', POOL);
    expect(r[0]?.name).toBe('Athletico PR');
  });

  it('un error de una letra apunta al equipo correcto', () => {
    expect(rankTeams('Fluminence', POOL)[0]?.name).toBe('Fluminense');
    expect(rankTeams('Palmeiars', POOL)[0]?.name).toBe('Palmeiras');
  });

  it('algo que no se parece a nada no sugiere nada', () => {
    expect(rankTeams('zzzxqw', POOL)).toEqual([]);
  });

  it('reemplaza solo palabras completas, sin importar mayúsculas', () => {
    expect(replaceTeam(['aranaense más de 0.5 goles', 'Aranaense gana'], 'aranaense', 'Athletico PR')).toEqual(['Athletico PR más de 0.5 goles', 'Athletico PR gana']);
    expect(replaceTeam(['Palmeiras más de 1.5'], 'Palmeira', 'X')).toEqual(['Palmeiras más de 1.5']);
  });
});
