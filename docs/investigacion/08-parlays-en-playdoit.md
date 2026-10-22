# 08 · Parlays (apuestas combinadas) en Playdoit

Spike del 2026-09-24 con navegador real, sin sesión, `SafetyGuard` activo (0 peticiones de colocación).
Script: `tools/research/parlay_probe.ts` · datos crudos: `docs/investigacion/data/parlay-probe-2026-09-24.json`.

## Cómo representa el cupón una combinada

El cupón del SDK de Altenar tiene **una sola lista de selecciones** y un **tipo de apuesta** que decide
cómo se combinan. No existe un objeto "parlay" separado: un parlay es *la lista de selecciones + `betType = 1`
+ un monto único*.

| Pestaña (UI) | `betSlip.betType` | Monto en `localStorage` | Totales en el panel |
|---|---:|---|---|
| Derecha (sencillas) | `0` | `betStakes.single.stakes[i]` (una por selección) | "Apuesta total" = suma, "Ganancia Total" |
| **Parlay** | **`1`** | **`betStakes.multiple.stake.value`** (uno) | **"Momios" (combinado, americano)**, "Apuesta total", "Ganancia Total" |
| Sistema | `2` | `betStakes.system.stakes[k]` (por tamaño de combinación) | "Número de apuestas", "Apuesta total" |

Confirma el enum del SDK: `Single 0 · Multiple 1 · System 2 · Teaser 3`.

## Comportamiento verificado

| Caso | Resultado |
|---|---|
| `toggleSelections([s1, s2, s3])` con 3 eventos distintos | Se añaden las 3 (12 ms), el SDK cambia **solo** a `betType 1` (Parlay). Cabecera `BOLETO3`. |
| Cuota combinada | `Momios +1925` = 2.3637 × 8 × 1.0715 = 20.26 → **producto de las cuotas decimales**. `Ganancia Total` = monto × producto (202.61 con 10). Sin bonificación aplicada (existe `BetSlipMultipleBonusMessage`, sin texto en este caso). |
| `set({ betSlipStake: { value, betType: 1, index: 0 } })` | Escribe `betStakes.multiple.stake.value` y el input `Coloca apuesta` muestra el valor. `betType: 2` escribe `betStakes.system`. `betType: 0` escribe las sencillas. |
| `set({ betSlipType: n })` | Cambia de pestaña (0/1/2) sin tocar las selecciones. |
| Quitar una pierna (toggle de esa selección) | Se mantiene `betType 1` y el monto; la cuota combinada se recalcula (+153). |
| `set({ oddIds: [a, b, c], clearBetSlip: true })` | Funciona con varias (una petición `GetEventsByOdds`), **el orden puede cambiar**. Sirve de respaldo. |
| **Dos selecciones del mismo evento** (1X2 local + Más de 3.5) | Se añaden ambas con `status 0`, **sin mensaje de error**, pero el SDK cae a **`betType 2` (Sistema)** con "Número de apuestas 0", casillas y "banker". **No se pueden combinar como parlay.** |
| Dos selecciones del mismo mercado (local + empate) | Igual: `betType 2`, "Número de apuestas 0". |
| Selecciones en el cupón | `status` de cada selección: `0` Ok, `1` Suspendida, `2` Incompatible (enum del SDK). En los casos anteriores quedó en 0: **la incompatibilidad mismo-evento no se refleja en la selección**, solo en el tipo de apuesta. |

## Consecuencias para el motor

1. **Un parlay se construye en un solo paso**: resolver todas las piernas → un único `GetEventsByOdds`
   con todos los `oddId` → `toggleSelections([...])` → `set({ betSlipType: 1 })` (idempotente) →
   `set({ betSlipStake: { value, betType: 1, index: 0 } })` → leer y validar.
2. **Detectar incompatibilidad antes de tocar el cupón**: dos piernas con el mismo `eventId` → la
   combinada no es posible en la pestaña Parlay (el "Crear Apuesta" / bet builder de Altenar es otro
   producto, fuera de alcance). El motor lo reporta como `PARLAY_INCOMPATIBLE` indicando las piernas.
3. **Detectar incompatibilidad después** (red de seguridad): con ≥2 selecciones, si el cupón no queda en
   `betType 1`, o el total muestra "Número de apuestas", o aparece "Las selecciones no se pueden combinar",
   la preparación falla. No hay que fiarse del `status` de la selección.
4. **Validar la cuota combinada**: producto de los precios del snapshot fresco vs. "Momios" del panel
   (americano, redondeado) vs. cuota combinada del tipster (si la dio).
5. **El monto del parlay vive en otro sitio** (`betStakes.multiple`): el lector del cupón y la validación
   de monto deben elegir el almacén según `betType`.
6. **Nunca se prepara un parlay reducido**: si una pierna falla, el parlay entero no queda READY; se
   informa qué pierna falló y por qué, y las demás quedan registradas (memoria de cuotas).

## Pendiente de verificar con sesión iniciada

- Mensajes del cupón con sesión (saldo, límites por combinada, cuota máxima `MaxOdds`).
- Reglas de combinabilidad del operador más allá de mismo-evento (p. ej. eventos marcados `isParlay`,
  mercados de jugador, en vivo + prematch). El motor valida el estado real del cupón, así que una
  restricción nueva aparece como fallo tipado, no como apuesta incorrecta.

## «Crear Apuesta» (SGP / Bet Builder) — sí se pueden combinar piernas del mismo partido (2026-10-22)

Recon en vivo (Flamengo vs Estudiantes LP, Libertadores), sin sesión y sin pulsar Apostar:

- El partido tiene la pestaña **Crear Apuesta** y la etiqueta **SGP** en los mercados que entran (máximo 10 piernas: «SGP 3/10»).
  En `GetEventDetails` esos mercados vienen con **`isBB: true`** (635 de 2389 en ese partido: 1X2, doble oportunidad,
  hándicap asiático de medias líneas, totales, ambos marcan, córners, tarjetas, goleador, remates de jugador…). Los remates a
  puerta **por equipo** (15726/15727) y el hándicap asiático de línea entera (+2) **no** entran.
- **Precio**: `POST https://sb2betbuilder-altenar2.biahosted.com/api/widget/BetBuilderWidget/CalculateBetbuilder` con
  `{ champId, eventId, sportTypeId, calculateOdds: true, useItalianMode: false, odds: [{ id, marketTypeId, typeId, price }] }`
  → `{ price, isVoidBetBuilder, incompatibleOddIds }`. Es solo un cálculo (el widget lo llama en cada clic). No es el producto
  de las cuotas: «Flamengo o empate + Estudiantes +1.5 + Más de 2.5» = 6.67 (producto 3.93).
- **Cupón**: `altenarWSDK.toggleSelections({ selections, options: { isBB: true } })` con los objetos de selección marcados
  (`isBBMarketGroup: true`, `odd.isBB`, `market.isBB`, `widgetInfo { widget: 12, page: 3, tabIndex: 5 }`). Sin `isBB` en las
  opciones el SDK las deja como «Sistema». El cupón guarda **una** selección (odd.id = id del partido, precio = el del creador)
  con las piernas en `bbSelections`; queda en `betType 0` y el monto en `betStakes.single.stakes[0]`
  («BOLETO 1 · SGP 3/10 · +566 · Apuesta total 20.00 · Ganancia total 133.33»).
- En el motor: si todas las piernas de una combinada son del mismo partido, ya no se rechaza; se cotiza con `CalculateBetbuilder`
  (aviso `BET_BUILDER`), se arma con `isBB` y el validador exige el boleto agrupado (`SlipState.betBuilders`). Se apaga con
  `QB_BET_BUILDER=0`.
- **Creador + otros partidos en el mismo boleto (verificado en vivo):** cada grupo de piernas de un mismo partido se agrega como
  bloque (`toggleSelections` con `isBB`) y las demás piernas como selecciones normales; el SDK pasa solo a **Parlay** (`betType 1`)
  y la cuota es *precio del bloque × las demás* («SGP 2/10 Flamengo @ 2.25 × Fort Lauderdale 9.0 → Parlay +1925 = 20.25»; el monto
  va en `betStakes.multiple`). El orden de agregado no importa.
