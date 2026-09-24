import { OddStatus, SelectionStatus } from '../altenar/enums.js';
import { EngineError } from '../engine/errors.js';
import { evaluatePrice, type PricePolicy } from '../engine/price-policy.js';
import type { Warning } from '../model/result.js';
import type { SlipState } from './driver.js';

export interface ExpectedSlip {
  oddId: number;
  marketTypeId: number;
  /** Expected market "sv" when the snapshot provided one (totals/handicaps). */
  sv?: string;
  stake?: number;
  tipPrice?: number;
  pricePolicy: PricePolicy;
  requireLogin?: boolean;
  requireExpanded?: boolean;
}

export interface SlipValidation {
  ok: boolean;
  errors: EngineError[];
  warnings: Warning[];
}

export type MessageClass = 'odds_changed' | 'suspended' | 'min_stake' | 'max_stake' | 'not_logged_in' | 'not_combinable' | 'unavailable' | 'balance' | 'service' | 'other';

/** Classify a betslip message (Spanish texts from the SDK translations, plus English fallbacks). */
export function classifyMessage(text: string): MessageClass {
  const t = text.toLowerCase();
  if (/momios?.*cambi|cuotas? .*cambiad|probabilidades han cambiado|aceptar cambios|odds (have )?changed/.test(t)) return 'odds_changed';
  if (/suspendid|suspended/.test(t)) return 'suspended';
  if (/m[ií]nim|minimum/.test(t)) return 'min_stake';
  if (/m[aá]xim|maximum|l[ií]mite/.test(t)) return 'max_stake';
  if (/inici[ae] sesi[oó]n|log ?in|loguear/.test(t)) return 'not_logged_in';
  if (/no se pueden combinar|cannot be combined/.test(t)) return 'not_combinable';
  if (/no est[aá]n actualmente disponibles|not available/.test(t)) return 'unavailable';
  if (/saldo|balance/.test(t)) return 'balance';
  if (/servicio no disponible|error interno|error desconocido|service unavailable/.test(t)) return 'service';
  return 'other';
}

/** Market "special values" may be composite ("7.5|1", "1|12.5"): equal if raw strings or all numeric parts match. */
export function sameSv(a: string, b: string): boolean {
  if (String(a) === String(b)) return true;
  const pa = String(a).split('|').map(Number);
  const pb = String(b).split('|').map(Number);
  return pa.length === pb.length && pa.every((x, i) => !Number.isNaN(x) && Math.abs(x - pb[i]!) < 1e-9);
}

/** Validate the real betslip state against what the engine intended to prepare. Pure function. */
export function validateSlip(state: SlipState, exp: ExpectedSlip): SlipValidation {
  const errors: EngineError[] = [];
  const warnings: Warning[] = [];
  const stage = 'betslip.validate';

  if (!state.selections.length) {
    errors.push(new EngineError('BETSLIP_EMPTY', 'betslip has no selections after preparing', { stage }));
    return { ok: false, errors, warnings };
  }
  const sel = state.selections.find((s) => s.oddId === exp.oddId);
  if (!sel) {
    errors.push(new EngineError('WRONG_SELECTION', `expected odd ${exp.oddId}, betslip has ${state.selections.map((s) => s.oddId).join(',')}`, { stage, details: state.selections }));
    return { ok: false, errors, warnings };
  }
  if (state.selections.length > 1) {
    errors.push(new EngineError('WRONG_SELECTION', `betslip has ${state.selections.length} selections, expected 1`, { stage, details: state.selections.map((s) => s.oddId) }));
  }
  if (sel.marketTypeId !== exp.marketTypeId) {
    errors.push(new EngineError('WRONG_SELECTION', `market type ${sel.marketTypeId} ≠ expected ${exp.marketTypeId}`, { stage }));
  }
  if (exp.sv !== undefined && sel.sv !== null && !sameSv(sel.sv, exp.sv)) {
    errors.push(new EngineError('WRONG_SELECTION', `line ${sel.sv} ≠ expected ${exp.sv}`, { stage }));
  }
  if (sel.status === SelectionStatus.Suspended || sel.oddStatus === OddStatus.Suspended || sel.oddStatus === OddStatus.Disabled) {
    errors.push(new EngineError('SELECTION_SUSPENDED', `selection ${sel.name} is suspended`, { stage, retryable: true }));
  } else if (sel.oddStatus === OddStatus.Deleted || sel.oddStatus === OddStatus.Win || sel.oddStatus === OddStatus.Lost) {
    errors.push(new EngineError('EVENT_NOT_OPEN', `selection ${sel.name} no longer open (status ${sel.oddStatus})`, { stage }));
  } else if (sel.status === SelectionStatus.Incompatible) {
    errors.push(new EngineError('BETSLIP_MESSAGE', `selection ${sel.name} incompatible`, { stage }));
  }

  const price = evaluatePrice(sel.price, exp.tipPrice, exp.pricePolicy);
  if (!price.accept) errors.push(new EngineError('ODDS_CHANGED', price.reason, { stage, retryable: true, details: { current: sel.price, tip: exp.tipPrice, deltaPct: price.deltaPct } }));
  else if (price.changed) warnings.push({ code: 'ODDS_CHANGED', message: price.reason });

  if (exp.stake !== undefined) {
    const v = state.stakes[0];
    if (v === null || v === undefined || Math.abs(v - exp.stake) > 1e-6) {
      errors.push(new EngineError('STAKE_NOT_SET', `stake is ${v ?? 'empty'}, expected ${exp.stake}`, { stage }));
    } else if (state.expanded && state.inputValue !== null && Math.abs(Number(state.inputValue.replace(/[^0-9.]/g, '')) - exp.stake) > 1e-6) {
      warnings.push({ code: 'STAKE_INPUT_MISMATCH', message: `stake input shows "${state.inputValue}"` });
    }
  }

  if (exp.requireExpanded && !state.expanded) warnings.push({ code: 'BETSLIP_COLLAPSED', message: 'betslip is collapsed' });

  const notLogged = (state.placeButtonText && /inici[ae] sesi[oó]n/i.test(state.placeButtonText)) || state.messages.some((m) => classifyMessage(m) === 'not_logged_in');
  if (notLogged) {
    if (exp.requireLogin) errors.push(new EngineError('NOT_LOGGED_IN', 'Playdoit session not active', { stage, retryable: false }));
    else warnings.push({ code: 'NOT_LOGGED_IN', message: 'betslip prepared but Playdoit session is not active' });
  }

  for (const m of state.messages) {
    const c = classifyMessage(m);
    if (c === 'not_logged_in') continue;
    if (c === 'odds_changed') warnings.push({ code: 'ODDS_CHANGED', message: m });
    else if (c === 'suspended') errors.push(new EngineError('SELECTION_SUSPENDED', m, { stage, retryable: true }));
    else if (c === 'min_stake' || c === 'max_stake' || c === 'not_combinable' || c === 'unavailable' || c === 'balance') errors.push(new EngineError('BETSLIP_MESSAGE', m, { stage, details: { class: c } }));
    else warnings.push({ code: 'BETSLIP_MESSAGE', message: m });
  }

  return { ok: errors.length === 0, errors, warnings };
}
