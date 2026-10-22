import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FeedSession, NovibetMatch } from '../../src/books/novibet/feed.js';
import { listMatches, eventMarkets } from '../../src/books/novibet/feed.js';
import { buildSlip, checkLegs, extractPicks, findEvent, findEventByText, fold, parseRow, picksToBetLegs, resolveInMarkets, resolvePicks, teamScore, type PickRequest, type SlipLike } from '../../src/books/novibet/picks.js';
import type { NovibetPick, NovibetSlipView } from '../../src/books/novibet/slip.js';

// La tabla del usuario (2026-10-16), tal cual: columnas separadas por tabulador, signo − unicode, guion largo en el partido.
const TABLA = `#\tPartido\tPick\tCuota\tP\tVeredicto
1\tRapid–Hartberg\tTotal goles +1.5\t1.11\t84%\t🟢 Dejar (G seguro)
2\tKiel–Hertha\tGoles Hertha +0.5\t1.17\t83%\t🟢 Dejar (G seguro)
3\tRudeš–Rijeka\tCórners +6.5\t1.12\t83%\t🟢 Dejar (G seguro)
4\tHenan–Tianjin\tCórners +6.5\t1.12\t82%\t🟢 Dejar (G seguro)
5\tVoitsberg–First Vienna\tTotal goles −4.5\t1.18\t82%\t🟢 Dejar (G seguro)
6\tWieczysta–Raków\tTotal goles +1.5\t1.15\t82%\t🟢 Dejar (G seguro)
7\tCottbus–Nürnberg\tGoles Cottbus −2.5\t1.20\t80%\t🟢 Dejar (G cuota mínima)
8\tOțelul–Csíkszereda\tCórners +6.5\t1.18\t79%\t🟢 Dejar (G cuota mínima)
9\tKiel–Hertha\tCórners +7.5\t1.16\t77%\t🟢 Dejar (G cuota mínima)
10\tWieczysta–Raków\tCórners +7.5\t1.19\t75%\t🟢 Dejar (G cuota mínima)
11\tOțelul–Csíkszereda\tGoles Csíkszereda +0.5\t1.56\t66%\t🟢 Dejar (X2, EV +2.3%)
12\tWieczysta–Raków\tCórners −10.5\t1.74\t58%\t🟢 Dejar (X3, EV +0.3%)
13\tRapid–Hartberg\tCórners +7.5\t1.21\t74%\t🟢 Dejar (X0 control aleatorio)
14\tHolstein Kiel–Hertha\tCórners Hertha +4.5\t1.59\t61%\t🔴 Quitar (EV −3.5%)
15\tVoitsberg–First Vienna\tCórners +8.5\t1.58\t60%\t🔴 Quitar (EV −5.7%)
26\tKiel–Hertha\tTotal goles −4.5\t1.30\t78%\t🔴 Quitar (filtro goleada: líder vs penúltimo)`;

describe('extractPicks — la tabla del usuario', () => {
  const ex = extractPicks(TABLA);

  it('toma solo los 🟢 y omite los 🔴 «Quitar» (sin tocar el encabezado)', () => {
    expect(ex.picks).toHaveLength(13);
    expect(ex.skipped).toHaveLength(3);
    expect(ex.skipped.every((s) => /Quitar/.test(s.reason))).toBe(true);
  });

  it('total de goles: +1.5 es más de 1.5, y se queda con la cuota de la tabla', () => {
    expect(ex.picks[0]).toMatchObject({ home: 'Rapid', away: 'Hartberg', kind: 'goals', side: 'O', line: 1.5, odds: 1.11 });
    expect(ex.picks[0]!.team).toBeUndefined();
  });

  it('total de un equipo: «Goles Hertha +0.5» es de Hertha, no del partido', () => {
    expect(ex.picks[1]).toMatchObject({ home: 'Kiel', away: 'Hertha', kind: 'goals', team: 'Hertha', side: 'O', line: 0.5, odds: 1.17 });
  });

  it('el signo − unicode es «menos de»', () => {
    expect(ex.picks[4]).toMatchObject({ home: 'Voitsberg', away: 'First Vienna', kind: 'goals', side: 'U', line: 4.5 });
    expect(ex.picks[6]).toMatchObject({ kind: 'goals', team: 'Cottbus', side: 'U', line: 2.5 });
    expect(ex.picks[11]).toMatchObject({ kind: 'corners', side: 'U', line: 10.5, odds: 1.74 });
  });

  it('córners del partido, con acentos en los nombres', () => {
    expect(ex.picks[2]).toMatchObject({ home: 'Rudeš', away: 'Rijeka', kind: 'corners', side: 'O', line: 6.5 });
    expect(ex.picks[2]!.team).toBeUndefined();
    expect(ex.picks[5]).toMatchObject({ home: 'Wieczysta', away: 'Raków' });
    expect(ex.picks[7]).toMatchObject({ home: 'Oțelul', away: 'Csíkszereda' });
  });
});

describe('parseRow — otras formas de escribirlo', () => {
  it('texto libre sin tabla', () => {
    expect(parseRow('Rapid vs Hartberg más de 1.5 goles')).toMatchObject({ home: 'Rapid', away: 'Hartberg', kind: 'goals', side: 'O', line: 1.5 });
    expect(parseRow('Rapid – Hartberg menos de 3.5 córners')).toMatchObject({ kind: 'corners', side: 'U', line: 3.5 });
  });
  it('columnas separadas por varios espacios o por barras de markdown', () => {
    expect(parseRow('1    Rapid–Hartberg    Total goles +1.5    1.11    84%    🟢 Dejar')).toMatchObject({ home: 'Rapid', line: 1.5, odds: 1.11 });
    expect(parseRow('| 2 | Kiel–Hertha | Goles Hertha +0.5 | 1.17 | 83% | 🟢 Dejar |')).toMatchObject({ team: 'Hertha', odds: 1.17 });
  });
  it('guion largo como signo menos y guion normal como separador del partido', () => {
    expect(parseRow('Kiel-Hertha Total goles –2.5')).toMatchObject({ home: 'Kiel', away: 'Hertha', side: 'U', line: 2.5 });
  });
  it('explica lo que no entiende en vez de adivinar', () => {
    expect(parseRow('Rapid–Hartberg gana')).toMatchObject({ reason: expect.stringMatching(/línea/) });
    expect(parseRow('Total goles +1.5 1.11')).toMatchObject({ reason: expect.stringMatching(/partido/) });
    expect(parseRow('Rapid–Hartberg ambos anotan +1.5')).toMatchObject({ reason: expect.stringMatching(/mercado/) });
  });
  it('repetidas se omiten', () => {
    const ex = extractPicks('Rapid–Hartberg Total goles +1.5\nrapid vs hartberg más de 1.5 goles');
    expect(ex.picks).toHaveLength(1);
    expect(ex.skipped[0]!.reason).toBe('repetida');
  });
});

describe('partido: nombres escritos → evento de Novibet', () => {
  const at = (iso: string) => ({ startDateTimeUtc: iso, startDateTimeUnix: 0, competitionId: 1, competition: 'Liga', region: 'X', path: 'matches/x', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null });
  // nombres reales del feed del 2026-10-16: varios equipos parecidos
  const feed: NovibetMatch[] = [
    { eventId: 1, home: 'SK Rapid Viena', away: 'TSV Hartberg', ...at('2026-10-16T17:30:00+00:00') },
    { eventId: 2, home: 'SKN St. Polten', away: 'SK Rapid Vienna II', ...at('2026-10-16T16:30:00+00:00') },
    { eventId: 3, home: 'Holstein Kiel', away: 'Hertha Berlin', ...at('2026-10-16T16:30:00+00:00') },
    { eventId: 4, home: 'FK Austria Vienna II', away: 'FC Hertha Wels', ...at('2026-10-16T16:30:00+00:00') },
    { eventId: 5, home: 'Hertha BSC Sub 19', away: 'Eintracht Braunschweig Sub 19', ...at('2026-10-17T12:00:00+00:00') },
    { eventId: 6, home: 'NK Rudes', away: 'Rijeka', ...at('2026-10-16T16:00:00+00:00') },
    { eventId: 7, home: 'FC Wieczysta Krakow', away: 'Rakow Czestochowa', ...at('2026-10-16T16:00:00+00:00') },
    { eventId: 8, home: 'Cottbus', away: 'Nurnberg', ...at('2026-10-16T16:30:00+00:00') },
    { eventId: 9, home: 'ASK Voitsberg', away: 'First Vienna FC', ...at('2026-10-16T16:30:00+00:00') },
    { eventId: 10, home: 'SK Rapid (F)', away: 'First Viena FC (F)', ...at('2026-10-17T15:00:00+00:00') },
  ];
  const find = (home: string, away: string) => findEvent({ home, away }, feed, Date.parse('2026-10-16T14:00:00Z'))?.match.eventId;

  it('Rapid–Hartberg es el Rapid de Viena, no el Rapid II ni el femenil', () => expect(find('Rapid', 'Hartberg')).toBe(1));
  it('Kiel–Hertha es Hertha Berlín, no Hertha Wels ni Hertha BSC Sub 19', () => expect(find('Kiel', 'Hertha')).toBe(3));
  it('ignora acentos y prefijos de club', () => {
    expect(find('Rudeš', 'Rijeka')).toBe(6);
    expect(find('Wieczysta', 'Raków')).toBe(7);
    expect(find('Cottbus', 'Nürnberg')).toBe(8);
    expect(find('Voitsberg', 'First Vienna')).toBe(9);
  });
  it('acepta Visita–Local invertido', () => expect(find('Hartberg', 'Rapid')).toBe(1));
  it('un partido que no está no se inventa', () => {
    expect(find('Henan', 'Tianjin')).toBeUndefined();
    expect(find('Oțelul', 'Csíkszereda')).toBeUndefined();
  });
  it('teamScore: 1 exacto, menos si el feed trae palabras de más, 0 si no es', () => {
    expect(teamScore('Hertha', 'Hertha Berlin')).toBe(0.5);
    expect(teamScore('Hertha Berlin', 'Hertha Berlin')).toBe(1);
    expect(teamScore('Kiel', 'Hertha Berlin')).toBe(0);
    expect(fold('Oțelul')).toBe('otelul');
  });
});

// ── mercado, con payloads reales recortados del feed ───────────────────────────────────────────────────────

const fx = (event: number, alias: string) => JSON.parse(fs.readFileSync(`tests/fixtures/novibet/picks/e${event}_${alias}.json`, 'utf8'));
const RAPID = { eventId: 48245893, home: 'SK Rapid Viena', away: 'TSV Hartberg', competitionId: 1, competition: 'Bundesliga', region: 'Austria', startDateTimeUtc: '2026-10-16T17:30:00+00:00', startDateTimeUnix: 0, path: 'matches/sk-rapid-vienna-tsv-hartberg', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null } as NovibetMatch;
const KIEL = { eventId: 48227509, home: 'Holstein Kiel', away: 'Hertha Berlin', competitionId: 2, competition: '2. Bundesliga', region: 'Alemania', startDateTimeUtc: '2026-10-16T16:30:00+00:00', startDateTimeUnix: 0, path: 'matches/holstein-kiel-hertha-berlin', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null } as NovibetMatch;
const NOW = Date.parse('2026-10-16T14:00:00Z');

const feedFor = (matches: NovibetMatch[]): FeedSession => ({
  async fetchJson<T>(path: string): Promise<T> {
    if (path.includes('/location/')) {
      const day = Number(path.match(/\/(\d+)\/\?/)?.[1]);
      const items = day === 0 ? matches.map((m) => ({ eventBetContextId: m.eventId, competitionId: m.competitionId, competitionCaption: m.competition, regionCaption: m.region, startDateTime: m.startDateTimeUtc, startDateTimeUnix: 0, path: m.path, numMarkets: 10, competitionOrdering: 1, sportradarMatchId: null, additionalCaptions: { competitor1: m.home, competitor2: m.away } })) : [];
      return [{ betViews: [{ items }] }] as T;
    }
    const m = path.match(/event\/\d+\/(\d+)\?.*filterAlias=(\w+)/)!;
    const file = `tests/fixtures/novibet/picks/e${m[1]}_${m[2]}.json`;
    return (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { marketCategories: [] }) as T;
  },
});

describe('resolvePicks — contra payloads reales del feed', () => {
  const rows = (t: string) => extractPicks(t).picks;
  const run = (t: string, matches = [RAPID, KIEL]) => resolvePicks(feedFor(matches), rows(t), { now: NOW, days: 1 });

  it('total de goles +1.5 de Rapid–Hartberg: cuota real y la selección exacta para el cupón', async () => {
    const [r] = await run('Rapid–Hartberg Total goles +1.5 1.11');
    expect(r).toMatchObject({ ok: true, price: 1.11, pick: { eventId: 48245893, caption: 'Más de 1.5', marketId: 1736097824 } });
    expect(r!.ok && r!.pick.url).toBe('https://www.novibet.mx/apuestas-deportivas/matches/sk-rapid-vienna-tsv-hartberg/e48245893');
    expect(r!.ok && r!.warnings).toEqual([]);
  });

  it('córners del partido en otra categoría (CORNERS) y menos-de', async () => {
    const [r] = await run('Rapid–Hartberg Córners +7.5 1.21');
    expect(r).toMatchObject({ ok: true, price: 1.21, pick: { caption: 'Más de 7.5', alias: 'CORNERS' } });
  });

  it('total del equipo: «Goles Hertha +0.5» usa el mercado de la visita, no el del partido', async () => {
    const [r] = await run('Kiel–Hertha Goles Hertha +0.5 1.17');
    expect(r).toMatchObject({ ok: true, pick: { eventId: 48227509, caption: 'Más de 0.5', marketId: 1749291005 } });
    expect(r!.ok && r!.marketCaption).toMatch(/Hertha Berlin/);
  });

  it('avisa si la cuota se movió respecto a la tabla', async () => {
    const [r] = await run('Kiel–Hertha Goles Hertha +0.5 1.30');
    expect(r!.ok && r!.warnings.join(' ')).toMatch(/cuota hoy es 1\.\d+ \(tu tabla decía 1\.30\)/);
  });

  it('si la línea no existe dice cuáles sí, y si el equipo no es de ese partido lo dice', async () => {
    const [a, b] = await run('Rapid–Hartberg Total goles +12.5\nKiel–Hertha Goles Rapid +0.5');
    expect(a).toMatchObject({ ok: false, error: expect.stringMatching(/líneas más que sí ofrece: .*1\.5/) });
    expect(b).toMatchObject({ ok: false, error: expect.stringMatching(/no es ninguno de los dos equipos/) });
  });

  it('partido inexistente o ya empezado: error claro, nada se inventa', async () => {
    const [a] = await run('Henan–Tianjin Córners +6.5');
    expect(a).toMatchObject({ ok: false, error: expect.stringMatching(/no encontré/) });
    const started = { ...KIEL, startDateTimeUtc: '2026-10-16T13:00:00+00:00' } as NovibetMatch;
    const [b] = await run('Kiel–Hertha Goles Hertha +0.5', [started]);
    expect(b).toMatchObject({ ok: false, error: expect.stringMatching(/ya empezó/) });
  });

  it('a punto de empezar: avisa que Novibet cierra ~10 min antes', async () => {
    const soon = { ...KIEL, startDateTimeUtc: '2026-10-16T14:08:00+00:00' } as NovibetMatch;
    const [r] = await run('Kiel–Hertha Goles Hertha +0.5', [soon]);
    expect(r!.ok && r!.warnings.join(' ')).toMatch(/empieza en 8 min/);
  });

  it('si no se puede leer Novibet, dice la causa real (no el falso «no encontré el partido»)', async () => {
    const roto: FeedSession = { fetchJson: async () => { throw new Error('Novibet: el perfil .profile-novibet-bb lo tiene abierto otro proceso (pid 123)'); } };
    await expect(resolvePicks(roto, rows('Rapid–Hartberg Total goles +1.5'), { now: NOW, days: 2 })).rejects.toThrow(/No pude leer los partidos de Novibet: .*pid 123/);
    const soloMercados: FeedSession = { fetchJson: async (path: string) => { if (path.includes('/location/')) return feedFor([RAPID]).fetchJson(path); throw new Error('timeout'); } };
    await expect(resolvePicks(soloMercados, rows('Rapid–Hartberg Total goles +1.5'), { now: NOW, days: 1 })).rejects.toThrow(/No pude leer los mercados/);
  });

  it('resolveInMarkets y los lectores del feed se usan igual que en el motor', async () => {
    const f = feedFor([RAPID]);
    expect((await listMatches(f, 0))[0]!.home).toBe('SK Rapid Viena');
    const { markets } = await eventMarkets(f, 48245893, 'MAIN');
    const r = resolveInMarkets({ row: 'x', home: 'Rapid', away: 'Hartberg', kind: 'goals', side: 'U', line: 1.5 } as PickRequest, RAPID, markets, NOW);
    expect(r).toMatchObject({ ok: true, pick: { caption: 'Menos de 1.5' } });
  });
});

// ── armar el cupón ─────────────────────────────────────────────────────────────────────────────────────────

const pick = (eventId: number, marketId: number, caption = 'Más de 1.5'): NovibetPick => ({ eventId, url: `https://x/e${eventId}`, marketId, caption });
const fakeSlip = (calls: string[], view: Partial<NovibetSlipView> = {}): SlipLike => {
  const v: NovibetSlipView = { selected: [], text: '', combinable: true, betBuilders: [], ...view };
  return {
    clear: async () => { calls.push('clear'); },
    add: async (p) => { calls.push(`add:${p.length}`); return v; },
    createBetBuilders: async () => { calls.push('bb'); return v; },
    setStake: async (a, m) => { calls.push(`stake:${a}:${m}`); return true; },
    release: () => { calls.push('release'); },
  };
};

describe('buildSlip', () => {
  it('auto: 1 selección = sencilla; limpia, mmete, escribe el monto y libera la guarda para el clic del humano', async () => {
    const calls: string[] = [];
    const r = await buildSlip(fakeSlip(calls), [pick(1, 10)], { stake: 10 });
    expect(r).toMatchObject({ mode: 'single', betBuilder: false, stake: 10, stakeOk: true });
    expect(calls).toEqual(['clear', 'add:1', 'stake:10:single', 'release']);
  });
  it('parlay de partidos distintos: caja Parley, sin Bet Builder', async () => {
    const calls: string[] = [];
    const r = await buildSlip(fakeSlip(calls, { parleyAmerican: '-233' }), [pick(1, 10), pick(2, 20), pick(3, 30)], { stake: 10 });
    expect(r).toMatchObject({ mode: 'parlay', betBuilder: false });
    expect(calls).toEqual(['clear', 'add:3', 'stake:10:parlay', 'release']);
  });
  it('dos piernas del mismo partido: Bet Builder, y el monto va en la caja única', async () => {
    const calls: string[] = [];
    const r = await buildSlip(fakeSlip(calls, { betBuilders: [{ legs: 2, american: '+130' }] }), [pick(1, 10), pick(1, 11, 'Más de 7.5')], { stake: 10 });
    expect(r).toMatchObject({ mode: 'parlay', betBuilder: true });
    expect(calls).toEqual(['clear', 'add:2', 'bb', 'stake:10:single', 'release']);
  });
  it('sin monto no escribe nada', async () => {
    const calls: string[] = [];
    await buildSlip(fakeSlip(calls), [pick(1, 10)]);
    expect(calls).toEqual(['clear', 'add:1', 'release']);
  });
  it('rechaza combinaciones que no cuadran con el tipo pedido, sin tocar el cupón', async () => {
    const calls: string[] = [];
    await expect(buildSlip(fakeSlip(calls), [pick(1, 10), pick(2, 20)], { mode: 'single' })).rejects.toThrow(/sencilla lleva 1/);
    await expect(buildSlip(fakeSlip(calls), [pick(1, 10)], { mode: 'parlay' })).rejects.toThrow(/al menos 2/);
    await expect(buildSlip(fakeSlip(calls), [])).rejects.toThrow(/no hay selecciones/);
    expect(calls).toEqual([]);
  });
});

describe('checkLegs — piernas que se pisan', () => {
  const run = (t: string) => resolvePicks(feedFor([RAPID, KIEL]), extractPicks(t).picks, { now: NOW, days: 1 }).then((r) => checkLegs(r.filter((x): x is Extract<typeof x, { ok: true }> => x.ok)));

  it('más de 9.5 córners ya incluye más de 7.5 (el caso real de Rapid–Hartberg del 2026-10-16)', async () => {
    const c = await run('Rapid–Hartberg Total goles +1.5\nRapid–Hartberg Córners +7.5\nRapid–Hartberg Córners +9.5');
    expect(c.redundant).toEqual([{ leg: 'Más de 7.5 córners', because: 'Más de 9.5 córners' }]);
    expect(c.impossible).toEqual([]);
  });
  it('con «menos de» manda la línea más baja', async () => {
    const c = await run('Rapid–Hartberg Córners −9.5\nRapid–Hartberg Córners −7.5');
    expect(c.redundant).toEqual([{ leg: 'Menos de 9.5 córners', because: 'Menos de 7.5 córners' }]);
  });
  it('un rango (más de 7.5 y menos de 10.5) es válido y no se pisa', async () => {
    const c = await run('Rapid–Hartberg Córners +7.5\nRapid–Hartberg Córners −10.5');
    expect(c).toEqual({ redundant: [], impossible: [] });
  });
  it('más de 9.5 y menos de 7.5 no puede cumplirse', async () => {
    const c = await run('Rapid–Hartberg Córners +9.5\nRapid–Hartberg Córners −7.5');
    expect(c.impossible[0]).toMatch(/no pueden cumplirse a la vez/);
  });
  it('goles del partido y goles de un equipo, o partidos distintos, no se pisan', async () => {
    const c = await run('Kiel–Hertha Goles Hertha +0.5\nKiel–Hertha Total goles +1.5\nRapid–Hartberg Total goles +1.5');
    expect(c).toEqual({ redundant: [], impossible: [] });
  });
});

// ── formas de escribir de un tipster (captura del usuario, 2026-10-16) ─────────────────────────────────────

describe('texto libre: un equipo, nombres pegados y «gol primer tiempo»', () => {
  const LINEAS = 'Everton más de 0.5 goles\nBrentford más de 0.5 goles\nMan City Ipswich gol Primer Tiempo';

  it('las 3 líneas exactas del usuario se entienden (antes: 0 jugadas y el botón quedaba apagado)', () => {
    const ex = extractPicks(LINEAS);
    expect(ex.skipped).toEqual([]);
    expect(ex.picks).toHaveLength(3);
    expect(ex.picks[0]).toMatchObject({ teams: 'Everton', kind: 'goals', period: 'full', side: 'O', line: 0.5 });
    expect(ex.picks[0]!.home).toBeUndefined();
    expect(ex.picks[1]).toMatchObject({ teams: 'Brentford', side: 'O', line: 0.5 });
    expect(ex.picks[2]).toMatchObject({ teams: 'Man City Ipswich', kind: 'goals', period: '1H', side: 'O', line: 0.5 });
    expect(ex.picks[2]!.note).toMatch(/más de 0\.5 goles en ese tiempo/);
  });

  it('tiempo de juego en varias formas', () => {
    expect(parseRow('Rapid–Hartberg Total goles +0.5 primer tiempo')).toMatchObject({ period: '1H', line: 0.5, side: 'O' });
    expect(parseRow('Rapid–Hartberg Total goles +1.5 1T')).toMatchObject({ period: '1H' });
    expect(parseRow('Rapid–Hartberg Córners +4.5 segunda mitad')).toMatchObject({ period: '2H', kind: 'corners' });
    expect(parseRow('Rapid–Hartberg Total goles +1.5')).toMatchObject({ period: 'full' });
  });

  it('un «gol» sin tiempo ni número es ambiguo: se pide la línea, no se adivina', () => {
    expect(parseRow('Man City Ipswich gol')).toMatchObject({ reason: expect.stringMatching(/línea/) });
  });

  it('«partido» con un solo equipo marca que el total es del partido', () => {
    expect(parseRow('Everton partido más de 2.5 goles')).toMatchObject({ teams: 'Everton', wholeMatch: true });
  });

  describe('partido por texto', () => {
    const at = (iso: string) => ({ startDateTimeUtc: iso, startDateTimeUnix: 0, competitionId: 1, competition: 'Premier League', region: 'Inglaterra', path: 'matches/x', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null });
    const feed: NovibetMatch[] = [
      { eventId: 1, home: 'Everton', away: 'Burnley', ...at('2026-10-17T14:00:00+00:00') },
      { eventId: 2, home: 'Everton (F)', away: 'Arsenal (F)', ...at('2026-10-16T20:00:00+00:00') },
      { eventId: 3, home: 'Everton', away: 'Leeds', ...at('2026-10-24T14:00:00+00:00') },
      { eventId: 4, home: 'Manchester City', away: 'Ipswich Town', ...at('2026-10-17T16:30:00+00:00') },
      { eventId: 5, home: 'Manchester United', away: 'Ipswich Town', ...at('2026-10-18T16:30:00+00:00') },
      { eventId: 6, home: 'Brentford', away: 'Fulham', ...at('2026-10-17T14:00:00+00:00') },
    ];
    const now = Date.parse('2026-10-16T14:00:00Z');

    it('un equipo: su próximo partido, y avisa de los siguientes', () => {
      const f = findEventByText('Everton', feed, now)!;
      expect(f).toMatchObject({ mode: 'team', side: 'home' });
      expect(f.match.eventId).toBe(1); // el exacto más próximo, no el femenil
      expect(f.alternatives.map((a) => a.eventId)).toContain(3);
    });
    it('dos equipos pegados con abreviatura: «Man City Ipswich» es Manchester City–Ipswich Town, no el United', () => {
      const f = findEventByText('Man City Ipswich', feed, now)!;
      expect(f).toMatchObject({ mode: 'pair' });
      expect(f.match.eventId).toBe(4);
    });
    it('un equipo que no está no se inventa', () => expect(findEventByText('Chelsea', feed, now)).toBeUndefined());
    it('«Man City» solo es Manchester City (no Manchester United)', () => expect(findEventByText('Man City', feed, now)!.match.eventId).toBe(4));
  });

  describe('resolución con payloads reales', () => {
    const fake = (home: string, away: string, eventId = 48245893): NovibetMatch => ({ ...RAPID, eventId, home, away, startDateTimeUtc: '2026-10-16T17:30:00+00:00' });
    const run = (t: string, m: NovibetMatch) => resolvePicks(feedFor([m]), extractPicks(t).picks, { now: NOW, days: 1 });

    it('un solo equipo → total de ESE equipo (usa el mercado del local, no el del partido)', async () => {
      const [r] = await run('Rapid más de 0.5 goles', RAPID);
      expect(r).toMatchObject({ ok: true, scope: 'home' });
      expect(r!.ok && r!.marketCaption).toMatch(/Rapid/);
      expect(r!.ok && r!.notes.join(' ')).toMatch(/es un solo equipo/);
    });
    it('con «partido» o con Local–Visita sigue siendo el total del partido', async () => {
      const [a] = await run('Rapid partido más de 1.5 goles', RAPID);
      expect(a).toMatchObject({ ok: true, scope: 'match', pick: { caption: 'Más de 1.5' } });
      const [b] = await run('Rapid Hartberg más de 1.5 goles', RAPID);
      expect(b).toMatchObject({ ok: true, scope: 'match' });
    });
    it('«gol primer tiempo» → más de 0.5 goles del 1.er tiempo (mercado de la mitad)', async () => {
      const [r] = await run('Rapid Hartberg gol primer tiempo', RAPID);
      expect(r).toMatchObject({ ok: true, scope: 'match', pick: { caption: expect.stringMatching(/0\.5/) } });
      expect(r!.ok && r!.marketCaption).toMatch(/1ª Mitad|1st Half|Mitad/i);
      expect(r!.ok && r!.notes.join(' ')).toMatch(/primer tiempo/);
    });
    it('goles del 2.º tiempo', async () => {
      const [r] = await run('Rapid Hartberg Total goles +0.5 segundo tiempo', RAPID);
      expect(r).toMatchObject({ ok: true });
      expect(r!.ok && r!.marketCaption).toMatch(/2ª Mitad|2nd Half|Mitad/i);
    });
    it('1.er tiempo y todo el partido no se pisan entre sí', async () => {
      const rs = await run('Rapid Hartberg gol primer tiempo\nRapid Hartberg Total goles +1.5', RAPID);
      const oks = rs.filter((x): x is Extract<typeof x, { ok: true }> => x.ok);
      expect(oks).toHaveLength(2);
      expect(checkLegs(oks)).toEqual({ redundant: [], impossible: [] });
    });
  });
});

describe('partido + equipo, acrónimos y partidos ambiguos (caso Birmingham del 2026-10-16)', () => {
  it('«Birmingham vs QPR - Birmingham más de 0.5 goles»: el partido y, tras el guion, el equipo del total', () => {
    expect(parseRow('Birmingham vs QPR - Birmingham más de 0.5 goles')).toMatchObject({ teams: 'Birmingham vs QPR', home: 'Birmingham', away: 'QPR', team: 'Birmingham', side: 'O', line: 0.5 });
    expect(parseRow('Birmingham–QPR: Birmingham +0.5 goles 1.30')).toMatchObject({ home: 'Birmingham', away: 'QPR', team: 'Birmingham', odds: 1.3 });
    // sin el equipo detrás sigue siendo el total del partido
    expect(parseRow('Birmingham vs QPR más de 2.5 goles')).toMatchObject({ home: 'Birmingham', away: 'QPR' });
    expect((parseRow('Birmingham vs QPR más de 2.5 goles') as PickRequest).team).toBeUndefined();
  });

  it('acrónimos: QPR, PSG y WBA son las iniciales del nombre del feed', () => {
    expect(teamScore('QPR', 'Queens Park Rangers')).toBe(1);
    expect(teamScore('PSG', 'Paris Saint-Germain')).toBe(1);
    expect(teamScore('WBA', 'West Bromwich Albion')).toBe(1);
    expect(teamScore('QPR', 'Birmingham City')).toBe(0);
  });

  const at = (iso: string) => ({ startDateTimeUtc: iso, startDateTimeUnix: 0, competitionId: 1, competition: 'Championship', region: 'Inglaterra', path: 'matches/x', numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null });
  const feed: NovibetMatch[] = [
    { eventId: 1, home: 'Birmingham City', away: 'Queens Park Rangers', ...at('2026-10-17T14:00:00+00:00') },
    { eventId: 2, home: 'Birmingham Legion', away: 'Tampa Bay Rowdies', ...at('2026-10-17T23:00:00+00:00') },
    { eventId: 3, home: 'Birmingham City (F)', away: 'Sunderland (F)', ...at('2026-10-18T11:00:00+00:00') },
    { eventId: 4, home: 'Everton', away: 'Burnley', ...at('2026-10-17T14:00:00+00:00') },
    { eventId: 5, home: 'Everton', away: 'Leeds', ...at('2026-10-24T14:00:00+00:00') },
  ];
  const now = Date.parse('2026-10-16T14:00:00Z');

  it('con el partido escrito no hay duda: Birmingham vs QPR es Birmingham City–Queens Park Rangers', () => {
    const f = findEvent({ home: 'Birmingham', away: 'QPR' }, feed, now)!;
    expect(f.match.eventId).toBe(1);
    expect(f.ambiguous).toEqual([]);
  });
  it('solo «Birmingham»: dos equipos distintos → se pregunta (el femenil no cuenta como duda)', () => {
    const f = findEventByText('Birmingham', feed, now)!;
    expect([f.match.eventId, ...f.ambiguous.map((m) => m.eventId)].sort()).toEqual([1, 2]);
  });
  it('el mismo equipo en dos jornadas no es ambiguo: se toma su próximo partido', () => {
    expect(findEventByText('Everton', feed, now)!.ambiguous).toEqual([]);
  });

  describe('resolución: lista para elegir, elección y desempate por cuota', () => {
    const CITY = { ...RAPID, home: 'Birmingham City', away: 'Queens Park Rangers' } as NovibetMatch;
    const LEGION = { ...KIEL, home: 'Birmingham Legion', away: 'Tampa Bay Rowdies' } as NovibetMatch;
    const run = (t: string, choices?: Record<string, number>) => resolvePicks(feedFor([CITY, LEGION]), extractPicks(t).picks, { now: NOW, days: 1, choices });

    it('sin cuota ni elección: no adivina, devuelve los partidos posibles con su cuota', async () => {
      const [r] = await run('Birmingham más de 0.5 goles');
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/coincide con 2 partidos/) });
      const opts = (r as { options: { eventId: number; price?: number }[] }).options;
      expect(opts.map((o) => o.eventId).sort()).toEqual([CITY.eventId, LEGION.eventId].sort());
      expect(opts.every((o) => typeof o.price === 'number')).toBe(true);
    });
    it('con el partido elegido en la lista se resuelve ese, con el total del equipo', async () => {
      const row = 'Birmingham más de 0.5 goles';
      const [r] = await run(row, { [row]: LEGION.eventId });
      expect(r).toMatchObject({ ok: true, scope: 'home', event: { eventId: LEGION.eventId } });
      expect(r!.ok && r!.notes.join(' ')).toMatch(/elegido por ti/);
    });
    it('con la cuota de la tabla se desempata sola si solo un partido la tiene parecida', async () => {
      const [first] = await run('Birmingham más de 0.5 goles');
      const opts = (first as { options: { eventId: number; price: number }[] }).options;
      const [a, b] = opts;
      if (Math.abs(a!.price - b!.price) <= Math.max(0.05, a!.price * 0.05)) return; // las dos cuotas reales se parecen: no hay desempate posible
      const [r] = await run(`Birmingham más de 0.5 goles ${a!.price.toFixed(2)}`);
      expect(r).toMatchObject({ ok: true, event: { eventId: a!.eventId } });
      expect(r!.ok && r!.notes.join(' ')).toMatch(/se parece a la tuya/);
    });
    it('«Birmingham vs QPR - Birmingham» va directo al mercado del local de ese partido', async () => {
      const [r] = await run('Birmingham vs QPR - Birmingham más de 0.5 goles');
      expect(r).toMatchObject({ ok: true, scope: 'home', event: { eventId: CITY.eventId } });
    });
  });
});

describe('picksToBetLegs — jugadas de Novibet como apuesta del motor para Playdoit (2026-10-22)', () => {
  it('goles del partido, goles de un equipo y córners de un equipo por mitad, con los nombres de Novibet', () => {
    const ev = { eventId: 1, name: 'Birmingham City vs Queens Park Rangers', competition: 'x', startMs: 0, minutes: 60 };
    const ok = (req: Partial<PickRequest>, scope: 'match' | 'home' | 'away') => ({ ok: true as const, req: { row: 'r', teams: 't', kind: 'goals', side: 'O', line: 0.5, ...req } as PickRequest, event: ev, pick: {} as never, marketCaption: '', price: 1.5, available: true, warnings: [], notes: [], scope });
    expect(picksToBetLegs([ok({ line: 2.5 }, 'match'), ok({}, 'home'), ok({ kind: 'corners', side: 'U', line: 4.5, period: '1H' }, 'away')])).toEqual([
      { sport: 'soccer', event: { home: 'Birmingham City', away: 'Queens Park Rangers' }, market: { kind: 'total', period: 'full_game' }, selection: { side: 'over', line: 2.5 } },
      { sport: 'soccer', event: { home: 'Birmingham City', away: 'Queens Park Rangers' }, market: { kind: 'team_total', period: 'full_game', team: 'home' }, selection: { side: 'over', line: 0.5, team: 'Birmingham City' } },
      { sport: 'soccer', event: { home: 'Birmingham City', away: 'Queens Park Rangers' }, market: { kind: 'team_corners', period: 'first_half', team: 'away' }, selection: { side: 'under', line: 4.5, team: 'Queens Park Rangers' } },
    ]);
  });
});
