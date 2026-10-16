/**
 * Cotiza en Novibet SOLO LECTURA (no toca el cupón): texto libre → partido, mercado y cuota reales del feed, leídos por
 * la ventana propia (perfil .profile-novibet). Sirve para comprobar qué entiende el sistema antes de armar.
 *   npx tsx tools/novibet_cotizar.mts <apuesta|parlay> "selección" ["selección" …] [--monto 10]
 */
import { NovibetSlip } from '../src/books/novibet/slip.js';
import { openStores } from '../src/app/system.js';
import { interpretationLines, parseCasas, prepareTicketCore, type TicketCoreInput } from '../src/cli/ticket-resolve.js';
import { buildTicket, parseTicketType } from '../src/cli/ticket-text.js';
import { createLogger } from '../src/observability/logger.js';

const args = process.argv.slice(2);
const mi = args.indexOf('--monto');
const stake = mi >= 0 ? Number(args.splice(mi, 2)[1]) : undefined;
const type = parseTicketType(args[0]);
const lines = args.slice(type ? 1 : 0);
if (!type || !lines.length) { console.error('uso: npx tsx tools/novibet_cotizar.mts <apuesta|parlay> "selección" … [--monto 10]'); process.exit(1); }

const stores = openStores();
const t = buildTicket(type, lines, 'soccer', stores.normalizer, { stake });
if (!t.bet) { console.error(t.errors.join('\n')); process.exit(1); }
console.log(interpretationLines(t.bet, t, stake).join('\n'));
const log = createLogger({ level: 'warn', console: false, dir: 'logs' });
const slip = new NovibetSlip({ log });
try {
  const input: TicketCoreInput = { bet: t.bet, ticket: t, lines, type, sport: 'soccer', stake, wanted: parseCasas('novibet'), casaRaw: 'ver', tty: false, io: { next: async () => undefined }, stores, engines: { novibetSlip: slip }, log, emit: (l) => console.log(l.join('\n')) };
  await prepareTicketCore(input);
} finally {
  await slip.close();
  process.exit(0);
}
