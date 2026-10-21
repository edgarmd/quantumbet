/**
 * Vuelve a pasar por las reglas ACTUALES (to-bet.ts) las interpretaciones reales ya guardadas (actions_log «interpreted»), sin
 * llamar al modelo: ¿cuáles te llegarían como aviso y cuáles se callan? Sirve para ajustar reglas con lo que de verdad llegó.
 *
 *   npx tsx tools/llm/repasar.ts [--desde 2026-10-21] [--avisa]      --avisa: imprime el texto de las que sí avisan
 */
import { openStores } from '../../src/app/system.js';
import type { Extraction } from '../../src/interpret/schema.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const desde = arg('desde') ?? new Date().toISOString().slice(0, 10);
const s = openStores();
const rows = s.store.all<{ bet_id: string; detail_json: string; raw_text: string | null; channel: string | null }>(
  `SELECT a.bet_id, a.detail_json, b.raw_text, b.source_channel AS channel FROM actions_log a LEFT JOIN bets b ON b.id = a.bet_id
   WHERE a.stage = 'interpreted' AND a.ts >= ? AND a.id IN (SELECT MAX(id) FROM actions_log WHERE stage = 'interpreted' GROUP BY bet_id)`, desde);
const conteo: Record<string, number> = {};
const avisan: string[] = [];
for (const r of rows) {
  const x = (JSON.parse(r.detail_json) as { extraction: Extraction }).extraction;
  const ib = extractionToBet(x, s.normalizer, { requestId: r.bet_id, receivedAt: new Date().toISOString(), sourceText: r.raw_text ?? '' });
  const d = ib.status === 'NOT_A_BET' ? `calla:${ib.ignore ?? 'no-es-pick'}` : `avisa:${ib.status}`;
  conteo[d] = (conteo[d] ?? 0) + 1;
  if (d.startsWith('avisa')) avisan.push(`${d.padEnd(18)} ${r.channel ?? ''} │ ${(r.raw_text ?? '').replace(/\s+/g, ' ').slice(0, 170)}\n${' '.repeat(19)}⚠ ${ib.reasons.slice(0, 2).join(' · ').slice(0, 160)}`);
}
console.log(`${rows.length} interpretaciones desde ${desde}:`, Object.entries(conteo).map(([k, v]) => `${k} ${v}`).join(' · '));
if (process.argv.includes('--avisa')) console.log(avisan.join('\n'));
s.store.close();
