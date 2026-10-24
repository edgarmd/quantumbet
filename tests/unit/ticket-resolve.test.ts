/**
 * `prepareTicketCore` (src/cli/ticket-resolve.ts) es el núcleo compartido por `bet`/`qb apostar` y por
 * `POST /v2/ticket/prepare`. Aquí se prueba SIEMPRE con manijas falsas (nunca un motor real, nunca red,
 * nunca navegador): `PlaydoitHandle`/`QuoteEngine`/cupones son objetos de prueba inyectados, igual que
 * pide la tarea ("verifica todo con los tests basados en fake-driver del proyecto, nunca un motor/navegador
 * real"). `tty: false` en todos los casos: es la rama que también usa el endpoint HTTP.
 */
import { describe, expect, it } from 'vitest';
import { prepareTicketCore, type PlaydoitHandle, type QuoteEngine, type TicketIo, type TicketStores } from '../../src/cli/ticket-resolve.js';
import { buildTicket, type TicketType } from '../../src/cli/ticket-text.js';
import type { BetwaySlip } from '../../src/books/betway/slip.js';
import type { IvibetSlip } from '../../src/books/ivibet/slip.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import type { Bet } from '../../src/model/bet.js';
import type { BetResult } from '../../src/model/result.js';
import { silentLogger } from '../../src/observability/logger.js';
import type { AliasStore } from '../../src/store/aliases.js';

const noIo: TicketIo = { next: async () => undefined };
const stores: TicketStores = { normalizer: new MarketNormalizer(), aliases: {} as unknown as AliasStore };

function buildBet(lines: string[], type: TicketType = 'single') {
  const t = buildTicket(type, lines, 'soccer', stores.normalizer, { requestId: 'test' });
  if (!t.bet) throw new Error(`fixture inválida: ${t.errors.join(' · ')}`);
  return { bet: t.bet, t };
}

/** Un BetResult READY con una pierna resuelta por leg del bet (cuota fija, evento ficticio). */
function fakeReady(bet: Bet, opts: { price?: number; ivibetRef?: boolean; betwayRef?: boolean } = {}): BetResult {
  const price = opts.price ?? 1.9;
  const legs = bet.legs.map((leg, i) => ({
    index: i,
    status: 'RESOLVED',
    resolved: {
      event: { id: 1000 + i, name: `${leg.event.home ?? leg.selection.team ?? 'Local'} vs ${leg.event.away ?? 'Visita'}`, league: 'Liga MX', category: 'Fútbol', sportId: 66, startTime: new Date(Date.now() + 3_600_000).toISOString(), isLive: false, home: leg.event.home ?? leg.selection.team ?? 'Local', away: leg.event.away ?? 'Visita', confidence: 1 },
      market: { id: 1, typeId: 18, name: 'Más/menos', period: 'full_game' },
      selection: { oddId: 5000 + i, name: 'Más de 2.5', side: 'over', priceDecimal: price, priceAmerican: 100, oddStatus: 0 },
      source: { event: 'index', market: 'index' },
    },
    ...(opts.ivibetRef ? { ivibet: { eventId: 2000 + i, marketId: 1, vendorMarketId: 1, specifiers: null, outcomeId: 1, outcomeType: 1 } } : {}),
    ...(opts.betwayRef ? { betway: { ref: { eventId: 3000 + i, outcomeId: 7000 + i }, url: `https://betway.example/event/${3000 + i}` } } : {}),
  }));
  const n = legs.length;
  return {
    requestId: bet.requestId,
    type: bet.type,
    status: 'READY',
    legs,
    failedLegs: [],
    ...(n > 1 ? { combined: { priceDecimal: price ** n, priceAmerican: 100 } } : {}),
    warnings: [],
    timings: { totalMs: 1, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 1 } },
    attempts: { retries: 0, fallbacks: [] },
    finishedAt: new Date().toISOString(),
  } as unknown as BetResult;
}

function fakeUnavailable(bet: Bet): BetResult {
  return {
    requestId: bet.requestId,
    type: bet.type,
    status: 'UNAVAILABLE',
    legs: bet.legs.map((_, i) => ({ index: i, status: 'UNAVAILABLE' })),
    failedLegs: bet.legs.map((_, i) => i),
    warnings: [],
    timings: { totalMs: 1, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 1 } },
    attempts: { retries: 0, fallbacks: [] },
    finishedAt: new Date().toISOString(),
  } as unknown as BetResult;
}

describe('prepareTicketCore · Playdoit (servicio en vivo: POST /v2/ticket/prepare usa esta rama)', () => {
  it('cotiza y arma cuando se pide esa casa; "servicio" no exige mantener nada vivo', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async (b) => fakeReady(b) };
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: 'playdoit', tty: false, io: noIo, stores, engines: { playdoit }, log: silentLogger });
    expect(result.abort).toBeUndefined();
    expect(result.available).toEqual(['playdoit']);
    expect(result.chosen).toEqual(['playdoit']);
    expect(result.armed).toEqual(['playdoit']);
    expect(result.armedInService).toBe(true);
    expect(result.heldPlaydoit).toBe(false);
    expect(result.armMessages.join(' ')).toMatch(/Playdoit: cupón listo en la ventana del servicio/);
    expect(result.quotes).toHaveLength(1);
    expect(result.quotes[0]).toMatchObject({ book: 'playdoit', ok: true });
    expect(result.quotes[0]!.lines.join(' ')).toMatch(/Palmeiras/);
    // nada de color ANSI debe llegar al JSON (la terminal puede tenerlo, la respuesta nunca)
    expect(result.quotes[0]!.lines.some((l) => l.includes('\x1b'))).toBe(false);
  });

  it('sin --casa (o `casa` ausente en la petición): solo vista previa, no arma nada', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async () => { throw new Error('no debería armar'); } };
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: undefined, tty: false, io: noIo, stores, engines: { playdoit }, log: silentLogger });
    expect(result.abort).toBeUndefined();
    expect(result.available).toEqual(['playdoit']);
    expect(result.chosen).toEqual([]);
    expect(result.armed).toEqual([]);
  });

  it('"motor" (bet suelto, motor propio): armar sí exige mantener la ventana viva', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'motor', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async (b) => fakeReady(b) };
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: 'playdoit', tty: false, io: noIo, stores, engines: { playdoit }, log: silentLogger });
    expect(result.heldPlaydoit).toBe(true);
    expect(result.armedInService).toBe(false);
    expect(result.armMessages.join(' ')).toMatch(/ventana del motor/);
  });

  it('Playdoit pedido pero no disponible (p. ej. servicio de versión vieja): aborta con una razón clara', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: 'playdoit', tty: false, io: noIo, stores, engines: {}, log: silentLogger });
    expect(result.abort).toMatch(/Playdoit/);
    expect(result.chosen).toEqual([]);
  });

  it('nombre de equipo no reconocido, sin terminal: aborta en vez de adivinar', async () => {
    const { bet, t } = buildBet(['Equipo Desconocido XYZ más de 2.5 goles']);
    const playdoit: PlaydoitHandle = {
      label: 'servicio',
      events: async () => [{ startMs: Date.now() + 3_600_000, champName: 'Liga MX', isLive: false, flags: { women: false, youth: false, reserve: false }, home: { name: 'Palmeiras' }, away: { name: 'Flamengo' } }],
      dryRun: async (b) => fakeReady(b),
      arm: async (b) => fakeReady(b),
    };
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Equipo Desconocido XYZ más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: 'playdoit', tty: false, io: noIo, stores, engines: { playdoit }, log: silentLogger });
    expect(result.abort).toMatch(/no encontré ningún equipo parecido/);
  });

  it('ningún resultado disponible (NO_READY en todas las casas pedidas): "nada que armar", sin exponer por qué armar algo que no existe', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeUnavailable(b), arm: async () => { throw new Error('no debería armar'); } };
    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit'], casaRaw: 'playdoit', tty: false, io: noIo, stores, engines: { playdoit }, log: silentLogger });
    expect(result.abort).toBeTruthy();
    expect(result.available).toEqual([]);
    expect(result.quotes[0]).toMatchObject({ book: 'playdoit', ok: false });
  });
});

describe('prepareTicketCore · Ivibet/Betway (motores de cotización inyectados: nunca red ni navegador real)', () => {
  it('arma Ivibet cuando su cupón está configurado', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async (b) => fakeReady(b) };
    const makeIvibet = (): QuoteEngine => ({ prepareBet: async (b) => fakeReady(b, { ivibetRef: true }), stop: async () => undefined });
    const added: number[] = [];
    const ivibetSlip = { configured: () => true, add: async (refs: Array<{ eventId: number }>) => { added.push(...refs.map((r) => r.eventId)); return { count: refs.length, eventIds: refs.map((r) => r.eventId) }; } } as unknown as IvibetSlip;

    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit', 'ivibet'], casaRaw: 'todas', tty: false, io: noIo, stores, engines: { playdoit, ivibetSlip, makeIvibet }, log: silentLogger });

    expect(result.abort).toBeUndefined();
    expect(result.quotes.map((q) => q.book).sort()).toEqual(['ivibet', 'playdoit']);
    expect(result.chosen.slice().sort()).toEqual(['ivibet', 'playdoit']);
    expect(result.armed.slice().sort()).toEqual(['ivibet', 'playdoit']);
    expect(added).toHaveLength(1);
  });

  it('Ivibet sin sesión (cupón no configurado): se avisa, no se arma, y no rompe el resto', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async (b) => fakeReady(b) };
    const makeIvibet = (): QuoteEngine => ({ prepareBet: async (b) => fakeReady(b, { ivibetRef: true }), stop: async () => undefined });
    const ivibetSlip = { configured: () => false } as unknown as IvibetSlip;

    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', wanted: ['playdoit', 'ivibet'], casaRaw: 'todas', tty: false, io: noIo, stores, engines: { playdoit, ivibetSlip, makeIvibet }, log: silentLogger });

    expect(result.armed).toEqual(['playdoit']);
    expect(result.armMessages.join(' ')).toMatch(/Ivibet: falta iniciar sesión/);
  });

  it('arma Betway cuando su cupón está disponible', async () => {
    const { bet, t } = buildBet(['Palmeiras vs Flamengo más de 2.5 goles']);
    const playdoit: PlaydoitHandle = { label: 'servicio', events: async () => [], dryRun: async (b) => fakeReady(b), arm: async (b) => fakeReady(b) };
    const makeBetway = (): QuoteEngine => ({ prepareBet: async (b) => fakeReady(b, { betwayRef: true }), stop: async () => undefined });
    const betwaySlip = {
      add: async (picks: Array<{ eventId: number; outcomeId: number }>) => ({ selected: picks.map((p) => p.outcomeId), text: '' }),
      setStake: async () => true,
      release: () => undefined,
      view: async () => ({ selected: [], text: '' }),
      panelText: async () => 'Apostar',
    } as unknown as BetwaySlip;

    const result = await prepareTicketCore({ bet, ticket: t, lines: ['Palmeiras vs Flamengo más de 2.5 goles'], type: 'single', sport: 'soccer', stake: 100, wanted: ['playdoit', 'betway'], casaRaw: 'todas', tty: false, io: noIo, stores, engines: { playdoit, betwaySlip, makeBetway }, log: silentLogger });

    expect(result.abort).toBeUndefined();
    expect(result.armed.slice().sort()).toEqual(['betway', 'playdoit']);
    expect(result.heldBetway).toBe(true);
    expect(result.armMessages.join(' ')).toMatch(/Betway: 1 selección/);
  });
});
