# 03 · DOM y selectores

## Principios observados

1. **Todo el sportsbook está en un Shadow DOM abierto**: host `#altenar > div`, `shadowRoot.mode = "open"`,
   ~2 300 nodos en un evento. Los locators CSS / `getByRole` / `getByText` de Playwright lo atraviesan;
   **XPath no**. `page.content()` no serializa el shadow root (hay que leer `shadowRoot.innerHTML`).
2. **No hay `data-testid`** ni IDs semánticos (los 229 `id` del shadow root son de SVG: `path#Vector`…).
3. Las clases son de **styled-components con displayName**: `OddLabel-sc-f5adcc3a-1 bGPJxs`.
   - `OddLabel` = nombre del componente → **estable entre builds** (cambiaría solo si Altenar renombra el componente).
   - `sc-f5adcc3a-1` = hash del componente → **cambia entre versiones** del SDK.
   - `bGPJxs` = hash de estilos → **cambia con el tema/props**.
   - Selector robusto: **`[class*="OddLabel-"]`** (prefijo de displayName), nunca la clase completa.
4. **ARIA útil**: los botones de cuota son `button` con nombre accesible `"<selección> <cuota americana>"`,
   p. ej. `"Monterrey +100"`; el monto es `textbox "Coloca apuesta"`; hay `slider "Total"`.
5. Existen algunos `data-*` estables y semánticos: `data-open`, `data-selected`, `data-clickable`,
   `data-resolution`, `data-is-live`.
6. **Skeletons**: los contenedores se montan primero como `*Skeleton*` (`EventDetailsMarketBoxSkeletonContainer`,
   `OddBoxSkeletonVariant0`). Esperar "a que exista el contenedor" es un error; hay que esperar a que
   **no haya skeletons** y exista el componente real.
7. **El cupón no se renderiza vacío** (`WSDK_playdoit2_betSlip.state.showEmpty = false`): sin selecciones
   no existe `BetSlipHeaderContainer`.

## Estrategia de selección recomendada (orden de preferencia)

| Prioridad | Mecanismo | Uso |
|---|---|---|
| 1 | **API del SDK + `localStorage` + eventos `subscribe`** | Añadir/validar selecciones y monto. Sin DOM. |
| 2 | **ARIA (`getByRole`) acotado por contenedor** | Fallback de interacción UI (botón de cuota, monto, cabecera del cupón). |
| 3 | **Prefijo de displayName** `[class*="Nombre-"]` + filtro por texto | Lectura de estado del cupón (cuota mostrada, mensajes). |
| 4 | Texto visible | Solo como filtro dentro de un contenedor ya localizado (textos en español, dependen de `culture`). |
| ✗ | `nth-child`, clases completas, XPath | No usar. |

## Catálogo de selectores

Leyenda de estabilidad: **A** = alta (API/semántica), **M** = media (displayName/ARIA con texto), **B** = baja.

### Contenedores y estado global

| Elemento | Selector principal | Alternativos | Tipo | Dinámico | Cambia entre sesiones | Depende de | Estab. |
|---|---|---|---|---|---|---|---|
| Host del sportsbook | `#altenar > div` (shadow host) | `#altenar` | div (creado por el shell) | No | No | — | A |
| SDK listo | evento `onSportsbookReady` / `window.altenarWSDK.subscribe` | `[class*="EventBox"]:not([class*="Skeleton"])` presente | evento JS | — | No | — | A |
| Estado de cupón | `localStorage['WSDK_playdoit2_betSelections']` | evento `onSelectionToggle` | JSON | Sí | No | integración `playdoit2` | A |
| Montos | `localStorage['WSDK_playdoit2_betStakes.single']` | evento `onBetStakeChange` | JSON | Sí | No | tipo de apuesta | A |
| Botón "Entrar" (shell, fuera del shadow) | `getByRole('button', { name: 'Entrar' })` | texto "Entrar" | button | No | No | sesión | M |

### Evento y mercados (solo fallback UI)

| Elemento | Selector principal | Alternativos | Notas | Depende de | Estab. |
|---|---|---|---|---|---|
| Caja de mercado | `[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])` filtrada por `hasText: <nombre de mercado>` | `[class*="EventDetailsMarketName"]` → ancestro | Nombre de mercado en español (`culture=es-ES`) | evento, mercado | M |
| Botón de cuota | dentro de la caja: `getByRole('button', { name: /^Monterrey [+-]\d+$/ })` | `[class*="OddBoxButton"]` con `[class*="OddLabel-"]` = nombre | El nombre accesible incluye la cuota (dinámica) → regex | evento, mercado, deporte | M |
| Etiqueta de selección | `[class*="OddLabel-"]` | — | Texto = nombre de la selección | — | M |
| Selector de línea (Total) | `getByRole('slider', { name: 'Total' })` | `[class*="EventDetailsMarketBoxTab"]` | Las líneas de totales/hándicaps se eligen con **slider/tabs** → lento y frágil por UI | mercado | B |
| Pestañas de grupo | `[class*="EventDetailsTabContainer"]` + texto (`Principal`, `1ª mitad`…) | — | — | deporte | M |
| Buscador | `getByRole('textbox', { name: /Ingrese el nombre del equipo/ })` | `[class*="SearchInput-"]` | debounce 500 ms, mín. 3 letras | — | M |

### Cupón (BetSlip)

| Elemento | Selector principal | Alternativos | Tipo / atributos | Estab. |
|---|---|---|---|---|
| Contenedor | `[class*="BetSlipContainer-"]` | `[class*="OverlayWidgetContainer"]` | div | M |
| Cabecera (expandir/colapsar) | `[class*="BetSlipHeaderContainer"]` | `getByRole('button', { name: /^BOLETO \d+/ })` | `data-open="true|false"` indica si está expandido | M/A |
| Contador | `[class*="BetSlipSelectionCount"]` | evento `onSelectionCountChange` | texto numérico | A (evento) |
| Pestañas tipo apuesta | `[class*="BetSlipTab-"]` con texto `Derecha` / `Parlay` / `Sistema` | `getByRole('button', { name: 'Derecha' })` | `disabled` cuando no aplica | M |
| Tarjeta de selección | `[class*="BetSlipSelectionBoxContainer"]` | — | una por selección | M |
| Nombre del mercado | `[class*="MarketNameBase"]` | — | texto | M |
| Nombre de la selección | `[class*="OddName-"]` | — | texto | M |
| Cuota mostrada | `[class*="OddValue-"]` | — | americano truncado (`3.6667 → +266`) | M |
| Eliminar selección | `button[title="Remove"]` | `[class*="RemoveSelectionButton"]` | — | M |
| **Monto** | `input[placeholder="Coloca apuesta"]` | `getByRole('textbox', { name: 'Coloca apuesta' })`, `[class*="StakeInput-"]` | `type=tel`, `inputmode=decimal`, `maxlength=10` | M |
| Ganancia por selección | `[class*="WinContainer"]` | — | `"Ganar: 36.00"` | M |
| Limpiar todo | `[class*="ClearAllButtonWrapper"] button` | `getByRole('button', { name: 'Limpiar todo' })` | — | M |
| Totales | `[class*="TotalsValue"]`, `[class*="TotalWinValue"]` | — | `"10.00"`, `"36.00"` | M |
| Mensajes/validación | `[class*="AlertMessage-"]` | — | p. ej. `"Apuesta mínima total es 0.50"` | M |
| **Botón final** | `[class*="PlaceBetButton"]` | `getByRole('button', …)` | Sin sesión: `"Inicia sesión para realizar apuestas"`. Con sesión: **botón de colocación — PROHIBIDO pulsarlo** | M |

> El texto del botón final con sesión iniciada no se ha verificado (no se inició sesión durante la
> investigación). La salvaguarda del motor no depende del texto: **nunca** interactúa con
> `[class*="PlaceBetButton"]` y, por defecto, bloquea a nivel de red los endpoints de colocación
> (ver `docs/archivo/diseno/06-seguridad-operativa.md`).

## Recetas Playwright

```ts
const sb = page.locator('#altenar');                          // Playwright atraviesa el shadow root
const market = sb.locator('[class*="EventDetailsMarketBox"]:not([class*="Skeleton"])')
                 .filter({ hasText: 'Resultado Final (Tiempo Regular)' }).first();
await market.getByRole('button', { name: /^Monterrey [+-]\d+$/ }).click();
await sb.locator('input[placeholder="Coloca apuesta"]').fill('25');
const isOpen = await sb.locator('[class*="BetSlipHeaderContainer"]').getAttribute('data-open');
```

## Qué evitar

- Esperar a `[class*="EventDetailsMarketBox"]` a secas: coincide con el skeleton.
- Detectar la selección en el cupón por texto cuando está colapsado: colapsado solo muestra `BOLETO 1 Momios +260`.
- Buscar por nombre de selección fuera de la caja de mercado: el nombre del equipo aparece en muchos mercados.
- Comparar cuotas por texto: la UI muestra americano **truncado**; comparar siempre en decimal desde datos.
