/**
 * The result lookup for ResultVerifier over Gemini + Google Search grounding: ONE request that judges every
 * pending bet and returns a JSON array of verdicts (same prompt and parser as the Claude version). Grounding
 * is incompatible with JSON mode, so the verdicts are parsed from the text. Metered like the interpreter.
 */
import type { GenerateContentResponse } from '@google/genai';
import type { AppConfig } from '../config/app-config.js';
import type { BudgetGuard } from '../interpret/budget.js';
import { usageOf, type GeminiClientLike } from '../interpret/gemini.js';
import type { LookupFn, VerdictRow, VerifyItem } from './results.js';
import { LOOKUP_SYSTEM, lookupPrompt, parseVerdicts } from './web-lookup.js';

export function buildGeminiLookup(cfg: AppConfig['llm'], client: GeminiClientLike, guard?: BudgetGuard): LookupFn {
  return async (items: VerifyItem[]): Promise<VerdictRow[]> => {
    guard?.assertAvailable();
    const res: GenerateContentResponse = await client.models.generateContent({
      model: cfg.geminiModel,
      contents: lookupPrompt(items),
      config: { systemInstruction: LOOKUP_SYSTEM, tools: [{ googleSearch: {} }], temperature: 0, httpOptions: { timeout: Math.max(cfg.timeoutMs, 120_000) } },
    });
    const searches = res.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ?? 0;
    guard?.record(cfg.geminiModel, 'results', usageOf(res), searches);
    return parseVerdicts(res.text ?? '');
  };
}
