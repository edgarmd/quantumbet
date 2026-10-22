/**
 * Recon de solo lectura (2026-10-22): el menú de deportes de Novibet (id, nombre y ruta de cada deporte) y el cupón de
 * navegación de uno (`navigation/coupon/v2/4324/<sportId>`), para encontrar el «location» diario de básquetbol como el
 * 5117425 de fútbol.   npx tsx tools/research/novibet-menu-recon.mts [sportId] [salida.json]
 */
import fs from 'node:fs';
import { NovibetSession } from '../../src/books/novibet/session.js';
import { silentLogger } from '../../src/observability/logger.js';

const QS = 'lang=es-MX&timeZ=Central%20Standard%20Time%20(Mexico)&oddsR=3&usrGrp=MX';
const sport = process.argv[2] ?? '4372811';
const s = new NovibetSession({ profileDir: '.profile-novibet-scout', headless: true }, silentLogger);
await s.start();
const menu = await s.fetchJson<unknown>(`/spt/feed/navigation/menu/4324?${QS}`);
const coupon = await s.fetchJson<unknown>(`/spt/feed/navigation/coupon/v2/4324/${sport}?${QS}`);
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify({ menu, coupon }, null, 1));
console.log(JSON.stringify(menu).slice(0, 3000));
console.log('--- coupon ---');
console.log(JSON.stringify(coupon).slice(0, 4000));
await s.stop();
