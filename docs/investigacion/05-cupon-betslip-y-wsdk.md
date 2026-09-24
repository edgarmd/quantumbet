# 05 · Cupón (BetSlip) y API pública del SDK

## API pública `window.altenarWSDK`

El loader (`altenarWSDK.js`) define un stub con cola y el core lo reemplaza al cargar. Métodos:

| Método | Uso para nosotros |
|---|---|
| `set(params)` | **Principal**. Aplica "parámetros" (ver tabla). Devuelve void; el efecto se observa por eventos/estado. |
| `toggleSelections({ selections, options })` | **Añadir/quitar selecciones con objetos completos** (sin red). Emite `onOddSelected` interno. |
| `subscribe(eventName, cb)` | Suscripción a eventos del SDK (validación sin DOM). |
| `resumeActivity()` / `stopActivity()` | Reanudar/pausar polling (temporizador de inactividad). |
| `clearBetMessage()` | Limpia el mensaje del cupón. |
| `reconnect()` | Reintenta tras `onConnectionError`. |
| `setAccessToken(token)`, `init(...)`, `addSportsBook(...)`, `addWidget(...)` | Uso del shell. **No tocar.** |

### Parámetros de `set()` relevantes (24 handlers en total)

| Parámetro | Efecto verificado |
|---|---|
| `{ oddIds: number[], clearBetSlip?: boolean, clearExistingOdds?: boolean }` | Pide `GET Widget/GetEventsByOdds?oddIds=…` y añade al cupón. `clearBetSlip` vacía antes. **222 ms en frío, 31–39 ms en caliente.** |
| `{ clearBetSlip: true }` (sin `oddIds`) | Vacía el cupón. |
| `{ betSlipStake: { value, betType, index } }` | Fija el monto (`betType 0` = sencilla, `index` = posición). **Funciona con el cupón colapsado**; persistido en `localStorage`. ⚠ Un número suelto (`betSlipStake: 10`) **no hace nada**. |
| `{ betSlipType: number }` | Cambia tipo de apuesta (0 sencilla). |
| `{ oddsChangeAction: 0..3 }` | Política de cambio de cuota. |
| `{ clearReceipt: true }` | Limpia el recibo tras colocar. |
| `{ token }` | Auth (uso del shell). |
| `{ shareCode }`, `{ reservationCode }`, `{ betId }` | Cargar cupones compartidos/reservados/repetir apuesta. |

### `toggleSelections` — formato del objeto de selección

Igual al que el propio widget construye desde `GetEventsByOdds` (verificado 4–6 ms, 0 peticiones):

```ts
{ odd, market, event, championship, category, sport, competitors: [c1, c2],
  widgetInfo: { widget: 30, page: null, tabIndex: null, tipsterId: null, suggestionType: null } }
```
Cada campo es el objeto tal cual viene en el formato normalizado de listas (`GetEventsByChamp`,
`GetUpcoming`, `GetEventsByOdds`). **Es un contrato interno** (no documentado): puede cambiar con una
versión del SDK. Por eso el motor lo usa como vía rápida **con validación posterior obligatoria** y
fallback automático a `set({ oddIds })`.

> `toggleSelections` **alterna**: si la selección ya está en el cupón, la quita. El motor siempre vacía
> el cupón (o verifica que no esté) antes de añadir.

### Eventos útiles (`subscribe`)

| Evento | Payload observado | Uso |
|---|---|---|
| `onSportsbookReady` | `null` | Página lista |
| `onWidgetReady` | `{ widget: "WBetSlip" }` … | Readiness por widget |
| `onSelectionCountChange` | `0`, `1`, `2` | Validación rápida |
| `onSelectionToggle` | `{ selections: [ {odd, event, market, …} ] }` | Validación completa |
| `onBetStakeChange` | `{ value: 25, betType: 0, index: 0 }` | Solo al teclear (no con `set`) |
| `onBetTypeChange` | `{ betType: 2 }` | Cambio sencilla/parlay |
| `onOddsChangeDataReceived` | — | Cambio de cuota detectado por el cupón |
| `onUserSignIn` / `onUserSignOut` / `onUserTokenExpiration` | — | Estado de sesión |
| `onConnectionError` | — | Red del SDK |
| `onInsufficientBalance`, `onBetPlacement`, `onBetPlacementError`, `onBetAccepted` | — | Colocación (nunca la disparamos) |
| `onUserActivityChange` | `{ status: "inactive", showAlert }` | Inactividad |

## Estado del cupón en `localStorage`

```jsonc
// WSDK_playdoit2_betSelections
{ "state": { "selections": [ {
    "odd": { "id": 4531684142, "typeId": 1, "name": "Atlante FC", "price": 3.6, "oddStatus": 0,
             "priceDir": 1, "lineDir": 1, "intSelectionId": 3179, "intEventId": 17641964 },
    "event": { "id": 17641964, "name": "Atlante FC vs. Monterrey", "startDate": "…", "champId": 10009, … },
    "market": { "id": 1741896943, "typeId": 1, "name": "Resultado Final (Tiempo Regular)", "sv"?: "2.5" },
    "status": 0, "isEnabled": true, "isBanker": false, … } ] } }
// WSDK_playdoit2_betStakes.single
{ "state": { "stakes": [ { "value": 25, "preciseValue": 25, "type": 3, "isEnabled": true } ] } }
// WSDK_playdoit2_betSlip
{ "state": { "betType": 0, "enabledBetTypes": [0,1,2,3], "showEmpty": false } }
```

Validación completa sin DOM: selección correcta (`odd.id`), línea (`market.sv`), cuota (`odd.price`),
estado (`status`, `odd.oddStatus`), monto (`stakes[0].value`), tipo (`betType`).

## Comportamiento del cupón

- **Dos representaciones distintas** (descubierto en las pruebas e2e):
  - *Colapsado*: una **barra flotante** (`BetSlipHeaderContainer` + `BetSlipHeaderLabel` +
    `BetSlipHeaderTotalOdds`, texto `BOLETO 1  Momios +260`) **sin** `BetSlipContainer` y **sin** atributo `data-open`.
  - *Abierto*: el panel completo (`OverlayWidgetContainer > BetSlipContainer`) con cabecera `data-open="true"`,
    pestañas, tarjetas, `StakeInput`, totales y `PlaceBetButton`.
  - Por eso "expandido" se detecta como *existe `BetSlipContainer` con input de monto*, no por `data-open`.
- **La primera apertura carga el panel de forma diferida (~900 ms)**; las siguientes son inmediatas y el
  panel **permanece abierto** entre apuestas (incluso tras vaciarlo). El motor lo pre-calienta al arrancar.
- **Hay otros widgets con sus propios `StakeInput` y `PlaceBetButton`** en la misma página (carrusel de
  "bet cards"/apuesta rápida). Toda lectura del cupón debe **acotarse a `[class*="BetSlipContainer-"]`**;
  sin acotar se lee el monto o el botón de otro widget.
- Colapsado por defecto tras la primera adición: barra `BOLETO 1  Momios +260`.
- Expandir: click en `[class*="BetSlipHeaderContainer"]` (~365 ms con actionability de Playwright;
  `element.click()` directo es inmediato). `data-open` indica el estado.
- Tras añadir, el cupón llama a `GetOddsStates` inmediatamente y luego cada 2.5 s (live) / 60 s (prematch).
- Con 2+ selecciones cambia solo el tipo (`onBetTypeChange {betType: 2}`), pestañas `Derecha/Parlay/Sistema`.
- Monto por defecto del sistema: **10** (`defaultStake`), mínimo total **0.50**, mínimo unitario 0.01,
  2 decimales, máximo 30 selecciones, cuota mínima 1.01.
- Monto inválido → `AlertMessage: "Apuesta mínima total es 0.50"`.
- Sin sesión, botón final: `"Inicia sesión para realizar apuestas"`.

## Mensajes del cupón (traducciones del SDK, `culture=es-ES`)

| Situación | Texto |
|---|---|
| Cambio de cuota | "Los momios cambiaron", "Los momios se han cambiado {0}", "Las cuotas han sido cambiadas", "Algunas probabilidades han cambiado, por favor aceptar", "¿Aceptar cambios?" |
| Suspendido | "Suspendido" |
| Selección no disponible | "Tus selecciones no están actualmente disponibles" |
| Monto mínimo | "Apuesta mínima total es {0}", "El valor mínimo de apuesta es {0}" |
| Monto máximo | "La apuesta máxima es {0}" |
| Sin sesión | "Por favor inicie sesión para hacer una apuesta", "Inicia sesión para realizar apuestas" |
| Saldo | "Balance de usuario insuficiente", "Saldo insuficiente" |
| No combinables | "Las selecciones no se pueden combinar" |
| Servicio | "Servicio no disponible", "Error interno", "Error desconocido" |
| Widget no cargó | "¡Ups! Esta sección de las apuestas deportivas no se ha cargado…" |

## Tiempos medidos (página caliente, sin sesión)

| Operación | Tiempo |
|---|---:|
| `toggleSelections(objeto pre-construido)` → validado en `localStorage` + evento | **4–6 ms** (2 selecciones: 12 ms) |
| `set({ oddIds, clearBetSlip })` → validado | 222 ms (frío) · 31–39 ms (caliente) |
| Cambio de hash `#…&oddIds=` → validado | ~330 ms |
| Click UI en botón de cuota ya visible → contador 1 | 69 ms |
| `set({ betSlipStake: {…} })` | < 5 ms |
| Rellenar monto por UI (`fill`) | ~120 ms |
| Expandir cupón (click Playwright) | ~365 ms |
| Expandir cupón por primera vez (panel diferido) | ~900 ms (una sola vez; el motor lo pre-calienta) |
| Expandir con el panel ya cargado (`element.click()` en página) | < 1 ms – 10 ms |
