/** Live check of Ivibet's automatic cupón: add one selection, read it back, remove it. Never places. */
import { IvibetEngine, ivibetRefsOf } from '../../src/books/ivibet/engine.js';
import { IvibetSlip } from '../../src/books/ivibet/slip.js';
import { parseAnyBet } from '../../src/model/bet.js';

try { process.loadEnvFile(); } catch { /* env only */ }
const engine = new IvibetEngine({ refreshMs: 0, warmSports: [] });
const slip = new IvibetSlip();
const bet = parseAnyBet({ version: 2, requestId: 'slip-live', type: 'single', legs: [{ sport: 'soccer', event: { home: process.argv[2] ?? 'Bélgica', away: process.argv[3] ?? 'Turquía' }, market: { kind: 'match_result' }, selection: { side: 'home' } }] });
const r = await engine.prepareBet(bet, { dryRun: true });
const refs = ivibetRefsOf(r);
console.log('resuelto:', r.status, r.legs[0]?.resolved?.event.name, r.legs[0]?.resolved?.selection.name, r.legs[0]?.resolved?.selection.priceDecimal, 'ref:', JSON.stringify(refs[0]));
console.log('sesión iniciada:', await slip.loggedIn());
console.log('cupón antes:', JSON.stringify(await slip.coupon()));
console.log('tras agregar:', JSON.stringify(await slip.add(refs)));
console.log('tras quitar:', JSON.stringify(await slip.remove(refs.map((x) => x.eventId))));
console.log('bloqueado por el guardia:', slip.blocked.length ? slip.blocked.slice(-10) : 'nada');
await slip.close();
await engine.stop();
