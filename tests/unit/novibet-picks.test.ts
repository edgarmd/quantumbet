import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FeedSession, NovibetMatch } from '../../src/books/novibet/feed.js';
import { listMatches, eventMarkets } from '../../src/books/novibet/feed.js';
import { buildSlip, checkLegs, extractPicks, findEvent, findEventByText, fold, outcomeLabel, parseRow, picksToBetLegs, resolveInMarkets, resolvePicks, teamScore, type OutcomeRequest, type PickRequest, type SlipLike } from '../../src/books/novibet/picks.js';
import { loginCookiesToKeep, type NovibetPick, type NovibetSlipView } from '../../src/books/novibet/slip.js';
import { parseBet } from '../../src/model/bet.js';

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
    expect(parseRow('Rapid–Hartberg gana')).toMatchObject({ reason: expect.stringMatching(/qué equipo/) });
    expect(parseRow('Rapid–Hartberg cualquier cosa')).toMatchObject({ reason: expect.stringMatching(/no entendí el mercado/) });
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

describe('mercados sin línea — el caso real «PSV Eindhoven gana» (2026-10-30, payloads reales del feed)', () => {
  const at = (eventId: number, home: string, away: string, iso: string) => ({ eventId, home, away, competitionId: 1, competition: 'Eredivisie', region: 'Países Bajos', startDateTimeUtc: iso, startDateTimeUnix: 0, path: `matches/e${eventId}`, numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null }) as NovibetMatch;
  const PSV = at(48245808, 'PSV Eindhoven', 'Willem II', '2026-10-31T17:45:00+00:00');
  const FILIAL = at(48819582, 'PSV Eindhoven II', 'NAC Breda', '2026-11-02T19:00:00+00:00');
  const OTRO = at(48773684, 'Helmond Sport', 'FC Eindhoven', '2026-10-30T19:00:00+00:00');
  const AHORA = Date.parse('2026-10-30T15:00:00Z');
  const run = (t: string, m = [PSV, FILIAL, OTRO]) => resolvePicks(feedFor(m), extractPicks(t).picks, { now: AHORA, days: 1 });

  describe('parseRow', () => {
    it.each([
      ['PSV Eindhoven gana', { teams: 'PSV Eindhoven', kind: 'result' }],
      ['Gana PSV Eindhoven', { teams: 'PSV Eindhoven', kind: 'result' }],
      ['Gana el PSV', { teams: 'PSV', kind: 'result' }],
      ['PSV Eindhoven ganará', { teams: 'PSV Eindhoven', kind: 'result' }],
      ['PSV Eindhoven gana 1.07', { teams: 'PSV Eindhoven', kind: 'result', odds: 1.07 }],
      ['PSV Eindhoven vs Willem II gana PSV', { home: 'PSV Eindhoven', away: 'Willem II', team: 'PSV', kind: 'result' }],
      ['PSV Eindhoven vs Willem II - PSV gana', { home: 'PSV Eindhoven', away: 'Willem II', team: 'PSV', kind: 'result' }],
      ['PSV–Willem II: Willem gana', { home: 'PSV', away: 'Willem II', team: 'Willem', kind: 'result' }],
      ['| 1 | PSV–Willem II | Ganador PSV | 1.07 | 80% | 🟢 Dejar |', { home: 'PSV', team: 'PSV', kind: 'result', odds: 1.07 }],
      ['PSV gana primer tiempo', { teams: 'PSV', kind: 'result', period: '1H' }],
      ['PSV gana la segunda mitad', { teams: 'PSV', kind: 'result', period: '2H' }],
      ['PSV–Willem II empate', { home: 'PSV', kind: 'result', code: 'X' }],
      ['Empate PSV vs Willem II', { home: 'PSV', away: 'Willem II', kind: 'result', code: 'X' }],
      ['PSV o empate', { teams: 'PSV', kind: 'double_chance' }],
      ['Empate o PSV', { teams: 'PSV', kind: 'double_chance' }],
      ['PSV no pierde', { teams: 'PSV', kind: 'double_chance' }],
      ['PSV gana o empata', { teams: 'PSV', kind: 'double_chance' }],
      ['Gana PSV o empate', { teams: 'PSV', kind: 'double_chance' }],
      ['PSV doble oportunidad', { teams: 'PSV', kind: 'double_chance' }],
      ['PSV vs Willem II doble oportunidad PSV', { home: 'PSV', team: 'PSV', kind: 'double_chance' }],
      ['PSV–Willem II 1X', { home: 'PSV', kind: 'double_chance', code: '1X' }],
      ['PSV–Willem II doble oportunidad X2', { home: 'PSV', kind: 'double_chance', code: 'X2' }],
      ['PSV–Willem II doble oportunidad 12', { home: 'PSV', kind: 'double_chance', code: '12' }],
      ['PSV sin empate', { teams: 'PSV', kind: 'dnb' }],
      ['PSV empate no acción', { teams: 'PSV', kind: 'dnb' }],
      ['PSV–Willem II ambos anotan', { home: 'PSV', kind: 'btts', code: 'Y' }],
      ['PSV–Willem II ambos equipos marcan: no', { home: 'PSV', kind: 'btts', code: 'N' }],
      ['PSV–Willem II ambos no anotan', { home: 'PSV', kind: 'btts', code: 'N' }],
      ['PSV–Willem II BTTS sí 1.68', { home: 'PSV', kind: 'btts', code: 'Y', odds: 1.68 }],
    ])('%s', (row, want) => expect(parseRow(row)).toMatchObject(want));

    it.each([
      ['PSV gana a cero', /no leo ese mercado/],
      ['PSV gana por 2', /no leo ese mercado/],
      ['PSV hándicap', /no leo ese mercado/],
      ['PSV anota', /no leo ese mercado/],
      ['PSV gana y ambos anotan', /una jugada por línea/],
      ['Gana', /falta el equipo/],
      ['PSV Eindhoven', /no entendí el mercado/],
    ])('no adivina: %s', (row, why) => expect(parseRow(row)).toMatchObject({ reason: expect.stringMatching(why) }));

    it('con línea sigue siendo total: «ambos anotan +1.5» no se confunde con ambos anotan', () => {
      expect(parseRow('Rapid–Hartberg ambos anotan +1.5')).toMatchObject({ reason: expect.stringMatching(/mercado/) });
    });
  });

  describe('resolvePicks', () => {
    it('«PSV Eindhoven gana»: 1X2 del PSV (no de su filial ni de FC Eindhoven), con la selección exacta', async () => {
      const [r] = await run('PSV Eindhoven gana');
      expect(r).toMatchObject({ ok: true, price: 1.07, outcome: '1', scope: 'match', pick: { eventId: 48245808, caption: 'PSV Eindhoven', alias: 'MAIN' } });
      expect(r!.ok && r!.warnings.join(' ')).not.toMatch(/cuota/);
      expect(r!.ok && r!.notes).toEqual([]);
    });

    it('el lado sale del partido: Willem II es la visita, aunque se escriba a medias', async () => {
      const [a, b] = await run('Willem gana\nPSV vs Willem II gana Willem');
      expect(a).toMatchObject({ ok: true, outcome: '2', pick: { caption: 'Willem II' } });
      expect(b).toMatchObject({ ok: true, outcome: '2', pick: { caption: 'Willem II' } });
    });

    it('empate, doble oportunidad, sin empate y ambos anotan toman su mercado real', async () => {
      const [e, dc1, dc2, dnb, btts] = await run('PSV–Willem II empate\nPSV o empate\nWillem II no pierde\nPSV sin empate\nPSV–Willem II ambos anotan no');
      expect(e).toMatchObject({ ok: true, outcome: 'X', pick: { caption: 'Empate' } });
      expect(dc1).toMatchObject({ ok: true, outcome: '1X', marketCaption: 'Doble oportunidad' });
      expect(dc2).toMatchObject({ ok: true, outcome: 'X2', marketCaption: 'Doble oportunidad' });
      expect(dnb).toMatchObject({ ok: true, outcome: '1', marketCaption: 'Apuesta sin Empate', pick: { caption: 'PSV Eindhoven' } });
      expect(btts).toMatchObject({ ok: true, outcome: 'N', pick: { caption: 'No' } });
    });

    it('por tiempos, en la categoría donde viven (1.er tiempo en MAIN, 2.º en HALVES, ambos anotan en GOALS)', async () => {
      const [a, b, c] = await run('PSV gana primer tiempo\nPSV gana segundo tiempo\nPSV–Willem II ambos anotan primer tiempo');
      expect(a).toMatchObject({ ok: true, pick: { alias: 'MAIN' }, marketCaption: expect.stringMatching(/1ª Mitad/) });
      expect(b).toMatchObject({ ok: true, pick: { alias: 'HALVES' }, marketCaption: expect.stringMatching(/2ª Mitad/) });
      expect(c).toMatchObject({ ok: true, pick: { alias: 'GOALS' }, marketCaption: expect.stringMatching(/1ª Mitad/) });
    });

    it('avisa si la cuota de la tabla se movió', async () => {
      const [r] = await run('PSV Eindhoven gana 1.30');
      expect(r!.ok && r!.warnings.join(' ')).toMatch(/la cuota hoy es 1\.07 \(tu tabla decía 1\.30\)/);
    });

    it('equipos pegados sin decir quién gana: pide el equipo; un equipo ajeno al partido: lo dice', async () => {
      const [a, b] = await run('PSV Eindhoven Willem II gana\nPSV vs Willem II gana Ajax');
      expect(a).toMatchObject({ ok: false, error: expect.stringMatching(/falta qué equipo/) });
      expect(b).toMatchObject({ ok: false, error: expect.stringMatching(/no es ninguno de los dos equipos/) });
    });

    it('«Eindhoven gana» coincide con dos equipos: pregunta cuál, no elige en silencio', async () => {
      const [r] = await run('Eindhoven gana');
      expect(r).toMatchObject({ ok: false, options: expect.arrayContaining([expect.objectContaining({ eventId: 48245808 }), expect.objectContaining({ eventId: 48773684 })]) });
    });

    it('un guion sin espacios se prueba como partido o como nombre', async () => {
      const [a] = await run('PSV-Willem empate');
      expect(a).toMatchObject({ ok: true, outcome: 'X', pick: { eventId: 48245808 } });
    });

    it('un resultado que no trae Novibet (2.º tiempo sin empate) lo dice', async () => {
      const [r] = await run('PSV sin empate segundo tiempo');
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no ofrece ese mercado/) });
    });
  });

  describe('checkLegs y Playdoit', () => {
    const oks = async (t: string) => (await run(t)).filter((r): r is Extract<typeof r, { ok: true }> => r.ok);

    it('dos resultados distintos del mismo partido son imposibles; sumar un total no molesta', async () => {
      expect(checkLegs(await oks('PSV Eindhoven gana\nPSV–Willem II empate')).impossible).toHaveLength(1);
      expect(checkLegs(await oks('PSV Eindhoven gana\nPSV o empate')).impossible).toEqual([]);
    });

    it('se traducen a la apuesta del motor con su lado', async () => {
      expect(picksToBetLegs(await oks('PSV Eindhoven gana\nWillem gana primer tiempo\nPSV–Willem II empate\nPSV o empate\nPSV sin empate\nPSV–Willem II ambos anotan no'))).toEqual([
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'match_result', period: 'full_game' }, selection: { side: 'home', team: 'PSV Eindhoven' } },
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'match_result', period: 'first_half' }, selection: { side: 'away', team: 'Willem II' } },
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'match_result', period: 'full_game' }, selection: { side: 'draw' } },
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'double_chance', period: 'full_game' }, selection: { side: 'home_or_draw' } },
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'draw_no_bet', period: 'full_game' }, selection: { side: 'home', team: 'PSV Eindhoven' } },
        { sport: 'soccer', event: { home: 'PSV Eindhoven', away: 'Willem II' }, market: { kind: 'btts', period: 'full_game' }, selection: { side: 'no' } },
      ]);
    });

    it('la etiqueta de lo que se entendió', () => {
      const lab = (row: string) => outcomeLabel(parseRow(row) as OutcomeRequest);
      expect(lab('PSV Eindhoven gana')).toBe('PSV Eindhoven gana');
      expect(lab('PSV–Willem II empate')).toBe('empate');
      expect(lab('PSV o empate')).toMatch(/PSV o empate/);
      expect(lab('PSV gana primer tiempo')).toBe('PSV gana en el 1.er tiempo');
    });
  });
});

describe('el partido no existe, pero los equipos sí juegan (Waalwijk vs Volendam, 2026-10-30)', () => {
  const at = (eventId: number, home: string, away: string) => ({ eventId, home, away, competitionId: 1, competition: 'Eerste Divisie', region: 'Países Bajos', startDateTimeUtc: '2026-10-30T19:00:00+00:00', startDateTimeUnix: 0, path: `matches/e${eventId}`, numMarkets: 1, competitionOrdering: 1, sportradarMatchId: null }) as NovibetMatch;
  const feed = [at(48773685, 'RKC Waalwijk', 'Almere City'), at(48773683, 'Volendam', 'De Graafschap')];
  const run = async (t: string) => (await resolvePicks(feedFor(feed), extractPicks(t).picks, { now: Date.parse('2026-10-30T15:00:00Z'), days: 1 }))[0]!;

  it('dice contra quién juega cada uno y no arma nada parecido', async () => {
    const r = await run('Waalwijk vs Volendam over 1.5 goles');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/no encontré «Waalwijk» vs «Volendam».*RKC Waalwijk juega contra Almere City.*Volendam juega contra De Graafschap.*por la hora/);
  });

  it('ofrece los partidos de los dos equipos con su hora, para confirmar', async () => {
    const r = await run('Waalwijk vs Volendam over 1.5 goles');
    expect(!r.ok && r.options?.map((o) => [o.eventId, o.name, o.startMs])).toEqual(expect.arrayContaining([
      [48773685, 'RKC Waalwijk vs Almere City', Date.parse('2026-10-30T19:00:00Z')],
      [48773683, 'Volendam vs De Graafschap', Date.parse('2026-10-30T19:00:00Z')],
    ]));
  });

  it('nunca elige solo por la cuota de la tabla: aquí la confirmación es de la persona', async () => {
    const r = await run('Waalwijk vs Volendam over 1.5 goles 1.07');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.options).toHaveLength(2);
  });

  it('un partido ya empezado no se ofrece', async () => {
    const empezado = { ...feed[0]!, startDateTimeUtc: '2026-10-30T14:00:00+00:00' } as NovibetMatch;
    const [r] = await resolvePicks(feedFor([empezado, feed[1]!]), extractPicks('Waalwijk vs Volendam over 1.5 goles').picks, { now: Date.parse('2026-10-30T15:00:00Z'), days: 1 });
    expect(!r!.ok && r!.options?.map((o) => o.eventId)).toEqual([48773683]);
  });

  it('con el partido confirmado se completa la jugada en ese partido', async () => {
    const reales = [{ ...RAPID, home: 'SK Rapid Viena' } as NovibetMatch];
    const row = 'Rapid vs Inventado Total goles +1.5';
    const [antes] = await resolvePicks(feedFor(reales), extractPicks(row).picks, { now: NOW, days: 1 });
    expect(!antes!.ok && antes!.options).toEqual([expect.objectContaining({ eventId: RAPID.eventId, price: 1.11 })]);
    const [r] = await resolvePicks(feedFor(reales), extractPicks(row).picks, { now: NOW, days: 1, choices: { [row]: RAPID.eventId } });
    expect(r).toMatchObject({ ok: true, price: 1.11, pick: { eventId: RAPID.eventId, caption: 'Más de 1.5' } });
    expect(r!.ok && r!.notes.join(' ')).toMatch(/elegido por ti/);
  });

  it('también de visita, y si solo uno aparece lo dice', async () => {
    const a = await run('Almere vs Volendam over 1.5 goles');
    expect(!a.ok && a.error).toMatch(/Almere City juega contra RKC Waalwijk/);
    const b = await run('Waalwijk vs Inventado over 1.5 goles');
    expect(!b.ok && b.error).toMatch(/RKC Waalwijk juega contra Almere City.*«Inventado» no aparece/);
  });

  it('si ninguno aparece, el mensaje de siempre', async () => {
    const r = await run('Inventado vs Tampoco over 1.5 goles');
    expect(!r.ok && r.error).toMatch(/próximos 0 días\)$/);
    expect(!r.ok && r.options).toBeUndefined();
  });

  it('el partido bien escrito sí se encuentra', async () => {
    const r = await run('RKC Waalwijk vs Almere City over 1.5 goles');
    expect(!r.ok && r.error).toMatch(/no ofrece ese mercado/); // este feed de prueba no trae mercados: el partido sí se halló
  });
});

describe('básquetbol y partidos en vivo', () => {
  const NOW_B = Date.parse('2026-10-30T19:15:00Z');
  const LIVE_LYON = { betContextId: 48182018, eventSysname: 'BASKETBALL_GAME', path: 'matches/lyon-villeurbanne-baskonia-vitoria', additionalCaptions: { competitor1: 'Lyon Villeurbanne', competitor2: 'Baskonia Vitoria' } };
  const day = (eventBetContextId: number, competitor1: string, competitor2: string, competitionCaption: string, startDateTime = '2026-11-01T15:30:00+00:00') => ({ eventBetContextId, competitionCaption, regionCaption: 'Francia', startDateTime, path: `matches/e${eventBetContextId}`, numMarkets: 10, sportradarMatchId: null, additionalCaptions: { competitor1, competitor2 } });
  const bet = (code: string, caption: string, price: number) => ({ code, caption, instanceCaption: null, price, oddsText: String(price), isAvailable: true });
  const view = (marketId: number, marketSysname: string, caption: string, group: string | null, betItems: ReturnType<typeof bet>[]) => ({ caption: group, betViews: [{ marketId, marketSysname, caption, betItems }] });
  const LYON_MAIN = [
    view(1, 'BASKETBALL_MATCH_RESULT_NODRAW', 'Ganador 🚀', null, [bet('1', 'Lyon Villeurbanne', 1.46), bet('2', 'Baskonia Vitoria', 2.75)]),
    view(2, 'BASKETBALL_MATCH_RESULT_HANDICAP', 'Handicap 🚀', 'Handicap 🚀', [bet('1', 'Lyon Villeurbanne -4.5', 1.83), bet('2', 'Baskonia Vitoria +4.5', 1.94)]),
    view(3, 'BASKETBALL_MATCH_RESULT_HANDICAP_ADDITIONAL', 'Handicap (adicional) 🚀', 'Handicap (Adicional) 🚀', [bet('1', 'Lyon Villeurbanne +3.5', 1.25), bet('2', 'Baskonia Vitoria -3.5', 3.6)]),
    view(4, 'BASKETBALL_UNDER_OVER', 'Total de puntos 🚀', 'Total 🚀', [bet('O', 'Más de 175.5', 1.91), bet('U', 'Menos de 175.5', 1.86)]),
    view(5, 'BASKETBALL_UNDER_OVER_ADDITIONAL', 'Total de puntos (adicional) 🚀', 'Total (Adicional) 🚀', [bet('O', 'Más de 168.5', 1.42), bet('U', 'Menos de 168.5', 2.8)]),
    view(6, 'BASKETBALL_HOME_UNDER_OVER', 'Lyon Villeurbanne Total de puntos', 'Lyon Villeurbanne Total de puntos', [bet('O', 'Más de 86.5', 1.52), bet('U', 'Menos de 86.5', 2.4)]),
  ];
  const WIN_ONLY = (a: string, b: string) => [view(7, 'BASKETBALL_MATCH_RESULT_NODRAW', 'Ganador', null, [bet('1', a, 1.5), bet('2', b, 2.5)])];
  const SOCCER_RESULT = (a: string, b: string) => [view(8, 'SOCCER_MATCH_RESULT', 'Resultado final', null, [bet('1', a, 1.5), bet('X', 'Empate', 4), bet('2', b, 6)])];

  const feed = ({ live = [LIVE_LYON], soccer = [] as ReturnType<typeof day>[], basket = [day(48553590, 'Saint-Quentin', 'Lyon Villeurbanne', 'Pro A'), day(48868728, 'Asvel (F)', 'Landerneau Bretagne (F)', 'LFB (F)')] } = {}): FeedSession => ({
    async fetchJson<T>(path: string): Promise<T> {
      if (path.includes('/location/v2/4324/4390/')) return [{ betViews: [{ competitions: [{ competitionId: 33400, caption: 'Euroleague', regionCaption: 'Euroleague', events: [...live, { ...LIVE_LYON, betContextId: 1, eventSysname: 'TENNIS_SINGLES_MATCH' }] }] }] }] as T;
      if (path.includes('/location/')) {
        const items = /\/5117403\/0\//.test(path) ? basket : /\/5117425\/0\//.test(path) ? soccer : [];
        return [{ betViews: [{ items }] }] as T;
      }
      const id = Number(/event\/\d+\/(\d+)/.exec(path)![1]);
      const alias = /filterAlias=(\w+)/.exec(path)![1];
      if (alias !== 'MAIN') return { marketCategories: [] } as T;
      const item = [...basket, ...soccer].find((x) => x.eventBetContextId === id);
      const items = id === 48182018 ? LYON_MAIN : item ? (basket.includes(item) ? WIN_ONLY : SOCCER_RESULT)(item.additionalCaptions.competitor1, item.additionalCaptions.competitor2) : [];
      return { marketCategories: [{ sysname: 'x', caption: 'x', items }] } as T;
    },
  });
  const run = (text: string, f = feed(), choices?: Record<string, number>) => resolvePicks(f, extractPicks(text).picks, { now: NOW_B, days: 1, ...(choices ? { choices } : {}) });

  it('lee hándicap, puntos y el deporte escrito', () => {
    expect(parseRow('Lyon Villeurbanne hándicap -4.5 1.83')).toMatchObject({ kind: 'handicap', teams: 'Lyon Villeurbanne', line: -4.5, odds: 1.83 });
    expect(parseRow('Lyon vs Baskonia hándicap Lyon +3.5')).toMatchObject({ kind: 'handicap', home: 'Lyon', away: 'Baskonia', team: 'Lyon', line: 3.5 });
    expect(parseRow('Lyon vs Baskonia hándicap -4.5')).toMatchObject({ reason: expect.stringMatching(/qué equipo/) });
    expect(parseRow('Lakers vs Celtics más de 220.5 puntos')).toMatchObject({ kind: 'points', side: 'O', line: 220.5 });
    expect(parseRow('Lakers vs Celtics over 220.5')).toMatchObject({ kind: 'points', side: 'O', line: 220.5 });
    expect(parseRow('Lakers vs Celtics 1ª mitad menos de 110.5 puntos')).toMatchObject({ kind: 'points', period: '1H', side: 'U' });
    expect(parseRow('NBA: Lakers gana')).toMatchObject({ kind: 'result', teams: 'Lakers', sport: 'basketball' });
    expect(parseRow('Barcelona gana futbol')).toMatchObject({ teams: 'Barcelona', sport: 'soccer' });
    expect(parseRow('Lyon -4.5')).toMatchObject({ reason: expect.stringMatching(/mercado/) }); // sin «hándicap» no se adivina
  });

  it('nombres: ASVEL es Lyon Villeurbanne, y la NBA acepta la ciudad completa', () => {
    expect(teamScore('Asvel Lyon-Villeurbanne', 'Lyon Villeurbanne')).toBe(1);
    expect(teamScore('Asvel', 'Lyon Villeurbanne')).toBe(1);
    expect(teamScore('Cleveland Cavaliers', 'CLE Cavaliers')).toBeGreaterThan(0);
    expect(teamScore('Los Angeles Lakers', 'LA Lakers')).toBeGreaterThan(0);
    expect(teamScore('Philadelphia', 'PHI 76ers')).toBeGreaterThan(0);
    expect(teamScore('Boston', 'CLE Cavaliers')).toBe(0);
  });

  it('«Asvel Lyon-Villeurbanne gana» toma el partido que se está jugando, no el siguiente', async () => {
    const [r] = await run('Asvel Lyon-Villeurbanne gana');
    expect(r).toMatchObject({ ok: true, price: 1.46, outcome: '1', event: { eventId: 48182018, live: true, sport: 'basketball', minutes: 0 }, pick: { caption: 'Lyon Villeurbanne', market: 'Ganador 🚀', url: 'https://www.novibet.mx/apuestas-deportivas/matches/lyon-villeurbanne-baskonia-vitoria/e48182018' } });
    expect(r!.ok && r!.warnings.join(' ')).toMatch(/EN VIVO/);
  });

  it('sin partido en vivo, toma el próximo y no lleva el título de mercado de la página en vivo', async () => {
    const [r] = await run('Lyon Villeurbanne gana', feed({ live: [] }));
    expect(r).toMatchObject({ ok: true, outcome: '2', event: { eventId: 48553590 } });
    expect(r!.ok && r!.event.live).toBeUndefined();
    expect(r!.ok && r!.pick.market).toBeUndefined();
  });

  it('hándicap: la línea exacta del equipo, también en «adicional»; si no está, dice cuáles hay', async () => {
    const [a, b, c] = await run('Lyon Villeurbanne hándicap -4.5\nLyon Villeurbanne hándicap +3.5\nLyon Villeurbanne hándicap -7.5');
    expect(a).toMatchObject({ ok: true, price: 1.83, pick: { caption: 'Lyon Villeurbanne -4.5', market: 'Handicap 🚀' } });
    expect(b).toMatchObject({ ok: true, price: 1.25, pick: { caption: 'Lyon Villeurbanne +3.5', market: 'Handicap (Adicional) 🚀' } });
    expect(c).toMatchObject({ ok: false, error: expect.stringMatching(/que sí ofrece: -4\.5, \+3\.5/) });
  });

  it('puntos: del partido (también líneas adicionales), de un equipo, y línea inexistente', async () => {
    const [a, b, c, d] = await run('Lyon vs Baskonia más de 175.5 puntos\nLyon vs Baskonia más de 168.5 puntos\nLyon Villeurbanne más de 86.5 puntos\nLyon vs Baskonia más de 200.5 puntos');
    expect(a).toMatchObject({ ok: true, price: 1.91, scope: 'match', pick: { market: 'Total 🚀' } });
    expect(b).toMatchObject({ ok: true, price: 1.42, pick: { market: 'Total (Adicional) 🚀' } });
    expect(c).toMatchObject({ ok: true, price: 1.52, scope: 'home' });
    expect(d).toMatchObject({ ok: false, error: expect.stringMatching(/168\.5, 175\.5/) });
  });

  const BARCA = { soccer: [day(1, 'Barcelona', 'Alaves', 'LaLiga')], basket: [day(2, 'Barcelona', 'Valencia', 'ACB')], live: [] as (typeof LIVE_LYON)[] };

  it('el mismo nombre en dos deportes se pregunta, y la opción dice el deporte', async () => {
    const [r] = await run('Barcelona gana', feed(BARCA));
    expect(r).toMatchObject({ ok: false });
    expect(!r!.ok && r!.options?.map((o) => o.competition)).toEqual(['Francia - LaLiga', 'Básquetbol · Francia - ACB']);
  });

  it('el mercado o la palabra escrita fijan el deporte', async () => {
    const [basket, empate, futbol] = await run('Barcelona gana basket\nBarcelona empate\nBarcelona gana futbol', feed(BARCA));
    expect(basket).toMatchObject({ ok: true, event: { eventId: 2 } });
    expect(empate).toMatchObject({ ok: true, outcome: 'X', event: { eventId: 1 } });
    expect(futbol).toMatchObject({ ok: true, event: { eventId: 1 } });
  });

  it('nombre que no coincide completo: ofrece los parecidos, no elige solo, y al confirmar sabe de qué lado juega', async () => {
    const [r] = await run('Villeurbanne Lyonnais gana');
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/parecidos/) });
    const ids = !r!.ok ? r!.options!.map((o) => o.eventId) : [];
    expect(ids).toContain(48182018);
    expect(!r!.ok && r!.options!.find((o) => o.eventId === 48182018)).toMatchObject({ live: true });
    const [c] = await run('Villeurbanne Lyonnais gana', feed(), { 'Villeurbanne Lyonnais gana': 48182018 });
    expect(c).toMatchObject({ ok: true, outcome: '1', price: 1.46 });
  });

  it('un listado en vivo que falla no impide armar pre-partido', async () => {
    const f = feed({ live: [] });
    const roto: FeedSession = { fetchJson: async <T,>(p: string) => { if (p.includes('/4390/')) throw new Error('caído'); return f.fetchJson<T>(p); } };
    const [r] = await run('Lyon Villeurbanne gana', roto);
    expect(r).toMatchObject({ ok: true, event: { eventId: 48553590 } });
  });

  it('a otras casas van como apuesta de básquetbol válida', async () => {
    const ok = (await run('Asvel gana\nLyon Villeurbanne hándicap -4.5\nLyon vs Baskonia más de 175.5 puntos\nLyon Villeurbanne más de 86.5 puntos')).filter((r): r is Extract<typeof r, { ok: true }> => r.ok);
    const legs = picksToBetLegs(ok);
    expect(legs).toMatchObject([
      { sport: 'basketball', market: { kind: 'moneyline' }, selection: { side: 'home', team: 'Lyon Villeurbanne' } },
      { sport: 'basketball', market: { kind: 'handicap' }, selection: { side: 'home', line: -4.5, team: 'Lyon Villeurbanne' } },
      { sport: 'basketball', market: { kind: 'total' }, selection: { side: 'over', line: 175.5 } },
      { sport: 'basketball', market: { kind: 'team_total', team: 'home' }, selection: { side: 'over', line: 86.5, team: 'Lyon Villeurbanne' } },
    ]);
    for (const leg of legs) expect(() => parseBet({ version: 2, requestId: 'x', type: 'single', legs: [leg] })).not.toThrow();
  });
});

describe('la sesión de Novibet sobrevive a reiniciar el programa', () => {
  const cookie = (name: string, domain: string, expires: number) => ({ name, value: 'v', domain, path: '/', expires, httpOnly: true, secure: true, sameSite: 'Lax' as const });
  const NOW_S = 1_800_000_000;

  it('solo las cookies de sesión de Novibet reciben fecha, sin cambiar nada más', () => {
    const out = loginCookiesToKeep([cookie('.AspNet.SharedAuth', '.novibet.mx', -1), cookie('ASP.NET_SessionId', 'www.novibet.mx', -1), cookie('_ga', '.novibet.mx', NOW_S + 100), cookie('x', '.notnovibet.mx', -1), cookie('y', '.example.com', -1)], NOW_S);
    expect(out.map((c) => c.name)).toEqual(['.AspNet.SharedAuth', 'ASP.NET_SessionId']);
    expect(out[0]).toEqual({ ...cookie('.AspNet.SharedAuth', '.novibet.mx', -1), expires: NOW_S + 30 * 86_400 });
  });

  it('una vez con fecha no se vuelve a tocar', () => {
    const [kept] = loginCookiesToKeep([cookie('.AspNet.SharedAuth', '.novibet.mx', -1)], NOW_S);
    expect(loginCookiesToKeep([kept!], NOW_S + 10)).toEqual([]);
  });
});
