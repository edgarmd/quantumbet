// Prueba en vivo de NovibetSlip (la clase real) en el perfil propio .profile-novibet, anónimo. Cubre: parlay de dos
// partidos con monto, selecciones no combinables (mismo partido) y Crear Bet Builder. Al final VACÍA el cupón.
// Nunca pulsa "Apostar" ni suelta el guardia.
// usage: npx tsx tools/research/novibet_slip_smoke.mts <outdir>
import fs from 'node:fs';
import path from 'node:path';
import { NovibetSlip, type NovibetPick } from '../../src/books/novibet/slip.js';

const out = process.argv[2] ?? 'out/novibet-slip-smoke';
fs.mkdirSync(out, { recursive: true });
const A = 'https://www.novibet.mx/apuestas-deportivas/matches/atlante-fc-pumas-unam/e48494068';
const B = 'https://www.novibet.mx/apuestas-deportivas/matches/club-necaxa-atlas-fc/e48494037';
const goals35: NovibetPick = { eventId: 48494068, url: A, marketId: 1751227075, caption: 'Más de 3.5', alias: 'GOALS' };
const corners95: NovibetPick = { eventId: 48494068, url: A, marketId: 1752505526, caption: 'Más de 9.5', alias: 'CORNERS' };
const necaxa: NovibetPick = { eventId: 48494037, url: B, marketId: 1751175643, caption: 'Club Necaxa', alias: 'MAIN' };
const log = { info: (m: string) => console.log(m), warn: (m: string) => console.log('WARN', m), error: (m: string) => console.log('ERR', m), debug: () => {} } as never;
const slip = new NovibetSlip({ log });
const step = (t: string) => console.log(`\n--- ${t}`);
try {
  step('limpiar lo que haya de corridas anteriores');
  await slip.add([goals35]);
  await slip.clear();

  step('parlay de 2 partidos (goles A + 1X2 B) con monto 10');
  const v1 = await slip.add([goals35, necaxa]);
  console.log('combinable:', v1.combinable, '|', v1.text);
  console.log('monto 10 en el Parley guardado (esperado true):', await slip.setStake(10, 'parlay'));
  await slip.screenshot(path.join(out, '1-parlay.png'));

  step('agregar córners del MISMO partido A → no combinables');
  const v2 = await slip.add([corners95]);
  console.log('combinable:', v2.combinable, '(esperado false)');
  console.log('monto en parlay sin caja Parley (esperado false):', await slip.setStake(10, 'parlay'));
  await slip.screenshot(path.join(out, '2-no-combinable.png'));

  step('Crear Bet Builder');
  const v3 = await slip.createBetBuilder();
  console.log(v3.text);
  await slip.screenshot(path.join(out, '3-betbuilder.png'));
  console.log('bloqueadas por el guardia:', slip.blocked.filter((b) => /novibet\.mx\/spt\//.test(b)));
} catch (e) {
  console.log('FALLÓ:', e instanceof Error ? e.message : e);
  await slip.screenshot(path.join(out, 'error.png'));
} finally {
  await slip.clear().catch(() => undefined);
  await slip.close();
}
