// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { PAGE_HELPER } from '../../src/browser/page-helper.js';

type Sel = { odd: { id: number; name: string; price: number; oddStatus: number }; market: { id: number; typeId: number; name: string; sv?: string }; event: { id: number; name: string }; status?: number };

/**
 * Minimal stand-in for the Altenar WSDK as observed during research:
 *  - state persisted in localStorage under WSDK_playdoit2_*
 *  - set({oddIds}) resolves asynchronously (network), toggleSelections synchronously
 *  - set({betSlipStake:{value,betType,index}}) updates stakes; a bare number is ignored
 *  - betslip header only rendered when there are selections
 */
function installFakeWsdk(opts: { addDelayMs?: number; ignoreAdds?: boolean; catalog?: Record<number, Sel> } = {}) {
  const listeners: Record<string, Array<(d: unknown) => void>> = {};
  const emit = (ev: string, d: unknown) => (listeners[ev] ?? []).forEach((f) => f(d));
  const read = (): Sel[] => JSON.parse(localStorage.getItem('WSDK_playdoit2_betSelections') ?? '{"state":{"selections":[]}}').state.selections;
  const write = (sels: Sel[]) => {
    localStorage.setItem('WSDK_playdoit2_betSelections', JSON.stringify({ state: { selections: sels.map((s) => ({ status: 0, isEnabled: true, ...s })) } }));
    emit('onSelectionCountChange', sels.length);
    render(sels.length);
  };
  const host = document.createElement('div');
  host.id = 'altenar';
  const inner = document.createElement('div');
  host.appendChild(inner);
  document.body.appendChild(host);
  const sr = inner.attachShadow({ mode: 'open' });
  sr.innerHTML = '<div class="EventBox-sc-1-1 abc">event</div><div class="BetCards-sc-7-1"><input class="StakeInput-sc-7-2" value="99"><button class="PlaceBetButton-sc-7-3">Apostar</button></div><div id="slip"></div>';
  let open = false;
  const render = (n: number) => {
    const slip = sr.getElementById('slip')!;
    if (!n) { slip.innerHTML = ''; return; }
    if (!open) {
      // collapsed floating bar: no BetSlipContainer, no data-open (as observed on the real site)
      slip.innerHTML = '<div class="BetSlipHeaderContainer-sc-9-1 x">BOLETO<span class="BetSlipSelectionCount-sc-9-2">' + n + '</span><span class="BetSlipHeaderTotalOdds-sc-9-5">+100</span></div>';
      (slip.querySelector('[class*="BetSlipHeaderContainer"]') as HTMLElement).addEventListener('click', () => { open = true; setTimeout(() => render(n), 20); });
    } else {
      slip.innerHTML = '<div class="BetSlipContainer-sc-9-0 y"><div class="BetSlipHeaderContainer-sc-9-1 x" data-open="true">BOLETO<span class="BetSlipSelectionCount-sc-9-2">' + n + '</span></div><input class="StakeInput-sc-9-4" placeholder="Coloca apuesta" type="tel" value=""><button class="PlaceBetButton-sc-9-3">Inicia sesión para realizar apuestas</button></div>';
    }
  };
  (window as any).altenarWSDK = {
    subscribe: (ev: string, f: (d: unknown) => void) => { (listeners[ev] ??= []).push(f); return () => {}; },
    toggleSelections: ({ selections }: { selections: Sel | Sel[] }) => {
      if (opts.ignoreAdds) return;
      const arr = Array.isArray(selections) ? selections : [selections];
      const cur = read();
      for (const s of arr) {
        const i = cur.findIndex((c) => c.odd.id === s.odd.id);
        if (i >= 0) cur.splice(i, 1); else cur.push(s);
      }
      write(cur);
    },
    set: (p: any) => {
      if (p.clearBetSlip && !p.oddIds?.length) write([]);
      if (p.oddIds?.length && !opts.ignoreAdds) {
        setTimeout(() => {
          const cur = p.clearBetSlip ? [] : read();
          write([...cur, ...p.oddIds.map((id: number) => opts.catalog![id]!)]);
        }, opts.addDelayMs ?? 30);
      }
      if (p.betSlipStake && typeof p.betSlipStake === 'object') {
        localStorage.setItem('WSDK_playdoit2_betStakes.single', JSON.stringify({ state: { stakes: [{ value: p.betSlipStake.value }] } }));
      }
    },
    resumeActivity: () => {},
  };
}

const sel = (id: number, name = 'Monterrey'): Sel => ({ odd: { id, name, price: 2, oddStatus: 0 }, market: { id: 1, typeId: 1, name: 'Resultado Final (Tiempo Regular)' }, event: { id: 5, name: 'Atlante FC vs. Monterrey' } });

async function boot(o: Parameters<typeof installFakeWsdk>[0] = {}) {
  document.body.innerHTML = '';
  localStorage.clear();
  delete (window as any).__qb;
  installFakeWsdk(o);
  // eslint-disable-next-line no-new-func
  new Function(PAGE_HELPER)();
  await new Promise((r) => setTimeout(r, 30)); // let the helper hook the SDK
  return (window as any).__qb;
}

describe('in-page helper (window.__qb)', () => {
  beforeEach(() => {
    (globalThis as any).requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
  });

  it('reports readiness and hooks SDK events', async () => {
    const qb = await boot();
    const r = qb.ready();
    expect(r).toMatchObject({ wsdk: true, shadow: true, content: true, hooked: true });
  });

  it('prepare(toggle) clears, adds, sets stake, expands and reads back', async () => {
    const qb = await boot();
    (window as any).altenarWSDK.toggleSelections({ selections: sel(1, 'Atlante FC') }); // leftover selection
    const res = await qb.prepare({ selections: [sel(10)], stake: 150, expand: true, clear: true, timeoutMs: 1000 });
    expect(res.ok).toBe(true);
    expect(res.steps.map((s: { name: string }) => s.name)).toEqual(['clear', 'add.toggle', 'stake', 'expand', 'read']);
    expect(res.state.selections.map((s: { oddId: number }) => s.oddId)).toEqual([10]);
    expect(res.state.stakes).toEqual([150]);
    expect(res.state.expanded).toBe(true);
    expect(res.state.placeButtonText).toBe('Inicia sesión para realizar apuestas');
    expect(res.state.count).toBe(1);
  });

  it('prepare(set oddIds) waits for the asynchronous add', async () => {
    const qb = await boot({ addDelayMs: 60, catalog: { 20: sel(20) } });
    const res = await qb.prepare({ oddIds: [20], stake: 10, expand: false, clear: true, timeoutMs: 1000 });
    expect(res.ok).toBe(true);
    expect(res.state.selections[0].oddId).toBe(20);
    const add = res.steps.find((s: { name: string }) => s.name === 'add.setOddIds');
    expect(add.ms).toBeGreaterThanOrEqual(50);
  });

  it('times out with a typed error when the SDK ignores the add', async () => {
    const qb = await boot({ ignoreAdds: true });
    const res = await qb.prepare({ selections: [sel(30)], expand: false, clear: true, timeoutMs: 120 });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('ADD_TIMEOUT');
    expect(res.state.selections).toEqual([]);
  });

  it('reports a missing SDK instead of throwing', async () => {
    const qb = await boot();
    delete (window as any).altenarWSDK;
    const res = await qb.prepare({ selections: [sel(1)], expand: false, clear: true, timeoutMs: 100 });
    expect(res).toMatchObject({ ok: false, error: 'WSDK_MISSING' });
  });

  it('probe() detects the Cloudflare block page and challenges', async () => {
    const qb = await boot();
    expect(qb.probe()).toMatchObject({ blocked: false, challenge: false });
    document.title = 'Acceso bloqueado';
    expect(qb.probe().blocked).toBe(true);
    document.title = 'Just a moment...';
    expect(qb.probe().challenge).toBe(true);
  });

  it('qb.place aborts BEFORE clicking when the cupón does not match what was approved', async () => {
    const qb = await boot({ addDelayMs: 60, catalog: { 20: sel(20) } });
    await qb.prepare({ oddIds: [20], stake: 10, expand: true, clear: true, timeoutMs: 1000 });
    expect(await qb.place({ oddIds: [999], stake: 10, parlay: false, timeoutMs: 100 })).toMatchObject({ outcome: 'mismatch' });
    expect(await qb.place({ oddIds: [20], stake: 999, parlay: false, timeoutMs: 100 })).toMatchObject({ outcome: 'mismatch' });
    expect(qb.readSlip().placed).toBe(0); // never clicked: counters.placed only moves from a real onBetPlacement
  });

  it('qb.place aborts BEFORE clicking when a selection is suspended or disabled', async () => {
    const qb = await boot({ addDelayMs: 60, catalog: { 20: sel(20) } });
    await qb.prepare({ oddIds: [20], stake: 10, expand: true, clear: true, timeoutMs: 1000 });
    const key = Object.keys(localStorage).find((k) => k.endsWith('_betSelections'))!;
    const j = JSON.parse(localStorage.getItem(key)!);
    j.state.selections[0].odd.oddStatus = 3; // suspended
    localStorage.setItem(key, JSON.stringify(j));
    expect(await qb.place({ oddIds: [20], stake: 10, parlay: false, timeoutMs: 100 })).toMatchObject({ outcome: 'suspended' });
    expect(qb.readSlip().placed).toBe(0);
  });

  it('qb.place reports not_logged_in from the real button text and never clicks it', async () => {
    const qb = await boot({ addDelayMs: 60, catalog: { 20: sel(20) } });
    await qb.prepare({ oddIds: [20], stake: 10, expand: true, clear: true, timeoutMs: 1000 });
    // the fake slip's button reads "Inicia sesión para realizar apuestas" until logged in (see installFakeWsdk)
    expect(await qb.place({ oddIds: [20], stake: 10, parlay: false, timeoutMs: 100 })).toMatchObject({ outcome: 'not_logged_in' });
    expect(qb.readSlip().placed).toBe(0);
  });
});
