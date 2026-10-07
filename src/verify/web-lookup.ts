/**
 * The web lookup for ResultVerifier: ONE Claude request (web_search enabled) that judges every pending
 * bet and returns a JSON array of verdicts. Kept apart from results.ts so the orchestration is tested
 * without the API.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AppConfig } from '../config/app-config.js';
import type { LookupFn, VerdictRow, VerifyItem } from './results.js';

export const LOOKUP_SYSTEM = `Eres un verificador de resultados deportivos. Para cada apuesta terminada, busca en la web el
resultado final del evento y decide si la apuesta GANÓ o PERDIÓ según su selección exacta (mercado, línea,
lado). Reglas:
- "won" si la selección se cumplió, "lost" si no, "void" si el evento se canceló/pospuso o la apuesta sería
  nula (p. ej. hándicap/total que da push), "unknown" si no encuentras un resultado confiable.
- Un parlay gana solo si TODAS sus selecciones ganan; pierde si cualquiera pierde.
- No inventes: si no hay resultado público confiable, responde "unknown".
Responde SOLO con un bloque JSON, un arreglo con un objeto por apuesta:
[{"id": "...", "result": "won|lost|void|unknown", "score": "marcador final si lo sabes", "detail": "una frase"}]`;

function parseVerdicts(text: string): VerdictRow[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const arr = JSON.parse(match[0]) as Array<{ id?: unknown; result?: unknown; score?: unknown; detail?: unknown }>;
    const ok = new Set(['won', 'lost', 'void', 'unknown']);
    return arr
      .filter((x) => typeof x.id === 'string' && ok.has(String(x.result)))
      .map((x) => ({ id: String(x.id), result: String(x.result) as VerdictRow['result'], detail: [x.score, x.detail].filter(Boolean).join(' · ') || undefined }));
  } catch {
    return [];
  }
}

export const lookupPrompt = (items: VerifyItem[]): string => {
  const list = items.map((it) => `- id ${it.id}: ${it.sport} · ${it.event}${it.startsAt ? ` (${it.startsAt.slice(0, 10)})` : ''} · ${it.parlay ? 'PARLAY ' : ''}${it.selection}`).join('\n');
  return `Verifica estas ${items.length} apuestas ya terminadas:\n${list}`;
};

export function buildWebLookup(cfg: AppConfig['llm'], client?: Anthropic): LookupFn {
  const c = client ?? new Anthropic({ apiKey: cfg.apiKey, timeout: Math.max(cfg.timeoutMs, 120_000), maxRetries: 2 });
  return async (items: VerifyItem[]): Promise<VerdictRow[]> => {
    const response = await c.messages.create({
      model: cfg.model,
      max_tokens: 8000,
      system: LOOKUP_SYSTEM,
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: Math.min(items.length + 3, 20) } as unknown as Anthropic.Messages.ToolUnion],
      messages: [{ role: 'user', content: lookupPrompt(items) }],
    });
    const text = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n');
    return parseVerdicts(text);
  };
}

export { parseVerdicts };
