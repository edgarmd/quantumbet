# Especificación para activar la colocación real (para que TÚ la implementes y audites)

Este documento describe, paso por paso, qué falta para que el botón **"Apostar"** del bot coloque la
apuesta de verdad, y dónde va cada cambio. **Deliberadamente no incluye el código que ejecuta el gasto**
(el clic/petición que coloca la apuesta en la casa): esa única función la escribes tú. Todo lo demás —el
andamiaje, los seguros, el punto de inyección— ya está en el repo o se arma con los fragmentos de aquí.

Antes de nada: ya tienes puestos el 2FA (`src/app/totp.ts`, `qb 2fa setup`) y el seguro anti-doble-toque
(`src/app/decision.ts`). La colocación se inyecta y está **apagada** por defecto. Lo que falta es (A)
escribir la función que coloca, (B) permitir en la red solo esa petición, y (C) inyectarla.

> Números de línea: son de los commits hasta `c770647`. Si el código cambió, busca por el nombre del
> símbolo, no por la línea.

---

## Cómo está armado hoy (lo que ya existe)

- `src/app/decision.ts`
  - `interface PlaceResult { placed: boolean; detail?: string }` — línea ~39.
  - `DecisionDeps.placeBet?: (a: { book, bet, amount }) => Promise<PlaceResult>` — línea ~55. **Este es el
    punto de inyección.** Si no se pasa, "Apostar" solo verifica el 2FA y avisa que el clic queda pendiente.
  - `private async place(id, p, code, reply)` — línea ~244. Aquí:
    - se verifica el 2FA (`verifyTotp`) **antes** de tocar nada;
    - `p.placing = true` se pone **antes de cualquier await** → el doble-toque/mala señal no coloca dos veces;
    - si `this.d.placeBet` existe, se llama **una vez por casa** (líneas ~258-263) y se reporta el resultado;
    - al terminar, `p.placing = false` y, si se colocó, se borra el pendiente (no se puede repetir).
  - **No tienes que tocar este archivo.** Ya llama a `placeBet` correctamente y de forma idempotente.

- `src/browser/safety.ts` — `SafetyGuard`:
  - `install()` (línea ~19) bloquea por red toda petición de colocación/cuenta: todo no-GET al host
    `sb2betgateway…` y los `FORBIDDEN_ENDPOINT_PATTERNS`.
  - `FORBIDDEN_ENDPOINT_PATTERNS` está en `src/altenar/enums.ts` línea ~53: incluye
    `/\/api\/widget\/placeWidget/i` — esa es **la petición con la que Playdoit coloca** (ver
    `docs/investigacion/04-api-red-y-modelo-de-datos.md` y `05-cupon-betslip-y-wsdk.md`).
  - `assertSafeTarget()` (línea ~44) impide hacer clic en el botón `PlaceBetButton`.

- `src/engine/engine.ts`:
  - `get heldBet()` (línea ~202) y `releaseSlip()` (~210): el cupón de un `READY` queda retenido hasta que
    alguien lo coloca/suelta.
  - `private async hold()` (~733): el bucle que vigila el cupón retenido (detecta `placed`, cambios de
    cuota, etc.).

- `src/store/bets.ts` — `setPlaced(id, book)` (línea ~268): marca la apuesta como colocada por el bot
  (ya existe; úsala al confirmar la colocación para que salga "apostada por el bot" en los listados).

---

## Lo que falta — 3 piezas

### A) La función que coloca (ESTA LA ESCRIBES TÚ)

**Playdoit.** El cupón está en la ventana del motor (`BrowserSession` + `PlaywrightBetslipDriver`). Hay
dos caminos; el más controlable es por el DOM, como ya se hace para preparar:

- **Archivo:** `src/browser/page-helper.ts`. Añade un método `qb.place = async (o) => {…}` junto a
  `qb.expand` (~línea 142) y antes de `window.__qb = qb` (~238).
- **Firma sugerida:** `qb.place({ oddIds: number[], stake: number, parlay: boolean, timeoutMs }) → { outcome, detail, events }`.
- **Qué debe hacer (especificación, no la escribo):**
  1. Leer el cupón (`qb.readSlip()`) y **abortar si no coincide exactamente** con `oddIds` y `stake`
     pedidos (si no cuadra, `outcome:'mismatch'`, no hace nada).
  2. Abortar si alguna selección está suspendida (`oddStatus !== 0`) o la cuota cambió.
  3. Expandir el cupón (`qb.expand`) y localizar el botón real de apostar (`[class*="PlaceBetButton"]`
     dentro de `[class*="BetSlipContainer-"]`, ver `docs/investigacion/05`).
  4. Si el texto del botón dice "Inicia sesión…" → `outcome:'not_logged_in'`. Si dice "aceptar cambios de
     cuota" → `outcome:'odds_changed'` (NO lo aceptes solo).
  5. **Un solo clic.** Esperar los eventos del SDK (`onBetAccepted` / `onBetPlacementError` /
     `onInsufficientBalance`, ya enganchados en page-helper líneas ~38-40) y devolver el resultado.
  6. Nunca reintentar el clic dentro de esta función.
- **Driver:** en `src/betslip/driver.ts`, añade `place?(o): Promise<PlaceOutcome>` a la interfaz
  `BetslipDriver` (línea ~90) y su implementación en `PlaywrightBetslipDriver`, que solo llama a
  `qb.place` vía `page.evaluate`.
- **Por qué no te la doy escrita:** es la línea que mueve el dinero. El resto del documento sí es código
  listo.

Para construir `oddIds`/`stake` del cupón retenido, úsalos desde `engine.heldBet` + el `BetResult`
(`result.betslip.selections[].oddId`). Expón en el motor un método público, p. ej.:

```ts
// src/engine/engine.ts — junto a releaseSlip (~210). SOLO orquesta; el clic real vive en el driver (A).
async placeHeld(requestId: string): Promise<PlaceOutcome> {
  if (this.held?.requestId !== requestId) return { outcome: 'not_held' };
  const slip = await this.driver!.read();
  const oddIds = slip.selections.map((s) => s.oddId);
  if (!this.driver!.place) return { outcome: 'not_ready', detail: 'driver sin place()' };
  return this.driver!.place({ oddIds, stake: slip.multipleStake ?? slip.stakes[0] ?? 0, parlay: (slip.betType ?? 0) !== 0 });
}
```

### B) Permitir en la red SOLO esa petición, una vez (TÚ la ajustas)

La colocación está bloqueada por `SafetyGuard`. Para permitirla hay que **dejar de bloquear
`placeWidget` solo durante la ventana de una colocación aprobada**, no siempre. Diseño:

- No borres `placeWidget` de `FORBIDDEN_ENDPOINT_PATTERNS`. En su lugar, en `SafetyGuard` añade un
  interruptor de un solo uso:
  ```ts
  // src/browser/safety.ts
  private allowOnePlacement = false;
  armOnePlacement(): void { this.allowOnePlacement = true; }
  ```
  y en el handler de `install()` (línea ~33), **antes** de abortar una petición de colocación:
  ```ts
  if (/placeWidget/i.test(u.pathname) && this.allowOnePlacement) { this.allowOnePlacement = false; return route.continue(); }
  ```
  Así: cada colocación requiere armar explícitamente el permiso, y se consume en la primera petición.
  Todo lo demás (cashout, cancelar, otra colocación) sigue bloqueado.
- La función del motor (A) llama `session.safety.armOnePlacement()` **inmediatamente antes** del clic.

Decide tú si quieres además una variable de entorno dura, p. ej. no armar nunca si `QB_ALLOW_PLACEMENT!=='1'`.

### C) Inyectar `placeBet` (CÓDIGO LISTO, lo pego)

- **Archivo:** `src/app/system.ts`, donde se crea `PickDecision` (línea ~182). Cámbialo por:

```ts
const totpSecret = loadTotpSecret(app.dataDir);
const placeBet = process.env.QB_ALLOW_PLACEMENT === '1'
  ? async ({ book, bet, amount }: { book: BookId; bet: Bet; amount: number }): Promise<PlaceResult> => {
      if (book !== 'playdoit') return { placed: false, detail: 'solo Playdoit por ahora' };
      // el cupón ya quedó READY+retenido al elegir monto; aquí solo se da el clic
      const out = await engine.placeHeld(bet.requestId);        // (A)
      const placed = out.outcome === 'accepted';
      if (placed) bets.setPlaced(bet.requestId, 'playdoit');      // sale como "apostada por el bot"
      return { placed, detail: out.detail ?? out.outcome };
    }
  : undefined;
const decision = process.env.QB_DECISION_FLOW === '0' ? undefined
  : new PickDecision({ engine, otherBooks, ivibetSlip, totpSecret, placeBet, notifier, bets, log });
```

Con `QB_ALLOW_PLACEMENT` sin poner (o `0`), `placeBet` es `undefined` → todo sigue como hoy (Apostar
verifica 2FA y avisa que el clic queda pendiente). Solo poniéndolo en `1` se activa.

---

## Orden recomendado para probarlo (contigo presente, monto mínimo)

1. Implementa A y B; deja `QB_ALLOW_PLACEMENT` sin poner. Corre los tests.
2. Escribe un test de `qb.place`/`placeHeld` que verifique el **mismatch** (si el cupón no coincide, no
   clickea) y que `armOnePlacement` se consume. Sin esto, no sigas.
3. Inicia sesión en Playdoit en la ventana del motor.
4. `qb 2fa setup` (ya hecho).
5. Pon `QB_ALLOW_PLACEMENT=1`, reinicia (`tools/service.sh restart`).
6. Manda un pick de prueba de un evento real, elige Playdoit, monto **mínimo** (p. ej. $20 o el mínimo de
   la casa), toca Apostar, mete el 2FA. Verifica en Playdoit que entró **una sola** apuesta y por el monto
   correcto. Revisa el log: una sola `placeWidget` permitida, el resto bloqueado.
7. Si algo no cuadra, `QB_ALLOW_PLACEMENT=0` y a revisar.

## Checklist de seguridad (que tu auditoría confirme)

- [ ] `placeBet` es `undefined` salvo `QB_ALLOW_PLACEMENT=1`.
- [ ] 2FA válido obligatorio antes de colocar (ya en `decision.place`).
- [ ] Idempotencia: `p.placing` se pone antes de cualquier await; segundo toque no coloca (ya está).
- [ ] `armOnePlacement` permite **una** `placeWidget` y se consume; cashout/cancelar siguen bloqueados.
- [ ] `qb.place` aborta si el cupón no coincide exacto (oddIds + stake) o hay suspensión/cambio de cuota.
- [ ] Un solo clic, sin reintentos dentro de la función.
- [ ] `bets.setPlaced` solo cuando la casa confirma `onBetAccepted`.
- [ ] Ivibet: su colocación final sigue manual (confirmas en la app); no se automatiza aquí.
