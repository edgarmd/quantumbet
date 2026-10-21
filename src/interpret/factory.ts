/**
 * Picks the model API from the config (QB_LLM_PROVIDER, or Gemini when GEMINI_API_KEY is set) and returns
 * the interpreter plus the result-lookup function that go with it. Anthropic stays available as a
 * provider; nothing ever switches from one provider to the other on its own.
 */
import { GoogleGenAI } from '@google/genai';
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
    const client = geminiClient ?? (new GoogleGenAI({ apiKey: llm.geminiApiKey }) as unknown as GeminiClientLike);
    const guard = new BudgetGuard(usage, { provider: llm.geminiFree ? 'gemini-gratis' : 'gemini', budgetMxn: llm.budgetMxn, usdMxn: llm.usdMxn, free: llm.geminiFree }, alert);
    const interpreter = new GeminiInterpreter(llm, client, { guard, ...(llm.geminiFree ? { minGapMs: 4300 } : {}) });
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
