/**
 * LLM price table (USD per million tokens) used to estimate the cost of every call. Sources: Gemini API
 * and Alibaba Cloud Model Studio pricing pages (standard tier). Estimates only: the invoice is Google's. A model missing here is
 * priced like the most expensive known one, so an unknown model can only OVER-estimate the spend.
 */
export interface Rates {
  input: number;
  output: number;
  /** Cached-input read price. */
  cached: number;
}

export const RATES_USD_PER_MTOK: Record<string, Rates> = {
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4, cached: 0.01 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5, cached: 0.03 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cached: 0.03 },
  'gemini-3.1-flash-lite': { input: 0.1, output: 0.4, cached: 0.01 },
  'gemini-3.5-flash': { input: 1.5, output: 9, cached: 0.15 },
  // Alibaba Cloud Model Studio, international (Singapore). Also priced under the OpenRouter id.
  'qwen3.8-flash': { input: 0.15, output: 0.47, cached: 0.016 },
  'qwen/qwen3.8-flash': { input: 0.15, output: 0.47, cached: 0.016 },
  'qwen-vl-ocr': { input: 0.07, output: 0.16, cached: 0.007 },
  'qwen3.7-plus': { input: 0.4, output: 1.6, cached: 0.04 },
  // NVIDIA Build (build.nvidia.com, NIM API catalog): free trial, $0 while it lasts. See docs/nvidia-llm-gratis.md.
  'deepseek-ai/deepseek-v4.1-flash': { input: 0, output: 0, cached: 0 },
  'moonshotai/kimi-k3': { input: 0, output: 0, cached: 0 },
};

const MOST_EXPENSIVE: Rates = Object.values(RATES_USD_PER_MTOK).reduce((a, r) => (r.output > a.output ? r : a));

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Thinking tokens: billed as output. */
  thoughtTokens: number;
}

export function ratesFor(model: string): { rates: Rates; known: boolean } {
  const rates = RATES_USD_PER_MTOK[model.replace(/^models\//, '')];
  return rates ? { rates, known: true } : { rates: MOST_EXPENSIVE, known: false };
}

/** Estimated cost in USD. `inputTokens` includes the cached ones (as Gemini reports them). */
export function costUsd(model: string, u: Usage): number {
  const { rates } = ratesFor(model);
  const fresh = Math.max(0, u.inputTokens - u.cachedTokens);
  return (fresh * rates.input + u.cachedTokens * rates.cached + (u.outputTokens + u.thoughtTokens) * rates.output) / 1_000_000;
}
