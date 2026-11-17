/**
 * Picks the model API from the config (QB_LLM_PROVIDER, or Gemini when GEMINI_API_KEY is set) and returns
 * the interpreter plus the result-lookup function that go with it. Anthropic stays available as a
 * provider; nothing ever switches from one provider to the other on its own.
 */
import { GoogleGenAI } from '@google/genai';
import { geminiKeys, RotatingGeminiClient } from './gemini-keys.js';
import type { AppConfig } from '../config/app-config.js';
import type { LlmUsageStore } from '../store/llm-usage.js';
import { buildGeminiLookup } from '../verify/gemini-lookup.js';
import type { LookupFn } from '../verify/results.js';
import { buildQwenLookup } from '../verify/qwen-lookup.js';
import { buildWebLookup } from '../verify/web-lookup.js';
import { BudgetGuard } from './budget.js';
import { GeminiInterpreter, type GeminiClientLike } from './gemini.js';
import { ClaudeInterpreter, type Interpreter } from './interpreter.js';
import { QwenInterpreter, type QwenOptions } from './qwen.js';

export interface LlmWiring {
  interpreter: Interpreter;
  /** Absent when the provider has no web search wired (Qwen without QWEN_SEARCH=1). */
  lookup?: LookupFn;
  guard?: BudgetGuard;
  /** Model name for status lines. */
  label: string;
}

export function llmConfigured(llm: AppConfig['llm']): boolean {
  if (llm.provider === 'gemini') return !!llm.geminiApiKey;
  if (llm.provider === 'qwen') return !!llm.qwenApiKey;
  return !!llm.apiKey || !!process.env.ANTHROPIC_AUTH_TOKEN;
}

/** Throws (with a user-facing reason) when the chosen provider is not configured. */
export function buildLlm(llm: AppConfig['llm'], usage: LlmUsageStore, alert: (message: string) => void, geminiClient?: GeminiClientLike, qwenOpts: QwenOptions = {}): LlmWiring {
  if (llm.provider === 'gemini') {
    if (!geminiClient && !llm.geminiApiKey) throw new Error('GEMINI_API_KEY not configured (QB_LLM_PROVIDER=gemini)');
    // varias claves (GEMINI_API_KEY_2…): cada una con su cuota; un 429 pasa a la siguiente sin esperar (src/interpret/gemini-keys.ts)
    const keys = geminiClient ? [] : [...new Set([llm.geminiApiKey!, ...geminiKeys()])];
    const client = geminiClient ?? (keys.length > 1 ? new RotatingGeminiClient(keys.map((k) => new GoogleGenAI({ apiKey: k }) as unknown as GeminiClientLike)) : (new GoogleGenAI({ apiKey: llm.geminiApiKey }) as unknown as GeminiClientLike));
    const guard = new BudgetGuard(usage, { provider: llm.geminiFree ? 'gemini-gratis' : 'gemini', budgetMxn: llm.budgetMxn, usdMxn: llm.usdMxn, free: llm.geminiFree }, alert);
    // capa gratuita: 15 peticiones/min POR modelo → 12/min con margen (QB_LLM_RPM lo cambia), reintentos incluidos, y como mucho
    // 2 en vuelo: una ráfaga al despertar la Mac hace fila en vez de disparar el 429; con un intento más que en la de pago
    const rpm = Number(process.env.QB_LLM_RPM) || (llm.geminiFree ? 12 * Math.max(1, keys.length) : 0);
    const interpreter = new GeminiInterpreter(llm, client, { guard, ...(rpm > 0 ? { minGapMs: Math.ceil(60_000 / rpm), maxConcurrent: 2 } : {}), ...(llm.geminiFree ? { retries: 3 } : {}) });
    // la búsqueda de resultados con Google Search no entra en la capa gratuita: sin ella en modo gratis
    return { interpreter, lookup: llm.geminiFree ? undefined : buildGeminiLookup(llm, client, guard), guard, label: `${llm.geminiModel}${llm.geminiFree ? ' (gratis)' : ''}` };
  }
  if (llm.provider === 'qwen') {
    if (!llm.qwenApiKey) throw new Error('QWEN_API_KEY not configured (QB_LLM_PROVIDER=qwen)');
    const guard = new BudgetGuard(usage, { provider: 'qwen', budgetMxn: llm.budgetMxn, usdMxn: llm.usdMxn }, alert);
    const opts = { ...qwenOpts, guard };
    return { interpreter: new QwenInterpreter(llm, opts), lookup: llm.qwenSearch ? buildQwenLookup(llm, guard, qwenOpts) : undefined, guard, label: llm.qwenModel };
  }
  return { interpreter: new ClaudeInterpreter(llm), lookup: buildWebLookup(llm), label: llm.model };
}
