# Que el bot pulse «Apostar» (Playdoit) — guía corta

**Qué cambia:** hoy el bot arma el cupón y tú das el clic. Con esto, en Telegram eliges casa → monto → **✅ Apostar** → escribes
tu código de Google Authenticator → el bot da **un solo clic** en Playdoit y te dice si quedó.

**Qué NO cambia:** sin tu código 2FA no apuesta; un doble toque no apuesta dos veces; si el cupón no es exactamente lo que
aprobaste (otras selecciones, otro monto, cuota cambiada, algo suspendido) **no clickea**. Solo Playdoit (Novibet y las demás
siguen a mano). Se apaga con una línea en `.env`.

> Tiempo: ~15 min. Hazlo con el servicio parado: `tools/service.sh stop`.

---

## Paso 0 · Lo que ya tienes (revisa, no hagas nada)

- Sesión iniciada en Playdoit en la ventana del bot ✔ (si se cierra: `qb login`).
- 2FA configurado ✔ (`data/2fa.secret`, desde el 1/oct). ¿Perdiste el código en el celular? `qb 2fa setup --force` y escanea de nuevo.
- Saldo en Playdoit.

## Paso 1 · `src/betslip/driver.ts` — el tipo de respuesta

Busca `export interface BetslipDriver {` y **pega antes**:

```ts
export interface PlaceOutcome {
  outcome: 'accepted' | 'rejected' | 'insufficient' | 'odds_changed' | 'not_logged_in' | 'mismatch' | 'suspended' | 'not_ready' | 'not_held' | 'timeout';
  detail?: string;
}
```

Y **dentro** de esa interface, debajo de la línea `expand?(): Promise<SlipState>;`, pega:

```ts
  place?(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome>;
```

## Paso 2 · `src/browser/safety.ts` — dejar pasar UNA colocación

Debajo de `blocked = 0;` pega:

```ts
  private allowOnePlacement = false;
  /** Deja pasar UNA petición de colocar (se gasta en la primera). Solo con QB_ALLOW_PLACEMENT=1. */
  armOnePlacement(): void {
    if (process.env.QB_ALLOW_PLACEMENT === '1') this.allowOnePlacement = true;
  }
```

Busca la línea que empieza con `const forbidden = FORBIDDEN_ENDPOINT_PATTERNS` y **justo debajo** pega:

```ts
        if (forbidden && /placeWidget/i.test(u.pathname) && this.allowOnePlacement) {
          this.allowOnePlacement = false;
          this.log.warn('ALLOWED one placeWidget (colocación aprobada)', { url: `${u.origin}${u.pathname}` });
          return route.continue();
        }
```

## Paso 3 · `src/browser/page-helper.ts` — revisar el cupón y dar el clic

Busca `qb.expand = async (timeoutMs) => {`. **Antes** de esa línea pega:

```js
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
```

En el mismo archivo, busca `on('onBetPlacementError', () => {});` y **debajo** pega:

```js
    on('onInsufficientBalance', () => {});
```

## Paso 4 · `src/browser/playwright-driver.ts` — conectar el clic

Arriba, en `type QbWindow = Window & {`, **dentro** de `__qb?: {…}` agrega la línea:

```ts
    place?(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome>;
```

En la primera línea del archivo (el `import type { BetslipDriver, … } from '../betslip/driver.js'`) agrega `PlaceOutcome` a la lista.

Dentro de `class PlaywrightBetslipDriver`, debajo del método `read()`, pega:

```ts
  place(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome> {
    return this.helper((arg: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }) => (window as QbWindow).__qb!.place!(arg), o);
  }
```

## Paso 5 · `src/engine/engine.ts` — apostar el cupón retenido

En el `import type { … } from '../betslip/driver.js'` agrega `PlaceOutcome`. Busca `clearSlipFor(requestId: string)` y,
**después de que termine ese método**, pega:

```ts
  /** Apuesta el cupón retenido de esta apuesta (un clic, en la página). Sin QB_ALLOW_PLACEMENT=1 la red lo sigue bloqueando. */
  async placeHeld(requestId: string): Promise<PlaceOutcome> {
    if (this.held?.requestId !== requestId) return { outcome: 'not_held', detail: 'el cupón ya no es el de esta apuesta: vuelve a elegir monto' };
    if (!this.driver?.place) return { outcome: 'not_ready', detail: 'sin navegador' };
    const slip = await this.driver.read();
    const oddIds = slip.selections.map((s) => s.oddId);
    if (!oddIds.length) return { outcome: 'mismatch', detail: 'cupón vacío' };
    const parlay = (slip.betType ?? 0) === 1;
    const stake = (parlay ? slip.multipleStake : slip.stakes[0]) ?? 0;
    this.session?.safety.armOnePlacement();
    return this.driver.place({ oddIds, stake, parlay, timeoutMs: 30_000 });
  }
```

## Paso 6 · `src/app/system.ts` — encenderlo con una variable

Busca la línea que empieza con `const decision = process.env.QB_DECISION_FLOW`. **Antes** de ella pega:

```ts
    const placeBet = process.env.QB_ALLOW_PLACEMENT === '1'
      ? async ({ book, bet }: { book: BookId; bet: Bet; amount: number }) => {
          if (book !== 'playdoit') return { placed: false, detail: 'solo Playdoit' };
          const out = await engine.placeHeld(bet.requestId);
          if (out.outcome === 'accepted') bets.setPlaced(bet.requestId, 'playdoit');
          return { placed: out.outcome === 'accepted', detail: out.detail ?? out.outcome };
        }
      : undefined;
```

Y en esa misma línea `new PickDecision({ … })`, agrega `placeBet,` después de `totpSecret,`.

## Paso 7 · Comprobar (sin dinero)

```bash
npm run typecheck && npm test
```

Tiene que decir que todo pasa. Si algo falla, **no sigas**: copia el error y pídeme ayuda.

## Paso 8 · Encender y primera apuesta (con el monto mínimo)

1. En `.env` agrega la línea `QB_ALLOW_PLACEMENT=1` (deja `QB_BLOCK_PLACEMENT` como está).
2. `tools/service.sh start` (o `restart` si estaba prendido).
3. Espera un pick (o `/practicar 1`) → elige **Playdoit** → monto **$10** → **✅ Apostar** → escribe tu código 2FA.
4. El bot responde **«✅ Playdoit: apostado $10»**. Revisa en Playdoit → *Mis apuestas* que haya **una sola** apuesta, por ese monto.
5. ¿Algo raro? Quita la línea (o ponla en `0`) y `tools/service.sh restart`: vuelve a como estaba hoy.

**Mensajes que puedes ver:** «el cupón no es lo que aprobaste» o «monto distinto» = no apostó (vuelve a elegir monto) ·
«cuota cambiada» = no aceptó la nueva cuota solo · «inicia sesión» = `qb login` · «timeout» = revisa *Mis apuestas* antes de
reintentar (puede haber entrado).

Detalle técnico y lista de auditoría: [colocacion-real-spec.md](colocacion-real-spec.md).
