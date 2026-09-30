# QuantumBet

Sistema único que recibe apuestas de canales de Telegram, las interpreta (texto o captura), normaliza cada
selección, **arma singles y parlays en el cupón de Playdoit** y avisa por Telegram — **sin colocar nunca**:
la confirmación final es siempre humana. Además guarda memoria de cuotas, un registro diario y explora los
partidos de fútbol para análisis.

Integra en un solo proyecto TypeScript el antiguo *betbot* (Telegram, intérprete con visión, banca) y el
motor de Playdoit (resolución por API, cupón por SDK). Decisiones: [`docs/plan/00-plan-de-integracion.md`](docs/plan/00-plan-de-integracion.md).

```text
Telegram → intérprete (Claude) → normalizador de mercados → Bet {single|parlay, legs[]} → riesgo
        → motor: evento → mercado → selección exacta (todas las piernas a la vez) → cupón validado
        → READY / NO DISPONIBLE (con alternativas y última cuota conocida) → registro · aviso
```

- **Parlays de primera clase**: resolución concurrente, un solo snapshot, cupón en un paso, validación del
  estado real (modo Parlay, monto de combinada, momio combinado), la pierna exacta que falló.
- **Precisión antes que coincidencia**: nunca se cambia la selección pedida; si la línea no existe se
  informa qué hay disponible. La IA transcribe, el código decide el mercado; alias solo validados.
- **Rápido**: single p50 ~90 ms, parlay de 3 piernas p50 ~150 ms (motor, sitio real). Ver [`docs/performance.md`](docs/performance.md).

> ⚠️ Las casas de apuestas suelen prohibir herramientas automatizadas. El sistema mantiene la confirmación
> humana y no evade protecciones anti-bot, pero el riesgo para la cuenta existe.

## Requisitos

- Node.js ≥ 22.5 (usa `node:sqlite`)
- Chromium/Chrome: `npx playwright install chromium` o `QB_BROWSER_EXECUTABLE=/ruta/a/chrome`
  (con ventana: Cloudflare bloquea headless en playdoit.mx)
- Para Telegram: `TG_API_ID`/`TG_API_HASH` (my.telegram.org), un bot de @BotFather, `ANTHROPIC_API_KEY`

## Puesta en marcha

```bash
npm ci
npx playwright install chromium
cp .env.example .env            # completa Telegram, bot, Anthropic y banca
npm link                        # instala el comando `qb`

qb login                        # inicia sesión en Playdoit en la ventana del motor (tú, manualmente)
qb telegram login               # sesión propia de QuantumBet, SOLO LECTURA
qb telegram chats --buscar X    # tus chats; luego: qb telegram enable <id> [<id>…]
qb telegram test --chat <id> --limit 30   # práctica con historial, sin colocar
qb run                          # sistema completo 24/7
```

Envía `/start` a tu bot: si `TG_ADMIN_CHAT_ID` no está configurado te responde tu chat id. Para colocar tú
mismo desde la ventana del motor, arranca con `QB_BLOCK_PLACEMENT=0` (el motor sigue sin pulsar nunca el botón).

## Uso diario

```bash
qb status                         # salud, banca, resumen
qb bets                           # registro del día
qb bet <id>                       # detalle de una apuesta
qb failed                         # no disponibles y errores, con alternativas
qb football events --days 3       # partidos ordenados por relevancia
qb aliases pending                # equivalencias sugeridas por aprobar
qb prepare --text "Parlay: Monterrey ML, Over 2.5 Xolos-Atlas" --dry
```

Todos los comandos: [`docs/cli.md`](docs/cli.md). En Telegram: `/hoy`, `/estado`, `/fallidas`, `/siguiente`,
`/pausar`, `/reanudar` y botones ✅/❌/⏭ en cada tarjeta.

## Documentación

| | |
|---|---|
| [architecture](docs/architecture.md) | Flujo, módulos, decisiones |
| [parlays](docs/parlays.md) | Modelo, construcción en Playdoit, fallos por pierna, cupón retenido |
| [markets](docs/markets.md) | Catálogo por deporte, cómo añadir un mercado |
| [market-normalization](docs/market-normalization.md) | Niveles, gramática, alias y su ciclo de vida |
| [odds-memory](docs/odds-memory.md) | Qué se guarda, muestreo, última cuota conocida |
| [football-events](docs/football-events.md) | Explorador y ranking |
| [cli](docs/cli.md) | Comandos |
| [performance](docs/performance.md) | Mediciones y optimizaciones |
| [telegram](docs/telegram.md) | Fuente de solo lectura: frontera de seguridad, clasificador, contexto, OCR, práctica |
| [investigación](docs/00-indice.md) | Playdoit/Altenar: API, SDK, cupón, parlays, catálogo real |

## Tests

| Suite | Comando | Qué cubre |
|---|---|---|
| Unitarios (offline, fixtures reales) | `npm test` | modelo, parlays, catálogo, 125+ frases de normalización, resolvedores, disponibilidad, cupón, memoria de cuotas, registro, orquestador, riesgo, bot, ranking |
| Integración (API en vivo, solo lectura) | `npm run test:integration` | catálogo contra partidos reales de hoy, parlay de 3 piernas resuelto |
| E2E (navegador real, sin sesión) | `npm run test:e2e` | singles, parlay de 3 en modo Parlay, incompatibilidad mismo-evento, 0 peticiones de colocación |

## HTTP local

`POST /v2/bets/prepare[?hold=1]` (Bet v2 o v1 → BetResult) · `POST /v2/betslip/release` · `GET /v2/status` ·
`POST /v1/bets/prepare` (compatibilidad) · `GET /v1/health` · `GET /v1/metrics` · `GET /v1/schema`.

## Seguridad operativa

El código nunca interactúa con el botón de colocación (guard en el fallback UI); por defecto la ventana del
motor aborta los endpoints de colocación; el cupón se vacía si una preparación falla después de tocarlo;
sin evasión anti-bot. Detalle: [`docs/diseno/06-seguridad-operativa.md`](docs/diseno/06-seguridad-operativa.md).
