# 03 · Robustez: detección de fallos y reacción

Principio: **ninguna operación crítica se da por buena sin validación contra el estado real**.
Cada fallo produce un `EngineError` con `code`, `stage`, `retryable` y evidencia (`details`,
y captura de pantalla en fallos del navegador).

## Catálogo de errores

| Código | Situación | Detección | Reacción |
|---|---|---|---|
| `INVALID_REQUEST` | `BetRequest` mal formado | zod | FAILED, no reintentar |
| `ENGINE_NOT_READY` | Motor sin arrancar / página no lista | estado interno | FAILED (el cliente puede reintentar) |
| `PAGE_NOT_READY` | SDK no cargó / widget con error / el shell no montó el sportsbook (intermitente) | `altenarWSDK` ausente, sin shadow root, texto "¡Ups! Esta sección…"; errores de consola capturados en `recentErrors` | Arranque: espera 12 s y recarga 1 vez. En caliente: `recover()` (recarga) y reintento |
| `STRUCTURE_CHANGED` | Cambió el SDK (métodos o formato) | falta `set/toggleSelections/subscribe`; claves de `localStorage` ausentes | Fallback escalonado; si todo falla, FAILED + alerta |
| `ACCESS_BLOCKED` | Cloudflare "Acceso bloqueado" (403) | título/cuerpo "Acceso bloqueado", status 403 | FAILED, **no** reintentar en bucle, requiere intervención |
| `CAPTCHA_OR_CHALLENGE` | Desafío Cloudflare/Turnstile | iframe `challenges.cloudflare.com`, título "Just a moment…", `#challenge-*` | FAILED; el usuario lo resuelve manualmente. **Nunca** se intenta resolver |
| `NOT_LOGGED_IN` / `SESSION_EXPIRED` | Sin sesión o expirada | `GET /api/player/initDetails` → `NoAvailableSessionException (115)`; eventos `onUserSignOut`/`onUserTokenExpiration`; botón "Inicia sesión para realizar apuestas" | Warning por defecto (el cupón se puede preparar sin sesión); error si `QB_REQUIRE_LOGIN=1` |
| `UNEXPECTED_MODAL` | Modal del shell (promo, juego responsable, login) | `[role=dialog]`, `.modal`, overlays visibles fuera del shadow root | Warning con descripción; configurable como error. No se aceptan términos automáticamente |
| `NETWORK_ERROR` | API de datos inaccesible | fetch error / 5xx / timeout | Reintento GET con backoff (2 intentos, 150/400 ms) |
| `EVENT_NOT_FOUND` | Ningún candidato | índice + `SearchEvents` (variantes con/sin acento, por equipo) | FAILED con los mejores candidatos descartados en `details` |
| `EVENT_AMBIGUOUS` | Dos eventos **distintos** casi iguales | diferencia de puntuación < umbral | FAILED con candidatos (mejor fallar que apostar al evento equivocado). Si son el **mismo par de equipos** (series, dobles jornadas, ida/vuelta) se desempata por: hora más cercana a `startTime` → misma orientación que el tip → el más próximo (warning) |
| `EVENT_NOT_OPEN` | Evento terminado/cerrado | `event.status`, ausencia en listados, `oddStatus` Win/Lost | FAILED |
| `MARKET_NOT_SUPPORTED` | `kind/period` sin mapeo para el deporte | `MarketCatalog` | FAILED (ampliar catálogo) |
| `MARKET_NOT_FOUND` | El evento no ofrece ese mercado ahora | índice + `GetEventDetails` | FAILED |
| `LINE_NOT_FOUND` | Línea pedida no existe | comparación `sv`/línea parseada | FAILED con líneas disponibles en `details` |
| `SELECTION_NOT_FOUND` | Lado no existe en el mercado | mapeo `side → odd.typeId` | FAILED |
| `SELECTION_SUSPENDED` / `MARKET_SUSPENDED` / `EVENT_SUSPENDED` | Suspensión | `oddStatus` 7/8/4 en snapshot o `GetOddsStates`; `status: Suspended` en cupón; texto "Suspendido" | FAILED (retryable: sí, en vivo puede reabrir) |
| `ODDS_CHANGED` | Cuota peor que la política | snapshot fresco vs `odds` del tip según `pricePolicy` | REJECTED con precio actual; si la política lo acepta → warning `ODDS_CHANGED` |
| `BETSLIP_ADD_FAILED` | La selección no quedó en el cupón | `localStorage` + `onSelectionCountChange` tras cada escalón | Escalera: toggle → `set({oddIds})` → UI; si todo falla, FAILED + screenshot |
| `WRONG_SELECTION` | En el cupón hay otra selección / extra; o un `hints.oddId` contradice el resto de la apuesta (deporte, mercado, periodo, lado) | ids en `localStorage` ≠ esperado; hint validado contra `MarketCatalog` | FAILED (y vaciado del cupón) |
| `STAKE_NOT_SET` | Monto no aplicado | `betStakes.single.stakes[0].value` ≠ pedido; input del cupón | Reintento por UI (`fill`) ; luego FAILED |
| `BETSLIP_MESSAGE` | El cupón muestra un aviso (monto mínimo, no combinables…) | `[class*="AlertMessage-"]` clasificado | Warning o error según tipo |
| `BETSLIP_EMPTY` | Cupón vacío tras preparar | `localStorage` sin selecciones | = `BETSLIP_ADD_FAILED` |
| `BETSLIP_NOT_VISIBLE` | El panel del cupón no se pudo abrir (mensajes y botón final solo existen abiertos) | panel sin `BetSlipContainer`/input tras el expand en página | Reintento con click real de Playwright; si sigue cerrado, FAILED |
| `TIMEOUT` | La preparación excede `QB_PREPARE_TIMEOUT_MS` | temporizador por apuesta | El llamador recibe TIMEOUT; la ejecución se **cancela** en el siguiente punto seguro, **vacía el cupón** si lo tocó y no registra un segundo resultado. La cola no avanza hasta que se detiene |
| `INTERNAL` | Error no previsto | catch global | FAILED + stack en logs |

## Validación por etapa

| Etapa | Validación |
|---|---|
| Resolución de evento | puntuación ≥ umbral por equipo; filtros de deporte, e-sports, femenil/juvenil; margen con el 2º candidato |
| Resolución de mercado | `typeId` ∈ catálogo(sport, kind, period) y, si aplica, nombre de periodo |
| Selección | `odd.typeId` coherente con el lado; `competitorId` coherente con `selection.team`; línea exacta |
| Snapshot | `oddStatus == Open`; `market.sv`/línea igual; evento no terminado |
| Cupón | exactamente las selecciones esperadas (`odd.id`), `status == Ok`, precio dentro de política, monto igual, `betType` esperado, sin mensajes bloqueantes |

## Limpieza tras fallo

Cualquier fallo posterior a tocar el cupón (validación, cuota rechazada en modo optimista, suspensión,
error de red en el snapshot) **vacía el cupón** y añade el warning `BETSLIP_CLEARED`
(`QB_CLEAR_ON_FAILURE=0` para conservarlo y depurar).

## Reintentos

- GET idempotentes a la API: 2 reintentos con backoff.
- Escalera de fallbacks en el cupón (no son reintentos ciegos: cada escalón cambia de mecanismo).
- `PAGE_NOT_READY`: 1 recarga.
- No se reintenta nunca: `ACCESS_BLOCKED`, `CAPTCHA_OR_CHALLENGE`, `EVENT_AMBIGUOUS`, `INVALID_REQUEST`.

## Salud continua (fuera del camino crítico)

`BrowserSession` evalúa cada 30 s: SDK presente, shadow root, `onConnectionError` reciente, sesión,
desafío/bloqueo, modales, inactividad del SDK. El `preflight` de cada apuesta usa ese estado cacheado
(≤ 30 s) y solo sondea si está viejo o degradado.
