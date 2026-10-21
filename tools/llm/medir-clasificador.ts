/**
 * Mide el clasificador determinista (src/telegram/classifier.ts, gratis, < 1 ms) contra mensajes reales etiquetados a mano
 * (tests/fixtures/telegram/etiquetado-2026-10.jsonl). Lo que importa es el COSTO y lo que se PIERDE:
 *   - fuga: un mensaje de pago / resultado / promo / plática que pasa como BET (→ OCR + modelo + aviso) o como IMAGE (→ OCR)
 *   - pérdida: un pick de verdad que se descarta (PROMO / RESULT / CHATTER)
 *   npx tsx tools/llm/medir-clasificador.ts [--detalle]
 */
import fs from 'node:fs';
import { classifyMessage } from '../../src/telegram/classifier.js';
import { extractUrls } from '../../src/telegram/model.js';

export interface Etiquetado { label: string; photo: boolean; canal: string; text: string }
export const cargar = (): Etiquetado[] => fs.readFileSync(new URL('../../tests/fixtures/telegram/etiquetado-2026-10.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

export function medir(rows = cargar()) {
  const RUIDO = new Set(['PAID', 'RESULT', 'PROMO', 'CHATTER']);
  const PICK = new Set(['PICK', 'PICK_IMG']);
  const fugas: Array<{ r: Etiquetado; got: string }> = [];
  const perdidas: Array<{ r: Etiquetado; got: string }> = [];
  const matriz: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const got = classifyMessage({ text: r.text, urls: extractUrls(r.text), forwarded: false, media: r.photo ? { kind: 'photo' } : undefined } as never).label;
    (matriz[r.label] ??= {})[got] = (matriz[r.label]![got] ?? 0) + 1;
    if (RUIDO.has(r.label) && (got === 'BET' || (got === 'IMAGE' && r.label !== 'CHATTER'))) fugas.push({ r, got });
    if (PICK.has(r.label) && (got === 'PROMO' || got === 'RESULT' || got === 'CHATTER')) perdidas.push({ r, got });
  }
  const ruido = rows.filter((r) => RUIDO.has(r.label)).length;
  const picks = rows.filter((r) => PICK.has(r.label)).length;
  return { matriz, fugas, perdidas, ruido, picks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = medir();
  console.log('etiqueta real → lo que dijo el clasificador');
  for (const [k, v] of Object.entries(m.matriz)) console.log(`  ${k.padEnd(12)} ${Object.entries(v).map(([g, n]) => `${g} ${n}`).join(' · ')}`);
  console.log(`\nfugas (ruido que gasta OCR/modelo): ${m.fugas.length}/${m.ruido} · picks perdidos: ${m.perdidas.length}/${m.picks}`);
  if (process.argv.includes('--detalle')) {
    for (const f of m.fugas) console.log(`  FUGA  ${f.r.label}→${f.got}  ${f.r.text.replace(/\s+/g, ' ').slice(0, 110)}`);
    for (const f of m.perdidas) console.log(`  PERD  ${f.r.label}→${f.got}  ${f.r.text.replace(/\s+/g, ' ').slice(0, 110)}`);
  }
}
