# Que el bot pulse «Apostar» (Playdoit)

**Implementado el 2026-10-25** (antes era solo un plan; el código de esta guía ya está en `main`). Falta un solo paso, y es
tuyo: encenderlo en `.env` y hacer la primera apuesta real con monto mínimo (Paso 2 de este documento).

**Qué cambia:** antes el bot armaba el cupón y tú dabas el clic en la ventana de Playdoit. Ahora, en Telegram eliges casa →
monto → **✅ Apostar** → escribes tu código de Google Authenticator → el bot da **un solo clic** en Playdoit y te dice si quedó.

**Qué NO cambia:** sin tu código 2FA no apuesta; un doble toque no apuesta dos veces; si el cupón no es exactamente lo que
aprobaste (otras selecciones, otro monto, cuota cambiada, algo suspendido) **no clickea**. Solo Playdoit (Novibet, Betway,
1xBet e Ivibet siguen siempre a mano — tú das el clic ahí). Se apaga quitando una línea de `.env`.

---

## Cómo quedó (para auditar, no para pegar)

Orden real: tipos (`src/betslip/driver.ts`) → permiso de red de un solo uso (`src/browser/safety.ts`) → el clic validado
(`src/browser/page-helper.ts`, función `qb.place`) → el puente Playwright (`src/browser/playwright-driver.ts`) → quién orquesta
sin clickear (`src/engine/engine.ts`, método `placeHeld`) → el interruptor (`src/app/system.ts`, `QB_ALLOW_PLACEMENT`).
`src/app/decision.ts` no cambió: ya tenía el punto de inyección (`DecisionDeps.placeBet`), el 2FA y la idempotencia.

- **Nunca clickea si algo no cuadra.** `qb.place` (page-helper) relee el cupón antes del clic y aborta con `mismatch` (otras
  selecciones u otro monto), `suspended` (cuota suspendida/deshabilitada), `not_logged_in` o `odds_changed` — en ningún caso
  pasa de ahí al `btn.click()`.
- **Un solo clic posible por aprobación.** `SafetyGuard.armOnePlacement()` deja pasar exactamente UN `placeWidget` por la red
  (y solo si `QB_ALLOW_PLACEMENT=1`); se consume en esa primera petición, la siguiente vuelve a bloquearse. Cashout, cancelar,
  `placeToto`, `WidgetBetOperations` **siguen bloqueados siempre**, armado o no.
- **2FA e idempotencia ya existían** en `decision.ts` (`p.placing` se pone antes de cualquier `await`: un segundo toque nunca
  dispara una segunda colocación) — no se tocó nada ahí.
- **Pruebas:** `tests/unit/safety.test.ts` (el permiso de un solo uso y lo que nunca se destraba),
  `tests/unit/page-helper.test.ts` (`qb.place` aborta antes del clic en mismatch/suspended/not_logged_in),
  `tests/unit/parlay-engine.test.ts` (`placeHeld`: coloca el cupón retenido exacto, `not_held` si ya no es ese, nunca clickea
  en mismatch). `npm test` las corre junto con las demás 789.

Detalle línea por línea (ya aplicado): [colocacion-real-spec.md](colocacion-real-spec.md).

## Paso 1 · Lo que ya tienes (revisa, no hagas nada)

- Sesión iniciada en Playdoit en la ventana del bot ✔ (si se cierra: `qb login`).
- 2FA configurado ✔ (`data/2fa.secret`, **por máquina**: cada equipo tiene su clave). ¿El bot rechaza tu código? Compara con
  `qb 2fa code`; si no coincide, tu app tiene otra clave: `qb 2fa qr` muestra el QR de la clave actual (no cambia nada) y
  `qb 2fa setup --force` crea una nueva con su QR (invalida la anterior). Reinicia el servicio tras `--force`.
- Saldo en Playdoit.
- `npm run typecheck && npm test` en verde (ya corrido al implementar esto).

## Paso 2 · Encender y primera apuesta (con el monto mínimo)

1. En `.env` agrega la línea `QB_ALLOW_PLACEMENT=1` (deja `QB_BLOCK_PLACEMENT` como está). **No viaja con git** (`.env`
   está en `.gitignore`): si lo probaste en un equipo, agrégala también en cualquier otro donde quieras probarlo.
2. `tools/service.sh start` (o `restart` si estaba prendido).
3. Espera un pick real, o si no hay ninguno a mano:
   `qb telegram simulate --text "Equipo A vs Equipo B - tu pick"` mete ese texto por el mismo flujo real (clasifica,
   interpreta, decide, arma) sin esperar a que un canal mande algo — pide `qb run` corriendo (no `qb serve`). → elige
   **Playdoit** → monto **$10** → **✅ Apostar** → escribe tu código 2FA.
4. El bot responde **«✅ Playdoit: apostado $10»**. Revisa en Playdoit → *Mis apuestas* que haya **una sola** apuesta, por ese monto.
5. ¿Algo raro? Quita la línea (o ponla en `0`) y `tools/service.sh restart`: vuelve a como estaba antes, sin tocar código.

**Mensajes que puedes ver:** «el cupón no es lo que aprobaste» o «monto distinto» = no apostó (vuelve a elegir monto) ·
«cuota cambiada» = no aceptó la nueva cuota solo · «inicia sesión» = `qb login` · «timeout» = revisa *Mis apuestas* antes de
reintentar (puede haber entrado).
