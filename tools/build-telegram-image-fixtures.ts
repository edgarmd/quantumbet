/**
 * Renders synthetic tipster images (bet tickets, a profit-proof ad, blurred / low-res variants) for
 * OCR and image-triage tests. No real Telegram data involved.
 *   npx tsx tools/build-telegram-image-fixtures.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const OUT = path.resolve('tests/fixtures/telegram/images');
fs.mkdirSync(OUT, { recursive: true });
const css = `body{margin:0;font-family:-apple-system,Helvetica,Arial;background:#101418;color:#fff}.t{width:390px;padding:18px}.h{font-size:15px;color:#9fb3c8;margin-bottom:10px}
.leg{background:#1b2229;border-radius:10px;padding:12px;margin:8px 0}.ev{font-size:13px;color:#9fb3c8}.mk{font-size:12px;color:#7d8b99}.sel{font-size:17px;font-weight:600;display:flex;justify-content:space-between}
.tot{display:flex;justify-content:space-between;font-size:16px;margin-top:12px}.g{color:#3ddc84}.big{font-size:34px;font-weight:700}`;
const ticket = (legs: Array<[string, string, string, string]>, total: string, stake: string, title = 'BOLETO · PARLAY') => `<div class="t"><div class="h">${title}</div>${legs.map(([ev, mk, sel, odd]) => `<div class="leg"><div class="ev">${ev}</div><div class="mk">${mk}</div><div class="sel"><span>${sel}</span><span>${odd}</span></div></div>`).join('')}<div class="tot"><span>Momios</span><span>${total}</span></div><div class="tot"><span>Apuesta total</span><span>$${stake}</span></div></div>`;
const pages: Array<{ name: string; html: string; filter?: string; scale?: number; quality?: number }> = [
  { name: 'parlay-3', html: ticket([['Atlante FC vs. Monterrey', 'Resultado Final (Tiempo Regular)', 'Monterrey', '+100'], ['Xolos de Tijuana vs. Atlas', 'Total', 'Más de 2.5', '-125'], ['ATL Falcons @ GB Packers', 'Ganador (incl. prórroga)', 'GB Packers', '-180']], '+590', '200.00') },
  { name: 'single-total', html: ticket([['Italia vs. Bélgica', 'Total Tiros De Esquina', 'Más de 9.5', '-120']], '-120', '300.00', 'BOLETO · SENCILLA') },
  { name: 'profit-ad', html: `<div class="t"><div class="h">RESULTADOS DE LA SEMANA 💰</div><div class="big g">+48.6 UNIDADES</div><div class="leg"><div class="sel"><span>Ganancia total</span><span class="g">$12,480.00</span></div><div class="sel"><span>Cobrado ✅</span><span class="g">17 de 21</span></div></div><div class="h">Únete al VIP · t.me/tipsvip · 50% descuento</div></div>` },
  { name: 'parlay-3-blur', html: '', filter: 'blur(1.2px)' },
  { name: 'parlay-3-lowres', html: '', scale: 0.45, quality: 35 },
];
const browser = await chromium.launch({ executablePath: process.env.QB_BROWSER_EXECUTABLE });
for (const p of pages) {
  const base = p.html || pages[0]!.html;
  const page = await browser.newPage({ viewport: { width: 390, height: 600 }, deviceScaleFactor: p.scale ? 2 * p.scale : 2 });
  await page.setContent(`<style>${css}${p.filter ? `.t{filter:${p.filter}}` : ''}</style>${base}`);
  const el = await page.$('.t');
  await el!.screenshot({ path: path.join(OUT, `${p.name}.jpg`), type: 'jpeg', quality: p.quality ?? 80 });
  await page.close();
}
await browser.close();
console.log(fs.readdirSync(OUT).join('\n'));
