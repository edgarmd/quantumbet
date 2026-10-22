import { OddStatus, SelectionStatus } from '../altenar/enums.js';
import { EngineError } from '../engine/errors.js';
import { evaluatePrice, type PricePolicy } from '../engine/price-policy.js';
import type { Warning } from '../model/result.js';
import type { SlipState } from './driver.js';
import { americanTextToDecimal, combinedPrice } from '../engine/parlay.js';

export interface ExpectedLeg {
  oddId: number;
  marketTypeId: number;
  /** Expected market "sv" when the snapshot provided one (totals/handicaps). */
  sv?: string;
  tipPrice?: number;
  eventId?: number;
  /** Leg index in the bet (0-based). */
  index?: number;
}

export interface ExpectedSlip {
  /** Single-selection shorthand (v1). Ignored when `legs` is given. */
  oddId?: number;
  marketTypeId?: number;
  sv?: string;
  tipPrice?: number;
  legs?: ExpectedLeg[];
  /** 0 singles · 1 parlay. Default: 1 when several legs, else 0. */
  betType?: 0 | 1;
  stake?: number;
  pricePolicy: PricePolicy;
  requireLogin?: boolean;
  requireExpanded?: boolean;
  /** «Crear apuesta» blocks the slip must hold (legs of one match each, at the quoted price). */
  betBuilders?: Array<{ eventId: number; legs: number; price: number }>;
  /** The whole ticket's price when it has «Crear apuesta» blocks (block prices × other legs). */
  combinedPrice?: number;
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
  const legs: ExpectedLeg[] = exp.legs ?? [{ oddId: exp.oddId!, marketTypeId: exp.marketTypeId!, sv: exp.sv, tipPrice: exp.tipPrice, index: 0 }];
  const parlay = (exp.betType ?? (legs.length > 1 ? 1 : 0)) === 1;
  const tag = (l: ExpectedLeg) => (legs.length > 1 ? `leg ${(l.index ?? 0) + 1}: ` : '');

  if (!state.selections.length) {
    errors.push(new EngineError('BETSLIP_EMPTY', 'betslip has no selections after preparing', { stage }));
    return { ok: false, errors, warnings };
  }
  const want = new Set(legs.map((l) => l.oddId));
  const missing = legs.filter((l) => !state.selections.some((s) => s.oddId === l.oddId));
  const extra = state.selections.filter((s) => !want.has(s.oddId));
  if (missing.length) {
    for (const l of missing) errors.push(new EngineError('WRONG_SELECTION', `${tag(l)}expected odd ${l.oddId}, betslip has ${state.selections.map((s) => s.oddId).join(',')}`, { stage, leg: legs.length > 1 ? l.index : undefined, details: state.selections }));
    return { ok: false, errors, warnings };
  }
  if (extra.length) {
    errors.push(new EngineError('WRONG_SELECTION', `betslip has ${state.selections.length} selections, expected ${legs.length}`, { stage, details: state.selections.map((s) => s.oddId) }));
  }

  for (const l of legs) {
    const sel = state.selections.find((s) => s.oddId === l.oddId)!;
    const leg = legs.length > 1 ? l.index : undefined;
    if (sel.marketTypeId !== l.marketTypeId) errors.push(new EngineError('WRONG_SELECTION', `${tag(l)}market type ${sel.marketTypeId} ≠ expected ${l.marketTypeId}`, { stage, leg }));
    if (l.sv !== undefined && sel.sv !== null && !sameSv(sel.sv, l.sv)) errors.push(new EngineError('WRONG_SELECTION', `${tag(l)}line ${sel.sv} ≠ expected ${l.sv}`, { stage, leg }));
    if (sel.status === SelectionStatus.Suspended || sel.oddStatus === OddStatus.Suspended || sel.oddStatus === OddStatus.Disabled) {
      errors.push(new EngineError('SELECTION_SUSPENDED', `${tag(l)}selection ${sel.name} is suspended`, { stage, retryable: true, leg }));
    } else if (sel.oddStatus === OddStatus.Deleted || sel.oddStatus === OddStatus.Win || sel.oddStatus === OddStatus.Lost) {
      errors.push(new EngineError('EVENT_NOT_OPEN', `${tag(l)}selection ${sel.name} no longer open (status ${sel.oddStatus})`, { stage, leg }));
    } else if (sel.status === SelectionStatus.Incompatible) {
      errors.push(new EngineError(parlay ? 'PARLAY_INCOMPATIBLE' : 'BETSLIP_MESSAGE', `${tag(l)}selection ${sel.name} incompatible`, { stage, leg }));
    }
    const price = evaluatePrice(sel.price, l.tipPrice, exp.pricePolicy);
    if (!price.accept) errors.push(new EngineError('ODDS_CHANGED', `${tag(l)}${price.reason}`, { stage, retryable: true, leg, details: { current: sel.price, tip: l.tipPrice, deltaPct: price.deltaPct } }));
    else if (price.changed) warnings.push({ code: 'ODDS_CHANGED', message: `${tag(l)}${price.reason}`, ...(leg !== undefined ? { leg } : {}) });
  }

  if (parlay) {
    // the SDK only offers the Parlay tab when every selection combines; otherwise it silently stays on System
    if (state.betType !== 1) {
      const byEvent = new Map<number, number[]>();
      for (const l of legs) if (l.eventId !== undefined) byEvent.set(l.eventId, [...(byEvent.get(l.eventId) ?? []), l.index ?? 0]);
      const culprits = [...byEvent.values()].filter((g) => g.length > 1).flat();
      const msg = `betslip is not in parlay mode (betType ${state.betType})${culprits.length ? `: legs ${culprits.map((i) => i + 1).join(', ')} cannot be combined` : ': the selections cannot be combined'}`;
      if (!culprits.length) errors.push(new EngineError('PARLAY_INCOMPATIBLE', msg, { stage, retryable: false, details: { betType: state.betType, totals: state.totals } }));
      for (const leg of culprits) errors.push(new EngineError('PARLAY_INCOMPATIBLE', msg, { stage, retryable: false, leg, details: { betType: state.betType, legs: culprits, totals: state.totals } }));
    }
    if (state.betType === 1 && state.totals?.odds) {
      const shown = americanTextToDecimal(state.totals.odds);
      // with «Crear apuesta» blocks the ticket price is block prices × other legs, not the product of every leg
      const expected = exp.combinedPrice ?? combinedPrice(state.selections.map((s) => s.price));
      if (shown !== undefined && Math.abs(shown - expected) / expected > 0.01) {
        warnings.push({ code: 'COMBINED_ODDS_MISMATCH', message: `betslip shows ${state.totals.odds}, product of prices is ${expected.toFixed(3)}` });
      }
    }
  }

  for (const want of exp.betBuilders ?? []) {
    const g = (state.betBuilders ?? []).find((x) => x.eventId === want.eventId);
    if (!g || g.legs !== want.legs) errors.push(new EngineError('PARLAY_INCOMPATIBLE', `Playdoit no armó el «Crear apuesta» (${g ? `${g.legs} de ${want.legs} piernas` : 'quedaron como selecciones sueltas'})`, { stage, retryable: false, details: { betType: state.betType, betBuilders: state.betBuilders } }));
    else if (g.isVoid) errors.push(new EngineError('PARLAY_INCOMPATIBLE', 'Playdoit marcó el «Crear apuesta» como no válido', { stage, retryable: false }));
    else if (Math.abs(g.price - want.price) / want.price > 0.03) warnings.push({ code: 'ODDS_CHANGED', message: `«Crear apuesta»: el cupón muestra ${g.price}, se cotizó ${want.price}` });
  }

  if (exp.stake !== undefined) {
    const v = parlay ? state.multipleStake : state.stakes[0];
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
    else if (c === 'not_combinable') errors.push(new EngineError(parlay ? 'PARLAY_INCOMPATIBLE' : 'BETSLIP_MESSAGE', m, { stage, retryable: false, details: { class: c } }));
    else if (c === 'min_stake' || c === 'max_stake' || c === 'unavailable' || c === 'balance') errors.push(new EngineError('BETSLIP_MESSAGE', m, { stage, details: { class: c } }));
    else warnings.push({ code: 'BETSLIP_MESSAGE', message: m });
  }

  return { ok: errors.length === 0, errors, warnings };
}
