import { describe, expect, it } from 'vitest';
import type { AListResponse } from '../../src/altenar/types.js';
import { classifyMessage, validateSlip, type ExpectedSlip } from '../../src/betslip/betslip-validator.js';
import type { SlipState } from '../../src/betslip/driver.js';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { fixture } from '../helpers/fixtures.js';

describe('selection builder', () => {
  it('builds the same object shape the WSDK persists in localStorage', () => {
    const payload = fixture<AListResponse>('events-by-odds');
    const snap = buildSnapshot(payload, 4531684142);
    expect(snap.odd.name).toBe('Atlante FC');
    expect(snap.market.typeId).toBe(1);
    expect(snap.event.id).toBe(17641964);
    // Recorded from the real betslip (flow research): keys of a persisted selection
    const ls = fixture<Record<string, string>>('betslip-localstorage-2sel');
    const persisted = JSON.parse(ls.WSDK_playdoit2_betSelections!).state.selections[0];
    for (const k of ['odd', 'event', 'market', 'sport', 'category', 'competitors', 'championship', 'widgetInfo']) {
      expect(snap.selection).toHaveProperty(k);
      expect(persisted).toHaveProperty(k);
    }
    expect(Object.keys(snap.selection.odd)).toEqual(expect.arrayContaining(['id', 'typeId', 'price', 'oddStatus', 'name']));
    expect(snap.selection.widgetInfo.widget).toBe(persisted.widgetInfo.widget);
  });

  it('fails with typed errors when the snapshot lacks the odd', () => {
    const payload = fixture<AListResponse>('events-by-odds');
    expect(() => buildSnapshot(payload, 1)).toThrow(/not returned/);
    expect(() => buildSnapshot({ ...payload, champs: [] }, 4531684142)).toThrow(/sport\/championship/);
  });
});

const baseState = (over: Partial<SlipState> = {}): SlipState => ({
  selections: [{ oddId: 10, name: 'Monterrey', price: 2, oddStatus: 0, status: 0, isEnabled: true, marketId: 1, marketTypeId: 1, market: 'Resultado Final', sv: null, eventId: 5, event: 'Atlante FC vs. Monterrey' }],
  stakes: [200],
  betType: 0,
  expanded: true,
  headerText: 'BOLETO1',
  messages: [],
  placeButtonText: 'Realizar apuesta',
  inputValue: '200',
  count: 1,
  shown: [],
  ...over,
});
const exp = (over: Partial<ExpectedSlip> = {}): ExpectedSlip => ({ oddId: 10, marketTypeId: 1, stake: 200, tipPrice: 2, pricePolicy: { mode: 'any' }, ...over });

describe('betslip validator', () => {
  it('accepts a correctly prepared slip', () => {
    const v = validateSlip(baseState(), exp());
    expect(v.ok).toBe(true);
    expect(v.errors).toHaveLength(0);
  });

  it('detects empty slip, wrong selection and extra selections', () => {
    expect(validateSlip(baseState({ selections: [] }), exp()).errors[0]!.code).toBe('BETSLIP_EMPTY');
    expect(validateSlip(baseState(), exp({ oddId: 11 })).errors[0]!.code).toBe('WRONG_SELECTION');
    const two = baseState();
    two.selections.push({ ...two.selections[0]!, oddId: 12 });
    expect(validateSlip(two, exp()).errors.map((e) => e.code)).toContain('WRONG_SELECTION');
  });

  it('detects wrong market type and wrong line', () => {
    expect(validateSlip(baseState(), exp({ marketTypeId: 18 })).errors[0]!.code).toBe('WRONG_SELECTION');
    const s = baseState();
    s.selections[0]!.sv = '3.5';
    expect(validateSlip(s, exp({ sv: '2.5' })).errors[0]!.message).toMatch(/line/);
  });

  it('compares composite market lines ("7.5|1", "1|12.5")', () => {
    const s = baseState();
    s.selections[0]!.sv = '7.5|1';
    expect(validateSlip(s, exp({ sv: '7.5|1' })).ok).toBe(true);
    expect(validateSlip(s, exp({ sv: '7.50|1' })).ok).toBe(true);
    expect(validateSlip(s, exp({ sv: '8.5|1' })).errors[0]!.code).toBe('WRONG_SELECTION');
  });

  it('does not crash on invalid prices', () => {
    const s = baseState();
    s.selections[0]!.price = 1;
    const v = validateSlip(s, exp());
    expect(v.errors[0]!.code).toBe('ODDS_CHANGED');
  });

  it('detects suspended / closed selections', () => {
    const s = baseState();
    s.selections[0]!.status = 1;
    expect(validateSlip(s, exp()).errors[0]!.code).toBe('SELECTION_SUSPENDED');
    const c = baseState();
    c.selections[0]!.oddStatus = 7;
    expect(validateSlip(c, exp()).errors[0]!.code).toBe('SELECTION_SUSPENDED');
    const d = baseState();
    d.selections[0]!.oddStatus = 4;
    expect(validateSlip(d, exp()).errors[0]!.code).toBe('EVENT_NOT_OPEN');
  });

  it('applies the price policy to odds changes', () => {
    const moved = baseState();
    moved.selections[0]!.price = 1.8;
    const any = validateSlip(moved, exp());
    expect(any.ok).toBe(true);
    expect(any.warnings.map((w) => w.code)).toContain('ODDS_CHANGED');
    const strict = validateSlip(moved, exp({ pricePolicy: { mode: 'max_drop_pct', value: 5 } }));
    expect(strict.errors[0]!.code).toBe('ODDS_CHANGED');
    const min = validateSlip(moved, exp({ pricePolicy: { mode: 'min_decimal', value: 1.85 } }));
    expect(min.errors[0]!.code).toBe('ODDS_CHANGED');
    const better = baseState();
    better.selections[0]!.price = 2.3;
    expect(validateSlip(better, exp({ pricePolicy: { mode: 'max_drop_pct', value: 0 } })).ok).toBe(true);
  });

  it('detects stake not applied', () => {
    expect(validateSlip(baseState({ stakes: [10] }), exp()).errors[0]!.code).toBe('STAKE_NOT_SET');
    expect(validateSlip(baseState({ stakes: [] }), exp()).errors[0]!.code).toBe('STAKE_NOT_SET');
  });

  it('classifies betslip messages and login state', () => {
    expect(classifyMessage('Apuesta mínima total es 0.50')).toBe('min_stake');
    expect(classifyMessage('Los momios cambiaron')).toBe('odds_changed');
    expect(classifyMessage('Suspendido')).toBe('suspended');
    expect(classifyMessage('Tus selecciones no están actualmente disponibles')).toBe('unavailable');
    expect(classifyMessage('Inicia sesión para realizar apuestas')).toBe('not_logged_in');
    const minStake = validateSlip(baseState({ messages: ['Apuesta mínima total es 0.50'] }), exp());
    expect(minStake.errors[0]!.code).toBe('BETSLIP_MESSAGE');
    const logged = validateSlip(baseState({ placeButtonText: 'Inicia sesión para realizar apuestas' }), exp());
    expect(logged.ok).toBe(true);
    expect(logged.warnings.map((w) => w.code)).toContain('NOT_LOGGED_IN');
    const required = validateSlip(baseState({ placeButtonText: 'Inicia sesión para realizar apuestas' }), exp({ requireLogin: true }));
    expect(required.errors[0]!.code).toBe('NOT_LOGGED_IN');
  });
});

describe('betslip validator — Playdoit «Crear apuesta» (2026-10-22)', () => {
  const leg = (oddId: number, marketTypeId: number, price: number) => ({ oddId, name: `o${oddId}`, price, oddStatus: 0, status: 0, isEnabled: true, marketId: oddId * 10, marketTypeId, market: 'm', sv: null, eventId: 17829690, event: 'Flamengo vs. Estudiantes LP' });
  const legs = [leg(1, 10, 1.05), leg(2, 16, 1.87), leg(3, 18, 2)];
  const expected = (over: Partial<ExpectedSlip> = {}): ExpectedSlip => ({ legs: legs.map((l, i) => ({ oddId: l.oddId, marketTypeId: l.marketTypeId, index: i, eventId: 17829690 })), betType: 0, stake: 20, pricePolicy: { mode: 'any' }, betBuilders: [{ eventId: 17829690, legs: 3, price: 6.6667 }], ...over });
  it('three legs of one match in ONE ticket at the quoted price are fine', () => {
    const v = validateSlip(baseState({ selections: legs, stakes: [20], betType: 0, betBuilders: [{ price: 6.6667, eventId: 17829690, legs: 3, isVoid: false }] }), expected());
    expect(v.errors).toEqual([]);
  });
  it('loose selections (no ticket) or a void ticket are not a bet builder', () => {
    expect(validateSlip(baseState({ selections: legs, stakes: [20], betType: 2, betBuilders: [] }), expected()).errors.map((e) => e.code)).toContain('PARLAY_INCOMPATIBLE');
    expect(validateSlip(baseState({ selections: legs, stakes: [20], betType: 0, betBuilders: [{ price: 6.6, eventId: 17829690, legs: 3, isVoid: true }] }), expected()).errors[0]!.message).toMatch(/no válido/);
  });
  it('a «Crear apuesta» block plus a leg of another match is a parlay priced block × leg (no false mismatch warning)', () => {
    const other = { ...leg(4, 1, 2.9), eventId: 99, event: 'Fluminense (F) vs. Flamengo RJ (F)' };
    const st = baseState({ selections: [...legs.slice(0, 2), other], stakes: [], multipleStake: 20, betType: 1, totals: { odds: '+3090' }, betBuilders: [{ price: 11, eventId: 17829690, legs: 2, isVoid: false }] });
    const v = validateSlip(st, { legs: [...legs.slice(0, 2), other].map((l, i) => ({ oddId: l.oddId, marketTypeId: l.marketTypeId, index: i, eventId: l.eventId })), betType: 1, stake: 20, pricePolicy: { mode: 'any' }, betBuilders: [{ eventId: 17829690, legs: 2, price: 11 }], combinedPrice: 31.9 });
    expect(v.errors).toEqual([]);
    expect(v.warnings.map((w) => w.code)).not.toContain('COMBINED_ODDS_MISMATCH');
  });

  it('a moved combo price is only a warning', () => {
    const v = validateSlip(baseState({ selections: legs, stakes: [20], betType: 0, betBuilders: [{ price: 6.1, eventId: 17829690, legs: 3, isVoid: false }] }), expected());
    expect(v.ok).toBe(true);
    expect(v.warnings.map((w) => w.code)).toContain('ODDS_CHANGED');
  });
});
