/**
 * Result lookup over Qwen with the provider's built-in web search (`enable_search`, DashScope). Billing of that
 * search is NOT verified, so it only runs when QWEN_SEARCH=1. Same prompt and parser as the other lookups.
 */
import type { AppConfig } from '../config/app-config.js';
import type { BudgetGuard } from '../interpret/budget.js';
import { chatCompletion, type QwenOptions } from '../interpret/qwen.js';
import type { LookupFn, VerdictRow, VerifyItem } from './results.js';
import { LOOKUP_SYSTEM, lookupPrompt, parseVerdicts } from './web-lookup.js';

export function buildQwenLookup(cfg: AppConfig['llm'], guard?: BudgetGuard, opts: QwenOptions = {}): LookupFn {
  return async (items: VerifyItem[]): Promise<VerdictRow[]> => {
    guard?.assertAvailable();
    const res = await chatCompletion(cfg, {
      temperature: 0,
      enable_search: true,
      messages: [{ role: 'system', content: LOOKUP_SYSTEM }, { role: 'user', content: lookupPrompt(items) }],
    }, { ...opts, timeoutMs: Math.max(cfg.timeoutMs, 120_000) });
    guard?.record(cfg.qwenModel, 'results', res.usage);
    return parseVerdicts(res.text);
  };
}
