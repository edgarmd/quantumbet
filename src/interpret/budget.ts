/**
 * Monthly LLM budget in pesos. `assertAvailable()` runs BEFORE each call and refuses once the month's
 * estimated spend reached the cap; `record()` runs AFTER each call, stores the usage and raises a
 * one-time alert at 80% and at 100% of the cap (never one per message). Budget 0 = unlimited.
 * There is deliberately NO silent switch to another provider: the user's other credits stay untouched.
 */
import type { LlmUsageStore } from '../store/llm-usage.js';
import { InterpretationError } from './errors.js';
import { costUsd, ratesFor, type Usage } from './pricing.js';

export interface BudgetConfig {
  provider: string;
  budgetMxn: number;
  usdMxn: number;
  /** Capa gratuita (p. ej. Gemini de AI Studio sin facturación): se registran los tokens, el costo es $0. */
  free?: boolean;
}

export class BudgetGuard {
  constructor(
    private readonly usage: LlmUsageStore,
    private readonly cfg: BudgetConfig,
    private readonly alert: (message: string) => void = () => {},
  ) {}

  spentMxn(): number {
    return this.usage.monthSpentMxn();
  }

  assertAvailable(): void {
    if (this.cfg.budgetMxn <= 0) return;
    const spent = this.spentMxn();
    if (spent >= this.cfg.budgetMxn) throw new InterpretationError(`monthly LLM budget reached (${spent.toFixed(2)} of ${this.cfg.budgetMxn} MXN)`, 'budget');
  }

  /** Records one call and returns its estimated cost in MXN. */
  record(model: string, kind: string, u: Usage, searches = 0): number {
    const usd = this.cfg.free ? 0 : costUsd(model, u);
    const mxn = usd * this.cfg.usdMxn;
    this.usage.record({ provider: this.cfg.provider, model, kind, inputTokens: u.inputTokens, outputTokens: u.outputTokens, cachedTokens: u.cachedTokens, thoughtTokens: u.thoughtTokens, searches, costUsd: usd, costMxn: mxn });
    this.checkThresholds(model);
    return mxn;
  }

  private checkThresholds(model: string): void {
    const cap = this.cfg.budgetMxn;
    if (cap <= 0) return;
    const month = this.usage.monthOf();
    const spent = this.spentMxn();
    const note = ratesFor(model).known ? '' : ' (modelo sin tarifa conocida: costo sobrestimado)';
    if (spent >= cap && this.usage.claimFlag(`llm_budget_100_${month}`)) {
      this.alert(`⛔ Presupuesto del intérprete agotado: ${spent.toFixed(2)} de ${cap} MXN este mes${note}. No se interpretarán más mensajes hasta el próximo mes o hasta subir QB_LLM_BUDGET_MXN.`);
    } else if (spent >= cap * 0.8 && this.usage.claimFlag(`llm_budget_80_${month}`)) {
      this.alert(`⚠️ Presupuesto del intérprete al ${Math.round((100 * spent) / cap)}%: ${spent.toFixed(2)} de ${cap} MXN este mes${note}.`);
    }
  }
}
