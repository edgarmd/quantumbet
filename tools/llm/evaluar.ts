/**
 * Evalúa el intérprete configurado en .env (Gemini gratis, NVIDIA, Qwen, Claude…) contra mensajes REALES etiquetados a mano
 * (tests/fixtures/telegram/etiquetado-2026-10.jsonl). Mide lo que importa: ¿avisa los picks gratis completos y calla los de pago,
 * los incompletos, los resultados y la publicidad? Y cuántos tokens / pesos / segundos cuesta.
 *
 *   npm run llm:eval                 30 mensajes de texto que el clasificador gratis dejaría pasar al modelo (lo realista)
 *   npm run llm:eval -- --n 80       más mensajes
 *   npm run llm:eval -- --todos      también los que el clasificador ya frena (para medir al modelo solo)
 *
 * Solo texto: las capturas de pantalla no se guardaron en la muestra. Deja el detalle en logs/llm-eval-<fecha>.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openStores } from '../../src/app/system.js';
import { buildLlm, llmConfigured } from '../../src/interpret/factory.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';
import { classifyMessage } from '../../src/telegram/classifier.js';
import { extractUrls } from '../../src/telegram/model.js';
import { cargar, type Etiquetado } from './medir-clasificador.js';

try { process.loadEnvFile(); } catch { /* sin .env: solo el entorno */ }
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const N = Number(arg('n') ?? 30);
const TODOS = process.argv.includes('--todos');

const stores = openStores();
const llm = stores.app.llm;
if (!llmConfigured(llm)) {
  console.error(`El intérprete (${llm.provider}) no tiene key en .env. Ver docs/ia-gratis.md (QB_LLM_PROVIDER=gemini-gratis + GEMINI_API_KEY).`);
  process.exit(1);
}
const wiring = buildLlm(llm, stores.llmUsage, (m) => console.warn(m));

/** Qué debería pasar con cada etiqueta: solo un pick gratis completo llega como aviso. */
const debeAvisar = (label: string) => label === 'PICK';
const pasaFiltro = (r: Etiquetado) => ['BET', 'FRAGMENT'].includes(classifyMessage({ text: r.text, urls: extractUrls(r.text), forwarded: false, media: undefined } as never).label);

// muestra estratificada y estable: todos los picks de texto + ruido, intercalados, sin fotos
const texto = cargar().filter((r) => !r.photo && (TODOS || pasaFiltro(r)));
const picks = texto.filter((r) => debeAvisar(r.label));
const ruido = texto.filter((r) => !debeAvisar(r.label));
const muestra: Etiquetado[] = [];
for (let i = 0; muestra.length < N && (i < picks.length || i < ruido.length); i++) {
  if (picks[i]) muestra.push(picks[i]!);
  if (ruido[i] && muestra.length < N) muestra.push(ruido[i]!);
}

const before = stores.llmUsage.summary();
const t0 = performance.now();
const filas: Array<Record<string, unknown>> = [];
let aciertos = 0;
const conf: Record<string, Record<string, number>> = {};
console.log(`Modelo: ${wiring.label} · ${muestra.length} mensajes (${muestra.filter((r) => debeAvisar(r.label)).length} picks) · ${TODOS ? 'todos' : 'solo los que pasan el filtro gratis'}\n`);
for (const [i, r] of muestra.entries()) {
  const s = performance.now();
  let decision: string;
  let detalle = '';
  try {
    const { extraction } = await wiring.interpreter.extract({ text: r.text, images: [] });
    const ib = extractionToBet(extraction, stores.normalizer, { requestId: `eval-${i}`, receivedAt: new Date().toISOString(), sourceText: r.text });
    decision = ib.status === 'NOT_A_BET' ? `calla:${ib.ignore ?? 'no-es-pick'}` : `avisa:${ib.status}`;
    detalle = ib.reasons[0] ?? '';
  } catch (e) {
    decision = 'error';
    detalle = e instanceof Error ? e.message : String(e);
  }
  const ok = decision !== 'error' && decision.startsWith('avisa') === debeAvisar(r.label);
  if (ok) aciertos++;
  (conf[r.label] ??= {})[decision.split(':')[0]!] = (conf[r.label]![decision.split(':')[0]!] ?? 0) + 1;
  filas.push({ label: r.label, decision, ok, ms: Math.round(performance.now() - s), detalle, canal: r.canal, text: r.text.slice(0, 300) });
  console.log(`${ok ? '✓' : '✗'} ${r.label.padEnd(11)} → ${decision.padEnd(22)} ${Math.round(performance.now() - s)} ms  ${r.text.replace(/\s+/g, ' ').slice(0, 70)}${ok ? '' : `\n     ${detalle.slice(0, 140)}`}`);
}
const after = stores.llmUsage.summary();
const seg = (performance.now() - t0) / 1000;
const resumen = {
  modelo: wiring.label,
  mensajes: muestra.length,
  aciertos,
  precision: +(aciertos / Math.max(1, muestra.length)).toFixed(3),
  porEtiqueta: conf,
  tokensEntrada: (after.inputTokens ?? 0) - (before.inputTokens ?? 0),
  tokensSalida: (after.outputTokens ?? 0) - (before.outputTokens ?? 0),
  costoMxn: +((after.costMxn ?? 0) - (before.costMxn ?? 0)).toFixed(4),
  segundos: +seg.toFixed(1),
};
console.log(`\nAciertos ${aciertos}/${muestra.length} (${Math.round(100 * resumen.precision)} %) · tokens ${resumen.tokensEntrada} entrada + ${resumen.tokensSalida} salida · ~${resumen.costoMxn} MXN · ${resumen.segundos} s`);
for (const [k, v] of Object.entries(conf)) console.log(`  ${k.padEnd(12)} ${Object.entries(v).map(([d, n]) => `${d} ${n}`).join(' · ')}`);
const out = path.join('logs', `llm-eval-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`);
fs.mkdirSync('logs', { recursive: true });
fs.writeFileSync(out, JSON.stringify({ resumen, filas }, null, 1));
console.log(`Detalle: ${out}`);
stores.store.close();
