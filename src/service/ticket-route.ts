/**
 * POST /v2/ticket/prepare — versión HTTP de `qb apostar`/`bet`: texto libre (una selección por línea) →
 * apuesta interpretada, cotizada en cada casa y armada en la(s) que se pida. Reutiliza el mismo núcleo que
 * la CLI (src/cli/ticket-resolve.ts, `prepareTicketCore`) en su rama NO interactiva (`tty=false`): un
 * equipo con varios partidos próximos usa el más próximo, un nombre de equipo ambiguo solo se resuelve
 * solo con parecido muy alto y sin empate; si no, se aborta con una razón clara en vez de adivinar (no hay
 * forma de preguntar por HTTP). Nunca confirma ni gasta: el clic final de "Apostar" siempre es del humano
 * (`src/browser/safety.ts` lo impide a nivel de código, no solo aquí).
 */
import type { BetwaySlip } from '../books/betway/slip.js';
import type { IvibetSlip } from '../books/ivibet/slip.js';
import type { NovibetSlip } from '../books/novibet/slip.js';
import type { BookId } from '../books/types.js';
import { buildTicket, type TicketType } from '../cli/ticket-text.js';
import { parseCasas, prepareTicketCore, type BookQuote, type PlaydoitHandle, type QuoteEngine, type TicketIo, type TicketStores } from '../cli/ticket-resolve.js';
import { SPORTS, type SportKey } from '../model/market.js';
import type { Logger } from '../observability/logger.js';
import { legLabel } from '../present/describe.js';

export interface TicketRouteDeps {
  stores: TicketStores;
  /** Ausente = Playdoit no está disponible en este proceso (no debería pasar en `qb run`/`qb serve`). */
  playdoit?: PlaydoitHandle;
  ivibetSlip?: IvibetSlip;
  betwaySlip?: BetwaySlip;
  /** Ausente = Novibet no está activado en este proceso (QB_BOOKS sin novibet): pedirla da "no disponible". */
  novibetSlip?: NovibetSlip;
  log: Logger;
  /** Solo para pruebas: evita las llamadas REST reales de Ivibet/Betway. */
  makeIvibet?: (windowHours: number) => QuoteEngine;
  makeBetway?: (windowHours: number) => QuoteEngine;
  makeNovibet?: (windowHours: number, slip: NovibetSlip) => QuoteEngine;
}

export interface TicketLegView {
  /** La línea de texto ya limpia (sin viñetas) que produjo esta pierna. */
  text: string;
  /** Mercado/selección entendidos, p. ej. "Más/menos 2.5: Más de 2.5". */
  label: string;
  notes: string[];
}

export interface TicketRouteResponse {
  ticket: { legs: TicketLegView[]; errors: string[] };
  quotes: BookQuote[];
  available: BookId[];
  chosen: BookId[];
  armed: BookId[];
  armMessages: string[];
  abort?: string;
  /** Siempre true: lo manda el servidor para que ningún cliente olvide que el clic final es del humano. */
  humanConfirmRequired: true;
}

export type TicketRouteResult = { httpStatus: 200 | 400; body: TicketRouteResponse | { error: string } };

const noIo: TicketIo = { next: async () => undefined };

/** Valida el cuerpo de `POST /v2/ticket/prepare` y delega en `prepareTicketCore` (sin terminal). */
export async function prepareTicketHttp(deps: TicketRouteDeps, body: unknown): Promise<TicketRouteResult> {
  if (!body || typeof body !== 'object') return { httpStatus: 400, body: { error: 'cuerpo inválido: se esperaba JSON' } };
  const b = body as Record<string, unknown>;
  const type: TicketType | undefined = b.type === 'single' || b.type === 'parlay' ? b.type : undefined;
  if (!type) return { httpStatus: 400, body: { error: '"type" debe ser "single" o "parlay"' } };
  const lines = Array.isArray(b.lines) ? b.lines.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  if (!lines.length) return { httpStatus: 400, body: { error: '"lines": al menos una selección de texto' } };
  const stake = typeof b.stake === 'number' && Number.isFinite(b.stake) && b.stake > 0 ? b.stake : undefined;
  const casaRaw = typeof b.casa === 'string' ? b.casa.toLowerCase() : undefined;
  const sport = (typeof b.sport === 'string' && (SPORTS as readonly string[]).includes(b.sport) ? b.sport : 'soccer') as SportKey;
  let wanted: BookId[];
  try {
    wanted = parseCasas(casaRaw);
  } catch (e) {
    return { httpStatus: 400, body: { error: e instanceof Error ? e.message : String(e) } };
  }

  const requestId = `http-${Date.now()}`;
  const t = buildTicket(type, lines, sport, deps.stores.normalizer, { stake, requestId });
  if (!t.bet) {
    return {
      httpStatus: 200,
      body: { ticket: { legs: [], errors: t.errors }, quotes: [], available: [], chosen: [], armed: [], armMessages: [], abort: t.errors.join(' · ') || 'no se pudo interpretar la apuesta', humanConfirmRequired: true },
    };
  }

  const result = await prepareTicketCore({
    bet: t.bet,
    ticket: t,
    lines,
    type,
    sport,
    stake,
    wanted,
    casaRaw,
    tty: false,
    io: noIo,
    stores: deps.stores,
    engines: { playdoit: deps.playdoit, ivibetSlip: deps.ivibetSlip, betwaySlip: deps.betwaySlip, novibetSlip: deps.novibetSlip, makeIvibet: deps.makeIvibet, makeBetway: deps.makeBetway, makeNovibet: deps.makeNovibet },
    log: deps.log,
    requestId,
  });

  return {
    httpStatus: 200,
    body: {
      ticket: { legs: result.ticket.legs.map((l) => ({ text: l.text, label: legLabel(l.leg), notes: l.notes })), errors: result.ticket.errors },
      quotes: result.quotes,
      available: result.available,
      chosen: result.chosen,
      armed: result.armed,
      armMessages: result.armMessages,
      abort: result.abort,
      humanConfirmRequired: true,
    },
  };
}
