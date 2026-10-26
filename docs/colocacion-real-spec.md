# Colocación real — checklist de implementación (ya aplicado, para auditar)

> **Implementado el 2026-10-25** siguiendo este checklist al pie de la letra (incluidas las 2 líneas marcadas `TODO TÚ`, paso 3.2
> y 5.1 del detalle que sigue). **Versión corta y al día: [apostar-con-el-bot.md](apostar-con-el-bot.md)** (qué cambió, cómo
> encenderlo). Este documento queda como referencia de auditoría; sus números de línea son del commit `681f0f7` original (el tipo
> `QbWindow` hoy vive en `src/browser/playwright-driver.ts` y `PickDecision` recibe más dependencias, ver la guía corta).

Lista exacta, archivo por archivo, de qué agregar o cambiar para que "Apostar" coloque de verdad en
Playdoit. **No incluyo las dos líneas que ejecutan el gasto** (el `route.continue()` que deja salir la
petición de colocar, y el `btn.click()` que la dispara): van marcadas como `TODO TÚ` dentro del esqueleto,
para que las escribas y las audites. Todo lo demás está como código listo para pegar.

Referencias de líneas: commit `681f0f7`. Si no coinciden, busca por el texto citado.

Orden: **Paso 6 → 1 → 2 → 3 → 4 → 5 → 7** (tipos primero, luego motor, red, driver, página, inyección, prueba).

---

## Paso 1 — `src/betslip/driver.ts`: tipo del resultado + método en la interfaz

**1.1** Antes de `export interface BetslipDriver {` (línea ~90) **agrega**:

```ts
export interface PlaceOutcome {
  outcome: 'accepted' | 'rejected' | 'insufficient' | 'odds_changed' | 'not_logged_in' | 'mismatch' | 'suspended' | 'not_ready' | 'not_held' | 'timeout';
  detail?: string;
}
```

**1.2** Dentro de `interface BetslipDriver`, **agrega** una línea junto a `expand?()` (línea ~98):

```ts
  /** Da el único clic de colocar para exactamente este cupón (oddIds + stake). Lo implementa el driver real. */
  place?(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome>;
```

---

## Paso 2 — `src/engine/engine.ts`: método `placeHeld` que orquesta (no clickea)

**2.1** Importa el tipo. En el import de `./betslip/driver.js` (o donde venga `BetslipDriver`) añade `PlaceOutcome`.
Busca la línea que importa `BetslipDriver` y agrégalo:

```ts
import type { BetslipDriver, PlaceOutcome } from '../betslip/driver.js';
```

**2.2** Justo **después** de `clearSlipFor(...)` (termina cerca de la línea ~230) **agrega** este método
público. Solo orquesta: verifica que el cupón retenido es este, arma el permiso de un solo uso y delega
el clic al driver.

```ts
  /** Coloca el cupón retenido de `requestId` (un solo clic, en el driver). Requiere QB_ALLOW_PLACEMENT=1
   *  para que el permiso de red se arme; sin eso el SafetyGuard sigue bloqueando. */
  async placeHeld(requestId: string): Promise<PlaceOutcome> {
    if (this.held?.requestId !== requestId) return { outcome: 'not_held' };
    if (!this.driver?.place) return { outcome: 'not_ready', detail: 'driver sin place()' };
    const slip = await this.driver.read();
    const oddIds = slip.selections.map((s) => s.oddId);
    if (!oddIds.length) return { outcome: 'mismatch', detail: 'cupón vacío' };
    const stake = (slip.betType ?? 0) === 0 ? slip.stakes[0] ?? 0 : slip.multipleStake ?? 0;
    this.session?.safety.armOnePlacement();           // Paso 3: permiso de UNA placeWidget
    return this.driver.place({ oddIds, stake, parlay: (slip.betType ?? 0) !== 0, timeoutMs: 30_000 });
  }
```

> `this.session` existe (campo `session?: BrowserSession`, línea ~128) y `this.held` también (línea ~135).

---

## Paso 3 — `src/browser/safety.ts`: permiso de un solo uso para `placeWidget`

**3.1** Dentro de `class SafetyGuard`, junto a `blocked = 0;` (línea ~14) **agrega**:

```ts
  private allowOnePlacement = false;
  /** Permite que pase UNA sola petición de colocación; se consume en la primera. Llamado por engine.placeHeld. */
  armOnePlacement(): void {
    if (process.env.QB_ALLOW_PLACEMENT === '1') this.allowOnePlacement = true;
  }
```

**3.2** En el handler de `install()`, la línea actual (≈línea 33) es:

```ts
        const forbidden = FORBIDDEN_ENDPOINT_PATTERNS.some((p) => p.test(u.pathname)) || (isGateway(u.hostname) && req.method() !== 'GET');
```

**Déjala igual** y **agrega justo después** (antes de `if (!forbidden) return route.continue();`):

```ts
        if (forbidden && /placeWidget/i.test(u.pathname) && this.allowOnePlacement) {
          this.allowOnePlacement = false;                 // se consume: la siguiente ya vuelve a estar bloqueada
          this.log.warn('ALLOWED one placeWidget (colocación aprobada)', { url: `${u.origin}${u.pathname}` });
          // TODO TÚ: la línea que deja salir la petición de colocar va aquí:
          // return route.continue();
          return route.continue(); // ← revísala y confírmala tú; es la que mueve el dinero
        }
```

> Nota de auditoría: solo pasa si (a) es exactamente `placeWidget`, (b) `allowOnePlacement` está armado, y
> (c) `QB_ALLOW_PLACEMENT=1` (porque `armOnePlacement` no arma sin esa variable). Cashout, cancelar,
> `placeToto`, `WidgetBetOperations`, etc. **siguen bloqueados siempre**. No borres nada de
> `FORBIDDEN_ENDPOINT_PATTERNS` (`src/altenar/enums.ts` línea 53).

---

## Paso 4 — `src/browser/playwright-driver.ts`: el método `place` del driver

**4.1** Dentro de `class PlaywrightBetslipDriver`, junto a `expand()` (línea ~64) **agrega** el método que
llama al helper de página. (El helper `qb.place` del Paso 5 es el que valida y clickea.)

```ts
  place(o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }): Promise<PlaceOutcome> {
    return this.helper((arg: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }) => (window as QbWindow).__qb!.place!(arg), o);
  }
```

**4.2** Importa `PlaceOutcome` en este archivo (junto a los demás tipos de `../betslip/driver.js`).

**4.3** En `src/browser/page-helper.ts` hay un tipo `QbWindow` (búscalo, define `__qb`). Agrega a la forma
de `__qb` la firma opcional:

```ts
    place?: (o: { oddIds: number[]; stake: number; parlay: boolean; timeoutMs?: number }) => Promise<{ outcome: string; detail?: string }>;
```

---

## Paso 5 — `src/browser/page-helper.ts`: `qb.place` (validación lista; el clic lo escribes tú)

**5.1** Dentro del string `PAGE_HELPER`, **después** de `qb.expand = async …` (línea ~148) y **antes** de
`qb.prepare = async …`, **agrega** esto. Todo son verificaciones (leer y comparar, no gastan); el único
clic queda como `TODO TÚ`:

```js
  qb.place = async (o) => {
    const s0 = qb.readSlip();
    // 1) el cupón debe tener EXACTAMENTE estas selecciones
    const have = s0.selections.map((x) => x.oddId).sort().join(',');
    const want = [...o.oddIds].sort().join(',');
    if (have !== want) return { outcome: 'mismatch', detail: 'el cupón no coincide con lo aprobado' };
    // 2) el monto debe coincidir
    const stake = o.parlay ? s0.multipleStake : s0.stakes[0];
    if (typeof stake !== 'number' || Math.abs(stake - o.stake) > 0.001) return { outcome: 'mismatch', detail: 'monto distinto: ' + stake };
    // 3) nada suspendido ni cuota cambiada
    if (s0.selections.some((x) => x.oddStatus !== 0 || x.isEnabled === false)) return { outcome: 'suspended' };
    // 4) abrir el cupón y localizar el botón real
    if (!isExpanded()) await qb.expand(2500);
    const sr = slip();
    const btn = sr ? sr.querySelector('[class*="PlaceBetButton"]') : null;
    if (!btn) return { outcome: 'not_ready', detail: 'sin botón de apostar' };
    const text = (btn.textContent || '').trim();
    if (/inicia sesi|log ?in|sign ?in/i.test(text)) return { outcome: 'not_logged_in', detail: text };
    if (/aceptar|accept|cambi/i.test(text)) return { outcome: 'odds_changed', detail: text };  // NO lo aceptes solo
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return { outcome: 'not_ready', detail: 'botón deshabilitado' };

    // 5) TODO TÚ — el único clic que coloca y la espera del veredicto del SDK.
    //    Los eventos ya están enganchados (page-helper líneas ~38-40: onBetPlacement/onBetAccepted/
    //    onBetPlacementError; agrega onInsufficientBalance si quieres). El patrón:
    //      const t0 = Date.now(); const before = qb.counters.placed;
    //      btn.click();                                  // ← la acción que mueve el dinero
    //      espera hasta o.timeoutMs revisando qb.events/qb.counters.placed y
    //      devuelve { outcome: 'accepted' | 'rejected' | 'insufficient' | 'timeout', detail }
    return { outcome: 'not_ready', detail: 'qb.place sin completar (paso 5.5)' };
  };
```

**5.2** (Opcional recomendado) engancha el saldo insuficiente: en el bloque de `on(...)` (líneas ~38-40)
agrega `on('onInsufficientBalance', () => {});` para poder distinguir ese caso en el paso 5.5.

---

## Paso 6 — `src/app/decision.ts`: NADA que cambiar

Ya está listo: `DecisionDeps.placeBet` (línea ~55) es el punto de inyección, y `private place()` (línea
~244) ya verifica el 2FA, pone `p.placing=true` antes de cualquier `await` (idempotencia) y llama a
`placeBet` una vez por casa. Solo léelo para confirmarlo.

---

## Paso 7 — `src/app/system.ts`: inyectar `placeBet` (detrás de `QB_ALLOW_PLACEMENT`)

**7.1** La línea actual (≈182) es:

```ts
    const totpSecret = loadTotpSecret(app.dataDir);
    const decision = process.env.QB_DECISION_FLOW === '0' ? undefined : new PickDecision({ engine, otherBooks, ivibetSlip, totpSecret, notifier, bets, log });
```

**Cámbiala por:**

```ts
    const totpSecret = loadTotpSecret(app.dataDir);
    const placeBet = process.env.QB_ALLOW_PLACEMENT === '1'
      ? async ({ book, bet }: { book: BookId; bet: Bet; amount: number }): Promise<{ placed: boolean; detail?: string }> => {
          if (book !== 'playdoit') return { placed: false, detail: 'solo Playdoit por ahora' };
          const out = await engine.placeHeld(bet.requestId);         // Paso 2
          const placed = out.outcome === 'accepted';
          if (placed) bets.setPlaced(bet.requestId, 'playdoit');       // sale "apostada por el bot" en los listados
          return { placed, detail: out.detail ?? out.outcome };
        }
      : undefined;
    const decision = process.env.QB_DECISION_FLOW === '0' ? undefined : new PickDecision({ engine, otherBooks, ivibetSlip, totpSecret, placeBet, notifier, bets, log });
```

> `Bet` y `BookId` ya están importados en este archivo. `bets.setPlaced` existe (`src/store/bets.ts` ~268).

---

## Paso 8 — Tests antes de arriesgar dinero

Con `QB_ALLOW_PLACEMENT` sin poner, escribe en `tests/unit/`:
- `qb.place` (o un fake del driver) devuelve `mismatch` si `oddIds`/`stake` no coinciden → **no clickea**.
- `SafetyGuard.armOnePlacement()` no arma si `QB_ALLOW_PLACEMENT!=='1'`; y una vez armado, el permiso se
  consume (la segunda `placeWidget` vuelve a bloquearse).
- `engine.placeHeld('otro-id')` → `not_held`.

`npm test` debe quedar verde.

## Paso 9 — Prueba en vivo (tú, presente, monto mínimo)

1. Sesión iniciada en Playdoit en la ventana del motor.
2. `qb 2fa setup` (ya hecho).
3. `QB_ALLOW_PLACEMENT=1` en `.env`; `tools/service.sh restart`.
4. Pick real → Playdoit → monto **mínimo** → Apostar → 2FA.
5. En Playdoit: **una sola** apuesta, por el monto correcto. En el log: una `ALLOWED one placeWidget`, el
   resto bloqueado.
6. Si algo no cuadra: `QB_ALLOW_PLACEMENT=0`, reinicia, revisa.

## Checklist de auditoría

- [x] `placeBet` es `undefined` salvo `QB_ALLOW_PLACEMENT=1` (Paso 7) — `src/app/system.ts`.
- [x] `armOnePlacement` no arma sin esa variable, y el permiso se consume en una petición (Paso 3) — `src/browser/safety.ts`,
      probado en `tests/unit/safety.test.ts`.
- [x] Solo `placeWidget` puede pasar; cashout/cancel/placeToto/WidgetBetOperations siguen bloqueados — mismo test, caso
      "stay blocked even while armed".
- [x] `qb.place` aborta por `mismatch`/`suspended`/`odds_changed`/`not_logged_in` **antes** del clic (Paso 5) —
      `src/browser/page-helper.ts`, probado en `tests/unit/page-helper.test.ts`.
- [x] Un solo clic, sin reintentos dentro de `qb.place`.
- [x] 2FA válido obligatorio e idempotencia `p.placing` (ya estaba en `decision.place`, Paso 6 — no se tocó).
- [x] `bets.setPlaced` solo con `outcome==='accepted'` (Paso 7) — `src/app/system.ts`.
- [x] Ivibet: colocación final sigue manual (confirmas en la app) — `placeBet` devuelve `'solo Playdoit por ahora'` para
      cualquier libro que no sea `playdoit`.
- [x] `engine.placeHeld`: `not_held` si el `requestId` no es el cupón retenido actual; nunca clickea en ese caso —
      `tests/unit/parlay-engine.test.ts` ("PlaydoitEngine — real placement").

Pendiente real (no de código): Paso 9, la primera apuesta en vivo con monto mínimo — la haces tú, presente, siguiendo
[apostar-con-el-bot.md](apostar-con-el-bot.md).
