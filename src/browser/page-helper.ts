/**
 * In-page helper injected with context.addInitScript (runs before Playdoit's own scripts on every
 * navigation). Exposes window.__qb with:
 *   - WSDK event hooks (selection count, session, connection, activity)
 *   - readSlip(): betslip state from localStorage + shadow DOM
 *   - prepare(opts): clear → add (toggleSelections | set({oddIds})) → stake → expand → read,
 *     with per-step timings, all inside ONE page.evaluate round-trip
 *   - probe(): Cloudflare block/challenge, widget error, modals
 *
 * Kept as a plain JS string on purpose: serializing a TS function with fn.toString() under
 * tsx/esbuild can inject helpers (e.g. __name) that do not exist in the page.
 * It never touches the place-bet button.
 */
export const PAGE_HELPER = String.raw`
(() => {
  if (window.__qb) return;
  const qb = {
    v: 1,
    hooked: false,
    counters: { placed: 0, selectionCount: null, lastCountAt: 0, sportsbookReady: false, signIn: 0, signOut: 0, tokenExpired: 0, connectionError: 0, activity: 'active', oddsChanged: 0 },
    events: [],
  };
  const summarize = (d) => { try { const s = JSON.stringify(d); return s && s.length > 300 ? s.slice(0, 300) : s; } catch (e) { return null; } };
  const push = (ev, d) => { qb.events.push({ t: Date.now(), ev, d: summarize(d) }); if (qb.events.length > 200) qb.events.shift(); };
  const hook = () => {
    const W = window.altenarWSDK;
    if (qb.hooked || !W || typeof W.subscribe !== 'function') return false;
    qb.hooked = true;
    const on = (name, fn) => { try { W.subscribe(name, (d) => { try { fn(d); } catch (e) {} push(name, d); }); } catch (e) {} };
    on('onSelectionCountChange', (n) => { qb.counters.selectionCount = n; qb.counters.lastCountAt = performance.now(); });
    on('onSportsbookReady', () => { qb.counters.sportsbookReady = true; });
    on('onUserSignIn', () => { qb.counters.signIn++; });
    on('onUserSignOut', () => { qb.counters.signOut++; });
    on('onUserTokenExpiration', () => { qb.counters.tokenExpired++; });
    on('onConnectionError', () => { qb.counters.connectionError++; });
    on('onUserActivityChange', (d) => { qb.counters.activity = (d && d.status) || 'active'; });
    on('onOddsChangeDataReceived', () => { qb.counters.oddsChanged++; });
    on('onBetPlacement', () => { qb.counters.placed++; });
    on('onBetAccepted', () => { qb.counters.placed++; });
    on('onBetPlacementError', () => {});
    on('onInsufficientBalance', () => {});
    return true;
  };
  const iv = setInterval(() => { if (hook()) clearInterval(iv); }, 10);

  const storageKey = (suffix) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('WSDK_') && x.endsWith('_' + suffix));
    return k || ('WSDK_playdoit2_' + suffix);
  };
  const readJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const selectionsRaw = () => { const j = readJSON(storageKey('betSelections')); return (j && j.state && j.state.selections) || []; };
  // a «Crear apuesta» ticket is ONE stored selection (odd.id = event id, price = the combo) with its legs in bbSelections
  const legsRaw = () => selectionsRaw().flatMap((s) => (s && Array.isArray(s.bbSelections) && s.bbSelections.length ? s.bbSelections.map((b) => Object.assign({}, b, { status: s.status, isEnabled: s.isEnabled, event: b.event || s.event })) : [s]));
  const ids = () => legsRaw().map((s) => s && s.odd && s.odd.id);
  const stakeValue = (bt) => {
    if (bt === 1) { const m = readJSON(storageKey('betStakes.multiple')); const st = m && m.state && m.state.stake; return st ? st.value : null; }
    const j = readJSON(storageKey('betStakes.single')); const s = j && j.state && j.state.stakes && j.state.stakes[0]; return s ? s.value : null;
  };
  const betTypeNow = () => { const b = (readJSON(storageKey('betSlip')) || {}).state || {}; return typeof b.betType === 'number' ? b.betType : null; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitUntil = async (pred, ms) => { const s = performance.now(); while (performance.now() - s < ms) { try { if (pred()) return true; } catch (e) {} await sleep(4); } try { return !!pred(); } catch (e) { return false; } };

  qb.sr = () => {
    const host = document.getElementById('altenar');
    if (!host) return null;
    for (const c of host.children) if (c.shadowRoot) return c.shadowRoot;
    return null;
  };
  // Scope every betslip query to the betslip container: other widgets (bet cards carousel, quick bet)
  // render their own StakeInput / PlaceBetButton components on the same page.
  // Collapsed, the SDK renders a floating bar (BetSlipHeaderContainer + BetSlipHeaderTotalOdds) with no
  // BetSlipContainer and no data-open attribute; the full panel (BetSlipContainer) exists only when open.
  const slip = () => { const sr = qb.sr(); return sr ? sr.querySelector('[class*="BetSlipContainer-"]') : null; };
  const header = () => {
    const r = slip();
    const inPanel = r ? r.querySelector('[class*="BetSlipHeaderContainer"]') : null;
    if (inPanel) return inPanel;
    const sr = qb.sr();
    return sr ? sr.querySelector('[class*="BetSlipHeaderContainer"]') : null;
  };
  const isExpanded = () => { const r = slip(); return !!(r && r.querySelector('input[placeholder="Coloca apuesta"], [class*="StakeInput-"]')); };

  qb.ready = () => {
    hook();
    const W = window.altenarWSDK;
    const sr = qb.sr();
    return {
      wsdk: !!(W && typeof W.set === 'function' && typeof W.toggleSelections === 'function' && typeof W.subscribe === 'function'),
      shadow: !!sr,
      content: !!(sr && sr.querySelector('[class*="EventBox"]:not([class*="Skeleton"]), [class*="SportMenuItemName"]')),
      sportsbookReady: qb.counters.sportsbookReady,
      hooked: qb.hooked,
    };
  };

  qb.readSlip = () => {
    const sr = slip();
    const h = header();
    const bs = (readJSON(storageKey('betSlip')) || {}).state || {};
    const stakes = (((readJSON(storageKey('betStakes.single')) || {}).state || {}).stakes || []).map((x) => (x && typeof x.value === 'number' ? x.value : null));
    const txt = (el) => (el && el.textContent ? el.textContent.trim() : undefined);
    const input = sr ? (sr.querySelector('input[placeholder="Coloca apuesta"]') || sr.querySelector('[class*="StakeInput-"]')) : null;
    const place = sr ? sr.querySelector('[class*="PlaceBetButton"]') : null;
    const totals = {};
    // the totals block may render next to (not inside) BetSlipContainer: widen to the overlay, never to other widgets
    // the slip panel first: the shadow root also holds featured bet cards with their own totals («Apuesta total 10.00»)
    const scopes = sr ? [slip(), sr, sr.closest('[class*="OverlayWidgetContainer"]'), sr.parentElement].filter(Boolean) : [];
    const tscope = scopes.find((x) => x.querySelector('[class*="TotalsLabel"]'));
    if (tscope) {
      const labels = [...tscope.querySelectorAll('[class*="TotalsLabel"]')];
      const values = [...tscope.querySelectorAll('[class*="TotalsValue"]')];
      labels.forEach((l, i) => { const t = txt(l) || ''; const v = values[i] ? txt(values[i]) : undefined; if (/momio|odds/i.test(t)) totals.odds = v; else if (/apuesta total|total stake/i.test(t)) totals.stake = v; });
      const win = tscope.querySelector('[class*="TotalWinValue"]');
      if (win) totals.win = txt(win);
    }
    const mult = stakeValue(1);
    return {
      multipleStake: typeof mult === 'number' ? mult : null,
      totals,
      placed: qb.counters.placed,
      betBuilders: selectionsRaw().filter((s) => s && Array.isArray(s.bbSelections) && s.bbSelections.length).map((g) => ({ price: g.odd && g.odd.price, eventId: g.event && g.event.id, legs: g.bbSelections.length, isVoid: !!g.isVoidBetBuilder })),
      selections: legsRaw().map((s) => ({
        oddId: s.odd && s.odd.id, name: s.odd && s.odd.name, price: s.odd && s.odd.price, oddStatus: s.odd && s.odd.oddStatus,
        status: s.status, isEnabled: s.isEnabled !== false,
        marketId: s.market && s.market.id, marketTypeId: s.market && s.market.typeId, market: s.market && s.market.name,
        sv: s.market && s.market.sv !== undefined ? String(s.market.sv) : null,
        eventId: s.event && s.event.id, event: s.event && s.event.name,
      })),
      stakes,
      betType: typeof bs.betType === 'number' ? bs.betType : null,
      expanded: isExpanded(),
      headerText: h ? h.textContent : null,
      messages: sr ? [...sr.querySelectorAll('[class*="AlertMessage-"]')].map((e) => e.textContent.trim()).filter(Boolean) : [],
      placeButtonText: place ? place.textContent.trim() : null,
      inputValue: input ? input.value : null,
      count: qb.counters.selectionCount,
      shown: sr ? [...sr.querySelectorAll('[class*="BetSlipSelectionBoxContainer"]')].map((b) => ({ name: txt(b.querySelector('[class*="OddName-"]')), value: txt(b.querySelector('[class*="OddValue-"]')), market: txt(b.querySelector('[class*="MarketNameBase"]')) })) : [],
    };
  };

  qb.clear = async (timeoutMs) => {
    const W = window.altenarWSDK;
    if (W && ids().length) { W.set({ clearBetSlip: true }); await waitUntil(() => ids().length === 0, timeoutMs || 2000); }
    return qb.readSlip();
  };

  qb.place = async (o) => {
    const s0 = qb.readSlip();
    const have = s0.selections.map((x) => x.oddId).sort().join(',');
    if (have !== [...o.oddIds].sort().join(',')) return { outcome: 'mismatch', detail: 'el cupón no es lo que aprobaste' };
    const stake = o.parlay ? s0.multipleStake : s0.stakes[0];
    if (typeof stake !== 'number' || Math.abs(stake - o.stake) > 0.001) return { outcome: 'mismatch', detail: 'monto distinto: ' + stake };
    if (s0.selections.some((x) => x.oddStatus !== 0 || x.isEnabled === false)) return { outcome: 'suspended' };
    if (!isExpanded()) await qb.expand(2500);
    const box = slip();
    const btn = box ? box.querySelector('[class*="PlaceBetButton"]') : null;
    if (!btn) return { outcome: 'not_ready', detail: 'no veo el botón de apostar' };
    const text = (btn.textContent || '').trim();
    if (/inicia sesi|log ?in|sign ?in/i.test(text)) return { outcome: 'not_logged_in', detail: text };
    if (/aceptar|accept|cambi/i.test(text)) return { outcome: 'odds_changed', detail: text };
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return { outcome: 'not_ready', detail: 'botón deshabilitado' };
    const before = qb.counters.placed;
    const seen = qb.events.length;
    btn.click(); // ← EL clic. Uno solo, sin reintentos.
    const until = Date.now() + (o.timeoutMs || 30000);
    while (Date.now() < until) {
      if (qb.counters.placed > before) return { outcome: 'accepted' };
      const bad = qb.events.slice(seen).find((e) => e.ev === 'onBetPlacementError' || e.ev === 'onInsufficientBalance');
      if (bad) return { outcome: bad.ev === 'onInsufficientBalance' ? 'insufficient' : 'rejected', detail: bad.d || '' };
      await sleep(200);
    }
    return { outcome: 'timeout', detail: 'Playdoit no respondió: revisa en «Mis apuestas» antes de reintentar' };
  };

  qb.expand = async (timeoutMs) => {
    if (isExpanded()) return true;
    const h = header();
    if (!h) return false;
    h.click();
    return waitUntil(() => isExpanded() && !!(slip() && slip().querySelector('[class*="PlaceBetButton"]')), timeoutMs || 1500);
  };

  qb.prepare = async (o) => {
    const steps = [];
    const W = window.altenarWSDK;
    const t = (name, s) => steps.push({ name, ms: performance.now() - s });
    const fail = (error) => ({ ok: false, error, steps, state: qb.readSlip() });
    if (!W || typeof W.set !== 'function') return fail('WSDK_MISSING');
    const timeout = o.timeoutMs || 3000;
    let s = performance.now();
    if (o.clear && ids().length) {
      W.set({ clearBetSlip: true });
      const ok = await waitUntil(() => ids().length === 0, timeout);
      t('clear', s);
      if (!ok) return fail('CLEAR_TIMEOUT');
    }
    const want = o.groups ? o.groups.flatMap((g) => g.selections.map((x) => x.odd.id)) : o.selections ? o.selections.map((x) => x.odd.id) : (o.oddIds || []);
    s = performance.now();
    if (o.skipAdd) {
      // selection already added by other means (UI click); only stake/expand/read
    } else try {
      if (o.groups) {
        if (typeof W.toggleSelections !== 'function') return fail('TOGGLE_MISSING');
        // «Crear apuesta»: the SDK joins same-event selections into one block only with options.isBB; one call per block / leg
        for (const g of o.groups) {
          const gids = g.selections.map((x) => x.odd.id);
          W.toggleSelections({ selections: g.selections.length === 1 ? g.selections[0] : g.selections, options: g.betBuilder ? { isBB: true } : {} });
          if (!(await waitUntil(() => { const cur = ids(); return gids.every((id) => cur.includes(id)); }, timeout))) return fail('ADD_TIMEOUT');
        }
      } else if (o.selections) {
        if (typeof W.toggleSelections !== 'function') return fail('TOGGLE_MISSING');
        W.toggleSelections({ selections: o.selections.length === 1 ? o.selections[0] : o.selections, options: {} });
      } else {
        W.set({ oddIds: want, clearBetSlip: false });
      }
    } catch (e) { t(o.selections ? 'add.toggle' : 'add.setOddIds', s); return fail('ADD_THREW: ' + (e && e.message)); }
    if (!o.skipAdd) {
      const added = await waitUntil(() => { const cur = ids(); return want.every((id) => cur.includes(id)); }, timeout);
      t(o.selections ? 'add.toggle' : 'add.setOddIds', s);
      if (!added) return fail('ADD_TIMEOUT');
    }
    const bt = o.betType === 1 ? 1 : 0;
    if (bt === 1) {
      s = performance.now();
      // the SDK switches to Parlay on its own when the selections combine; if they do not (same event)
      // it stays on System (2) — the engine's validator reports that, it is never forced here
      // only from singles (0): when the SDK chose System (2) it means "cannot combine" and must stay visible
      if (betTypeNow() === 0) { W.set({ betSlipType: 1 }); await waitUntil(() => betTypeNow() === 1, 600); }
      t('betType', s);
    }
    let stakeFailed = false;
    if (typeof o.stake === 'number') {
      s = performance.now();
      W.set({ betSlipStake: { value: o.stake, betType: bt, index: 0 } });
      const ok = await waitUntil(() => { const v = stakeValue(bt); return typeof v === 'number' && Math.abs(v - o.stake) < 1e-6; }, 1500);
      t('stake', s);
      // keep going: the panel must still open so the caller can see messages and retry the stake
      if (!ok) stakeFailed = true;
    }
    if (o.expand) {
      s = performance.now();
      await waitUntil(() => !!header() || isExpanded(), 1500);
      // first open lazy-loads the panel; expand() waits for stake input + final button inside it
      await qb.expand(2000);
      t('expand', s);
    }
    if (bt === 1 && o.expand) {
      // the parlay totals ("Momios" = combined odds) render a few ms after the stake: wait briefly, capped
      s = performance.now();
      const oddsShown = () => { const st = qb.readSlip(); return !!(st.totals && st.totals.odds); };
      await waitUntil(oddsShown, 250);
      t('totals', s);
    }
    s = performance.now();
    await new Promise((r) => requestAnimationFrame(() => r()));
    const state = qb.readSlip();
    t('read', s);
    return stakeFailed ? { ok: false, error: 'STAKE_TIMEOUT', steps, state } : { ok: true, steps, state };
  };

  const visible = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width * r.height > 40000 && st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0'; };
  qb.probe = () => {
    const title = document.title || '';
    const body = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 3000);
    const sr = qb.sr();
    return {
      blocked: /Acceso bloqueado/i.test(title) || /Nuestro sistema de seguridad detuvo esta solicitud/i.test(body),
      challenge: !!document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running, #cf-challenge-running, [name="cf-turnstile-response"]') || /just a moment|un momento|verificando|checking your browser/i.test(title),
      widgetError: !!(sr && /no se ha cargado/i.test(sr.textContent || '')),
      modals: [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal, .modal-dialog')]
        .filter((e) => !e.closest('#altenar') && visible(e))
        .map((e) => ({ text: (e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 160) }))
        .slice(0, 5),
      inactive: qb.counters.activity === 'inactive',
      counters: Object.assign({}, qb.counters),
    };
  };

  window.__qb = qb;
})();
`;
