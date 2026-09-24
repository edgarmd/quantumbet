# QuantumBet · Playdoit Automation Engine

Módulo independiente de QuantumBet que recibe una **apuesta normalizada** (`BetRequest`), la resuelve
contra Playdoit y la deja **preparada en el cupón** — evento, mercado, selección, cuota verificada y
monto — **sin confirmarla nunca**. La confirmación final es siempre humana.

- **p50 95 ms** desde que llega la apuesta hasta el cupón validado (benchmark contra el sitio real;
  el camino por UI tarda ~3 s).
- Resuelve fuera del navegador (API pública de datos que usa el propio sportsbook) y muta el cupón a
  través de la **API pública del SDK de Altenar** que Playdoit embebe; sin navegación ni búsquedas visuales.
- Cada paso se valida contra el estado real (`localStorage` del SDK, eventos, DOM del cupón). Errores tipados.
- Frontera limpia: servicio HTTP local (cualquier lenguaje) o import TypeScript.

> ⚠️ Las casas de apuestas suelen prohibir en sus términos las herramientas automatizadas. Este motor
> mantiene la confirmación humana y no evade protecciones anti-bot, pero el riesgo para la cuenta existe.

## Cómo funciona (resumen)

```text
BetRequest ─► EventResolver (índice local en memoria, ~3 ms; fallback SearchEvents)
          ─► MarketResolver (catálogo deporte×mercado×periodo → oddId; fallback GetEventDetails)
          ─► snapshot de precio fresco (GetEventsByOdds, ~90 ms) ‖ añadir al cupón (toggleSelections, ~26 ms)
          ─► monto (set betSlipStake) ─► validar cupón ─► READY  (nunca se pulsa "Realizar apuesta")
```

Toda la investigación que respalda el diseño está en [`docs/`](docs/00-indice.md). Estado, resultados medidos y pendientes: [`PROGRESO.md`](PROGRESO.md).

## Requisitos

- Node.js ≥ 22
- Un Chromium/Chrome: `npx playwright install chromium` **o** `QB_BROWSER_EXECUTABLE=/ruta/a/chrome`
- El navegador corre **con ventana** (Cloudflare bloquea headless en playdoit.mx).

## Puesta en marcha

```bash
npm ci
npx playwright install chromium          # o exporta QB_BROWSER_EXECUTABLE
npm run login                            # abre el perfil persistente: inicia sesión TÚ, luego cierra
npm run serve                            # motor + servicio HTTP en http://127.0.0.1:8787
```

Preparar una apuesta:

```bash
curl -s -X POST http://127.0.0.1:8787/v1/bets/prepare -H 'content-type: application/json' \
  -d @examples/bet-ligamx-moneyline.json | jq '{status, error, resolved, betslip, timings}'
```

O desde la línea de comandos (deja el cupón preparado y la ventana abierta):

```bash
npm run prepare-bet -- examples/bet-ligamx-moneyline.json --keep-open
```

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run login` | Abre el perfil persistente para que inicies sesión manualmente |
| `npm run serve` | Arranca motor + servicio HTTP local |
| `npm run prepare-bet -- <bet.json> [--keep-open]` | Prepara una apuesta desde un archivo |
| `npm run prepare-bet -- --print-schema` | Imprime el JSON Schema de `BetRequest` |
| `npm run bench -- [n]` | Benchmark contra el sitio real (estándar vs optimista) |
| `npm run report [-- --days 7]` | Latencias, errores y fallbacks desde `logs/bets-*.jsonl` |
| `npm test` | Tests unitarios offline (fixtures reales capturados) |
| `npm run test:integration` | Checks en vivo de la API pública (solo lectura) |
| `npm run test:e2e` | Navegador real contra Playdoit, sin sesión, verifica que no se pide colocación |
| `npm run fixtures:refresh` | Recaptura fixtures (requiere actualizar expectativas de tests) |
| `npm run typecheck` | Comprobación de tipos |

## API HTTP

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/v1/bets/prepare` | `BetRequest` → `PrepareResult` (`READY` · `FAILED` · `REJECTED`) |
| `GET` | `/v1/health` | Navegador, SDK, sesión, índice, cola |
| `POST` | `/v1/betslip/clear` | Vacía el cupón |
| `GET` | `/v1/metrics` | Latencias de la sesión (p50/p90 por etapa) |
| `GET` | `/v1/schema` | JSON Schema de `BetRequest` |

Modelo de datos y ejemplos: [`docs/diseno/02-modelo-normalizado-de-apuesta.md`](docs/diseno/02-modelo-normalizado-de-apuesta.md).
Integración con el proyecto principal: [`docs/diseno/05-integracion.md`](docs/diseno/05-integracion.md).

## Configuración (variables de entorno)

| Variable | Defecto | Descripción |
|---|---|---|
| `QB_PROFILE_DIR` | `.profile` | Perfil persistente del navegador (sesión de Playdoit) |
| `QB_BROWSER_EXECUTABLE` | — | Ruta a Chrome/Chromium (si no, el de Playwright) |
| `QB_BLOCK_PLACEMENT` | `1` | Aborta endpoints de colocación en la ventana del motor. `0` para poder confirmar manualmente en esa ventana |
| `QB_OPTIMISTIC_ADD` | `1` | Añade en paralelo al snapshot (READY solo tras verificar) |
| `QB_CLEAR_ON_FAILURE` | `1` | Vacía el cupón si la preparación falla tras tocarlo |
| `QB_REQUIRE_LOGIN` | `0` | Si `1`, sin sesión → error `NOT_LOGGED_IN` (si no, warning) |
| `QB_USE_TOGGLE` / `QB_UI_FALLBACK` | `1` / `1` | Escalones de la escalera de fallbacks del cupón |
| `QB_WARM_BETSLIP` | `1` | Pre-calienta el panel del cupón al arrancar |
| `QB_PRICE_POLICY` / `QB_PRICE_POLICY_VALUE` | `any` | Política por defecto (`any`, `min_decimal`, `max_drop_pct`) si la apuesta no trae una |
| `QB_INDEX_LEAGUES` | Liga MX, Premier, LaLiga, … NFL, NBA, MLB, NHL | Ligas precargadas (nombres de Playdoit) |
| `QB_INDEX_SPORT_IDS` | `66,67,75,76,70,68` | Deportes para listas live/próximos |
| `QB_INDEX_LEAGUE_REFRESH_MS` / `…_LIVE_…` / `…_UPCOMING_…` | 60000 / 10000 / 120000 | Refresco del índice |
| `QB_HTTP_HOST` / `QB_HTTP_PORT` / `QB_HTTP_TOKEN` | 127.0.0.1 / 8787 / — | Servicio HTTP |
| `QB_LOG_DIR` / `QB_LOG_LEVEL` | `logs` / `info` | Logs y métricas |

Lista completa: [`src/config/config.ts`](src/config/config.ts) y [`.env.example`](.env.example).

## Seguridad operativa

1. El código nunca interactúa con `PlaceBetButton` (y un guard lo impide en el fallback UI).
2. Por defecto la ventana del motor **aborta** `placeWidget`, `placeToto`, `WidgetBetOperations/*`, `SkinConfig/*`.
3. El e2e verifica que no se pidió ningún endpoint de colocación.
4. El motor no gestiona credenciales; tú inicias sesión en `npm run login`.
5. Sin evasión anti-bot: desafío/bloqueo de Cloudflare → error tipado y parada.

Detalle: [`docs/diseno/06-seguridad-operativa.md`](docs/diseno/06-seguridad-operativa.md).

## Estructura

```text
src/
  model/          BetRequest (zod) y PrepareResult
  altenar/        cliente HTTP de la API pública, tipos, enums, cuotas
  catalog/        normalización de nombres, alias, índice de eventos y su refresco
  resolver/       resolvedor de eventos, catálogo de mercados, resolvedor de mercado/selección
  browser/        sesión persistente, helper en página, driver Playwright, SafetyGuard
  betslip/        contrato del driver, constructor de selecciones, validador del cupón
  engine/         orquestación, política de precio, errores tipados
  observability/  logger, traza por apuesta, métricas
  service/        servidor HTTP + JSON Schema
  cli/            login, serve, prepare-bet, report
tests/            unit (offline, fixtures reales) · integration (API en vivo) · e2e (sitio real)
tools/            fixtures, benchmark, scripts de investigación y diagnóstico
docs/             investigación y diseño
```
