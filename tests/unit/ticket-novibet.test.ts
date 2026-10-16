import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NovibetEngine } from '../../src/books/novibet/engine.js';
import type { NovibetSession } from '../../src/books/novibet/session.js';
import type { NovibetPick, NovibetSlip, NovibetSlipView } from '../../src/books/novibet/slip.js';
import { legOverlaps, parseCasas, prepareTicketCore, sameEventGroups, ALL_BOOKS, type TicketCoreInput } from '../../src/cli/ticket-resolve.js';
import { buildTicket, type TicketType } from '../../src/cli/ticket-text.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { silentLogger } from '../../src/observability/logger.js';

/** Payloads reales (recortados) capturados 2026-10-16 — ver docs/novibet.md §7. */
const LOCATION = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/location-2026-10-16.json', import.meta.url), 'utf8'));
const EVENT = JSON.parse(fs.readFileSync(new URL('../fixtures/novibet/event-48494037.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-10-16T15:00:00Z'); // Necaxa–Atlas arranca 2026-10-17T01:00Z

const feed = (): NovibetSession => ({
  fetchJson: async (path: string) => {
    if (path.includes('/location/v2/')) return path.includes('/5117425/0/') ? LOCATION : [];
    return EVENT[new URL(`http://x${path}`).searchParams.get('filterAlias') as string] ?? { marketCategories: [] };
  },
  stop: async () => undefined,
}) as unknown as NovibetSession;

/** Una ventana de mentira: apunta qué se le pidió, en orden. */
function fakeSlip(opts: { parley?: string; bb?: Array<{ legs: number; american: string }>; stakeOk?: boolean; redundant?: boolean } = {}) {
  const calls: string[] = [];
  const picks: NovibetPick[] = [];
  const view = (): NovibetSlipView => ({ selected: [...picks], text: 'Boleto', combinable: true, betBuilders: opts.bb ?? [], redundant: opts.redundant ?? false, ...(opts.parley ? { parleyAmerican: opts.parley } : {}) });
  const slip = {
    clear: async () => { calls.push('clear'); },
    add: async (p: NovibetPick[]) => { calls.push(`add:${p.map((x) => `${x.caption}@${x.marketId}/${x.alias}`).join('|')}`); picks.push(...p); return view(); },
    createBetBuilders: async () => { calls.push('bb'); return view(); },
    setStake: async (n: number, mode: string) => { calls.push(`stake:${n}:${mode}`); return opts.stakeOk ?? true; },
    release: () => { calls.push('release'); },
    view: async () => view(),
    panelText: async () => 'INICIAR SESIÓN',
  } as unknown as NovibetSlip;
  return { slip, calls };
}

const norm = new MarketNormalizer();
async function run(type: TicketType, lines: string[], slip: NovibetSlip | undefined, stake = 10, extra: Partial<TicketCoreInput> = {}) {
  const t = buildTicket(type, lines, 'soccer', norm, { stake, requestId: 't' });
  expect(t.errors).toEqual([]);
  const emitted: string[] = [];
  const result = await prepareTicketCore({
    bet: t.bet!, ticket: t, lines, type, sport: 'soccer', stake, wanted: parseCasas('novibet'), casaRaw: 'novibet', tty: false,
    io: { next: async () => undefined }, stores: { normalizer: norm, aliases: {} as never }, log: silentLogger, emit: (l) => emitted.push(...l),
    engines: { novibetSlip: slip, makeNovibet: (h) => new NovibetEngine({ session: feed(), windowHours: h, warmSports: [], refreshMs: 0, now: () => NOW }) },
    ...extra,
  });
  return { result, emitted: emitted.join('\n') };
}

describe('--casa novibet', () => {
  it('Novibet solo entra si se pide por nombre: "todas" no la incluye', () => {
    expect(parseCasas('todas')).toEqual(ALL_BOOKS);
    expect(ALL_BOOKS).not.toContain('novibet');
    expect(parseCasas('novibet')).toEqual(['novibet']);
    expect(parseCasas('ivibet,novibet')).toEqual(['ivibet', 'novibet']);
    expect(() => parseCasas('novibet,fantasma')).toThrow(/fantasma/);
  });
});

describe('prepareTicketCore · Novibet', () => {
  it('apuesta sencilla: cotiza con el feed real, limpia el cupón, agrega, escribe el monto, suelta la guarda (nunca apuesta)', async () => {
    const { slip, calls } = fakeSlip();
    const { result, emitted } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip);
    expect(result.abort).toBeUndefined();
    expect(result.armed).toEqual(['novibet']);
    expect(result.heldNovibet).toBe(true);
    expect(result.novibetAdded).toHaveLength(1);
    // marketId 1751175646 = «Goles Más/Menos de 2.5» (la línea de MAIN); el cupón lo ubica por ese id y el texto de la cuota
    expect(calls).toEqual(['clear', 'add:Más de 2.5@1751175646/MAIN', 'stake:10:single', 'release']);
    expect(result.novibetAdded[0]).toMatchObject({ eventId: 48494037, url: 'https://www.novibet.mx/apuestas-deportivas/matches/club-necaxa-atlas-fc/e48494037' });
    expect(emitted).toMatch(/Novibet · disponible/);
    expect(emitted).toMatch(/Goles Más\/Menos de: Más de 2\.5 @ -129 \(1\.77\)/);
    expect(result.armMessages.join('\n')).toMatch(/🟢 Novibet: 1 selección\(es\).*con \$10/);
    expect(result.armMessages.join('\n')).toMatch(/inicia sesión/i); // la ventana propia empieza anónima
  });

  it('dos piernas del MISMO partido: Novibet sí las combina (Bet Builder) y el monto va en la caja única', async () => {
    const { slip, calls } = fakeSlip({ bb: [{ legs: 2, american: '+190' }] });
    const { result, emitted } = await run('parlay', ['Necaxa vs Atlas más de 2.5 goles', 'Necaxa vs Atlas ambos equipos anotan'], slip);
    expect(result.armed).toEqual(['novibet']);
    expect(calls.filter((c) => !c.startsWith('add'))).toEqual(['clear', 'bb', 'stake:10:single', 'release']);
    expect(emitted).toMatch(/Crear Bet Builder/);
    expect(result.armMessages.join('\n')).toMatch(/Bet Builder: 2 piernas \+190/);
  });

  it('avisa si la casa quitó una pierna redundante del Bet Builder', async () => {
    const { slip } = fakeSlip({ bb: [{ legs: 2, american: '+120' }], redundant: true });
    const { result } = await run('parlay', ['Necaxa vs Atlas más de 2.5 goles', 'Necaxa vs Atlas ambos equipos anotan'], slip);
    expect(result.armMessages.join('\n')).toMatch(/quitó una pierna redundante/);
  });

  it('varios partidos con "Parley" en el cupón: el monto va en la caja del Parley', async () => {
    const { slip, calls } = fakeSlip({ parley: '+663' });
    const { result } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip);
    expect(calls).toContain('stake:10:parlay');
    expect(result.armMessages.join('\n')).toMatch(/@ \+663 \(7\.63\)/); // lo que muestra el cupón
  });

  it('avisa si la casa movió la cuota (el cupón muestra otra que la cotizada)', async () => {
    const { slip } = fakeSlip({ parley: '+200' }); // 3.00 vs 1.77 cotizado
    const { result } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip);
    expect(result.armMessages.join('\n')).toMatch(/movió la cuota/);
  });

  it('si no se pudo fijar el monto lo dice y deja el cupón armado', async () => {
    const { slip } = fakeSlip({ stakeOk: false });
    const { result } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip);
    expect(result.armed).toEqual(['novibet']);
    expect(result.armMessages.join('\n')).toMatch(/escribe tú el monto \$10/);
  });

  it('sin ventana de Novibet en este proceso no se intenta y se explica', async () => {
    const { result } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], undefined);
    expect(result.abort).toMatch(/Ninguna de las casas pedidas está disponible/);
    expect(result.armed).toEqual([]);
  });

  it('un error al armar no revienta: se informa y no se reporta como armado', async () => {
    const { slip } = fakeSlip();
    (slip as unknown as { add: () => Promise<never> }).add = async () => { throw new Error('SELECTION_NOT_FOUND: ya pasó a en vivo'); };
    const { result } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip);
    expect(result.armed).toEqual([]);
    expect(result.armMessages.join('\n')).toMatch(/✗ Novibet: no se pudo armar el cupón — SELECTION_NOT_FOUND/);
  });

  it('un partido a punto de pasar a en vivo no se cotiza ni se arma', async () => {
    const { slip, calls } = fakeSlip();
    const { result, emitted } = await run('single', ['Necaxa vs Atlas más de 2.5 goles'], slip, 10, {
      engines: { novibetSlip: slip, makeNovibet: (h) => new NovibetEngine({ session: feed(), windowHours: h, warmSports: [], refreshMs: 0, now: () => Date.parse('2026-10-17T00:58:30Z') }) },
    });
    expect(result.armed).toEqual([]);
    expect(calls).toEqual([]);
    expect(emitted).toMatch(/en vivo/);
  });
});

describe('piernas que se pisan (mismo partido y mercado)', () => {
  it('«más de 1.5» y «más de 2.5» goles: la menor es redundante; Novibet la quitaría del Bet Builder', async () => {
    const { slip, calls } = fakeSlip({ bb: [{ legs: 2, american: '+100' }] });
    const { result, emitted } = await run('parlay', ['Necaxa vs Atlas más de 2.5 goles', 'Necaxa vs Atlas más de 1.5 goles'], slip);
    expect(result.armed).toEqual(['novibet']); // se arma igual: la casa decide
    expect(calls).toContain('bb');
    expect(emitted).toMatch(/«Más de 1\.5 .*» ya está incluida en «Más de 2\.5 .*»/);
  });

  it('«más de 2.5» y «menos de 1.5» goles del mismo partido no pueden cumplirse: no se arma', async () => {
    const { slip, calls } = fakeSlip();
    const { result, emitted } = await run('parlay', ['Necaxa vs Atlas más de 2.5 goles', 'Necaxa vs Atlas menos de 1.5 goles'], slip);
    expect(result.armed).toEqual([]);
    expect(calls).toEqual([]);
    expect(emitted).toMatch(/no pueden cumplirse a la vez/);
  });

  it('mercados distintos o equipos distintos no se pisan', () => {
    const leg = (index: number, typeId: number, side: string, line: number, eventId = 1) => ({ index, status: 'RESOLVED', resolved: { event: { id: eventId, name: 'E' }, market: { typeId, line, name: 'M' }, selection: { side, name: `${side} ${line}` } } });
    const r = { legs: [leg(0, 18, 'over', 2.5), leg(1, 166, 'over', 9.5), leg(2, 19, 'over', 0.5), leg(3, 20, 'under', 0.5), leg(4, 18, 'over', 1.5, 2)] } as never;
    expect(legOverlaps(r)).toEqual({ redundant: [], impossible: [] });
  });
});

describe('sameEventGroups', () => {
  it('agrupa las piernas resueltas por partido (índices desde 1)', () => {
    const leg = (index: number, id: number) => ({ index, status: 'RESOLVED', resolved: { event: { id, name: `E${id}` } } });
    const r = { legs: [leg(0, 1), leg(1, 2), leg(2, 1)] } as never;
    expect(sameEventGroups(r)).toEqual([{ eventId: 1, name: 'E1', legs: [1, 3] }, { eventId: 2, name: 'E2', legs: [2] }]);
  });
});
