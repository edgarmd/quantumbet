# Parlays

~60 % de las apuestas que llegan son combinadas, así que el sistema no trata el parlay como una extensión:
**una apuesta es una o varias selecciones** desde el modelo hasta el cupón. Evidencia de cómo lo hace
Playdoit: [`investigacion/08-parlays-en-playdoit.md`](investigacion/08-parlays-en-playdoit.md).

## Modelo

```ts
Bet { version: 2, requestId, type: 'single' | 'parlay', legs: Leg[], odds?, stake?, pricePolicy?, source?, meta? }
Leg { sport, league?, event{home, away, participants, startTime, live}, market{kind, period, team?, player?},
      selection{side?, team?, line?, player?, value?}, odds?, raw{market, selection, …}, hints?, normalization? }
```

- `single` ⇔ 1 pierna; `parlay` ⇔ 2 a 30 (máximo del cupón). Añadir `system` o *bet builder* solo agrega
  un valor a `BET_TYPES` y una estrategia de cupón: la resolución no cambia.
- `odds` a nivel de apuesta = cuota combinada del tipster (si la dio); `leg.odds` = cuota por selección.
- `BetRequest` v1 sigue aceptándose en todas partes (`fromV1` → single).

## Cómo se construye

1. **Resolución concurrente** de todas las piernas (evento → familia del mercado → selección exacta), sin
   cortocircuito: si fallan dos, se informan las dos.
2. **Reglas previas** (`engine/parlay.ts`, puras): dos piernas del mismo evento → `PARLAY_INCOMPATIBLE` en
   ambas; la misma selección dos veces → incompatible. No se toca el cupón.
   Las piernas dadas como `oddId` (hint) conocen su evento tras el snapshot: las reglas se repiten ahí.
3. Si alguna pierna falla → **el parlay no se arma** (nunca un parlay reducido).
4. **Un solo snapshot** `GetEventsByOdds(oddIds[])` (~90 ms, igual que para una): estado y línea exacta de
   cada pierna, política de precio por pierna y sobre el total.
5. **Cupón en un paso**: `toggleSelections([...])` (en modo optimista, en paralelo al snapshot) →
   `betSlipType 1` → monto en `betStakes.multiple` → abrir panel → leer.
6. **Validación del estado real**: mismo conjunto de `oddId`, `betType === 1`, tipo de mercado / línea /
   estado / precio de cada pierna, monto en el almacén de combinadas, "Momios" del panel ≈ producto.

## Cuota combinada

Producto de las cuotas decimales del snapshot fresco (verificado en el sitio: el panel muestra ese
producto en americano). Si el tip trae cuota total, la política de precio (`max_drop_pct`,
`min_decimal`) se aplica también al total.

## Qué pasa cuando algo falla

| Situación | Resultado |
|---|---|
| Una pierna no encuentra el evento | `FAILED`, `failedLegs: [i]`, pierna `NOT_FOUND`; las demás `RESOLVED` con la cuota vista |
| La línea / selección no se ofrece | `UNAVAILABLE`, pierna con `availability` (qué SÍ hay + última cuota conocida) |
| Dos piernas del mismo evento | `UNAVAILABLE`, ambas `INCOMPATIBLE`, cupón intacto |
| El SDK no permite combinar (queda en "Sistema") | `PARLAY_INCOMPATIBLE` en `betslip.validate`, cupón vaciado (el motor nunca fuerza "Parlay" sobre la decisión del SDK) |
| Error de todo el cupón (monto, selección extra, sesión) | `FAILED` aunque además falle una pierna |
| Cuota de una pierna cayó más de lo permitido | `REJECTED`, pierna `REJECTED` con cuota del tip y actual |
| Una pierna aparece suspendida en el cupón | `UNAVAILABLE`, error con índice de pierna, cupón vaciado |
| Cambia una cuota mientras el cupón espera al humano | evento `odds_changed` → aviso "pierna 2: 1.85 → 1.72" |

`BetResult.legs[]` siempre tiene una entrada por pierna y `failedLegs` los índices exactos.

## Cupón retenido (confirmación humana)

Una apuesta READY **retiene el cupón** hasta que el usuario la coloca (evento del SDK), lo vacía o lo
cambia, pulsa "Liberar cupón" / `/siguiente` / `qb next`, o expira (`QB_SLIP_HOLD_MS`, 120 s). Mientras,
las apuestas siguientes ya se están resolviendo; cuando se libera el cupón, se arman en ~100 ms.

**Por qué:** sin esto, la siguiente apuesta vaciaría el cupón que el usuario estaba a punto de confirmar.

## Medido en el sitio real

Parlay de 3 piernas: p50 147 ms (optimista), 229 ms (estándar); 5 piernas: p50 105 ms. Ver
[`performance.md`](performance.md).
