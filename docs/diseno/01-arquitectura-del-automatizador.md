# 01 · Arquitectura del automatizador (Playdoit Automation Engine)

## Contexto y límites

```text
┌──────────── Proyecto principal (otra máquina) ────────────┐
│ Telegram → OCR/extracción → Parser → Gestión de montos    │
│                                   │                       │
│                   BetRequest (JSON normalizado, v1)        │
└───────────────────────────────────┼───────────────────────┘
                                    ▼  HTTP localhost  ó  import en proceso (TS)
┌──────────────── quantumbet (este repo) ───────────────────┐
│                PLAYDOIT AUTOMATION ENGINE                 │
│                                                           │
│  Engine (cola FIFO, una apuesta a la vez por cupón)        │
│   ├─ Event Resolver ──── EventIndex (memoria) ◄─ IndexRefresher (segundo plano)
│   │                      └ fallback: SearchEvents          │
│   ├─ Market Resolver ─── MarketCatalog (sport×kind×period) │
│   │                      └ fallback: GetEventDetails       │
│   ├─ Selection Resolver  (lado + línea → oddId)            │
│   ├─ Price Check ─────── snapshot GetEventsByOdds + PricePolicy
│   ├─ Bet Slip Manager ── WsdkBridge (page.evaluate)        │
│   │                      toggleSelections → set({oddIds}) → UI (ARIA)
│   └─ Bet Validation ──── localStorage + eventos SDK + DOM del cupón
│                                                           │
│  BrowserSession: perfil persistente, página caliente,      │
│   salud (SDK, sesión, Cloudflare, modales, inactividad),   │
│   SafetyGuard (bloqueo de colocación)                      │
│  AltenarClient: HTTP keep-alive a la API pública de datos  │
│  Observabilidad: Trace por apuesta, logs, métricas JSONL   │
└───────────────────────────────────────────────────────────┘
                                    │
                                    ▼
                    Playdoit (cupón preparado, SIN confirmar)
                    → el usuario revisa y confirma manualmente
```

El motor **no sabe nada de Telegram, OCR ni estrategia**: recibe un `BetRequest` y devuelve un
`PrepareResult`. La gestión monetaria ya decidió el `stake` antes de llamarlo.

## Módulos (`src/`)

| Módulo | Responsabilidad | Depende de |
|---|---|---|
| `model/` | `BetRequest` (zod, v1), `PrepareResult`, tipos de dominio | — |
| `config/` | Configuración por entorno (`QB_*`) | — |
| `altenar/` | `AltenarClient` (endpoints públicos, timeouts, reintentos GET), tipos y enums de la API, conversión de cuotas | `observability` |
| `catalog/` | Normalización de nombres, alias, `EventIndex`, `IndexRefresher` | `altenar` |
| `resolver/` | `EventResolver`, `MarketCatalog`, `MarketResolver` (mercado + selección + línea) | `catalog`, `altenar` |
| `browser/` | `BrowserSession`, `WsdkBridge` (scripts en página), `SafetyGuard`, sondas (sesión, desafío, modales) | Playwright |
| `betslip/` | `SelectionBuilder`, `BetslipManager` (escalera de fallbacks), `BetslipValidator` (puro) | `browser` |
| `engine/` | `PlaydoitEngine` (orquestación, cola, reintentos), `PricePolicy`, `EngineError`/`ErrorCode` | todo lo anterior |
| `observability/` | `Trace`, logger, métricas | — |
| `service/` | Servidor HTTP (`POST /v1/bets/prepare`, `GET /v1/health`, …) | `engine` |
| `cli/` | `login`, `prepare-bet`, `serve`, `report` | `engine`, `service` |

## Flujo de una apuesta (camino caliente)

```text
prepare(bet)
 1. validate      BetRequestSchema.parse                              <1 ms
 2. preflight     sesión/SDK/desafío/modales (estado cacheado ≤ 30 s)  <1 ms (o ~20 ms si toca sondear)
 3. resolveEvent  EventIndex.match → (fallback SearchEvents + ingesta de la liga)
 4. resolveMarket MarketCatalog → mercados del evento en el índice → (fallback GetEventDetails)
 5. resolveSelection lado + línea → oddId
 6. snapshot      GetEventsByOdds(oddId)  ‖  vaciar cupón (en paralelo)
 7. priceCheck    estado Open, línea igual, PricePolicy(precio tip vs actual)
 8. addToBetslip  toggleSelections(snapshot) → validar → [fallback set({oddIds}) → validar → [fallback UI]]
 9. setStake      set({ betSlipStake: { value, betType: 0, index: 0 } }) → validar
10. expand        click en cabecera si data-open="false"
11. validate      BetslipValidator(expected, estado real)
12. READY         (nunca se pulsa el botón final)
```

Los pasos 8–11 se ejecutan en **un solo `page.evaluate`** cuando se usa la vía rápida, para ahorrar
round-trips CDP; cada sub-paso devuelve sus tiempos.

### Modo optimista (por defecto, `QB_OPTIMISTIC_ADD=1`)

Cuando la selección sale del índice (mercado principal), los pasos 6 y 8–10 se solapan: se añade al cupón
con los objetos del índice **mientras** llega el snapshot fresco. `READY` solo se devuelve tras verificar
estado, línea y precio con el snapshot; si algo falla, el cupón se vacía (`BETSLIP_CLEARED`). Medido:
p50 95 ms frente a 169 ms del modo estándar.

### Arranque

```text
start()
  ├─ índice: GetSportMenu → ligas configuradas → GetEventsByChamp ×N ‖ GetLivenow ‖ GetUpcoming   (~1 s)
  └─ navegador: perfil persistente → playdoit.mx → esperar SDK (12 s máx → recarga única) → salud  (~2 s)
  → pre-calentar cupón (añadir/abrir/vaciar una selección real: el panel se carga una sola vez) (~1 s)
```

### Vaciado tras fallo

Si una preparación falla después de tocar el cupón, el motor lo vacía (`QB_CLEAR_ON_FAILURE=1`, por
defecto) para que nunca quede visible una selección no verificada o rechazada.

## Estado mantenido "en caliente"

| Estado | Dónde | Refresco |
|---|---|---|
| Página Playdoit con SDK cargado | `BrowserSession` | Health cada 30 s; recarga solo si falla |
| Sesión del usuario | Perfil persistente (`.profile/`) | Sonda `initDetails` + eventos SDK |
| Índice de eventos + mercados principales | `EventIndex` | Ligas configuradas: 60 s · en vivo: 10 s |
| Conexiones HTTP | undici keep-alive | Ping con el refresco del índice |
| Actividad del SDK | `resumeActivity()` | Cada 5 min |
| `oddId` resueltos | `EventIndex` (mapa por clave de mercado) | Vida del evento |

## Concurrencia

- **Lecturas** (índice, snapshot, detalle) pueden ir en paralelo.
- **Mutaciones del cupón** se serializan en una cola FIFO (`Engine`): un cupón = una apuesta preparada.
- Preparar una nueva apuesta **reemplaza** la anterior (vacía el cupón) salvo `mode: "append"` (parlay,
  reservado para el futuro).

## Decisiones clave y alternativas

| Decisión | Alternativa descartada | Motivo |
|---|---|---|
| Resolver fuera del navegador (API pública) | Resolver navegando la UI | 10–30× más rápido, JSON estable |
| Índice local normalizado | Solo `SearchEvents` | Acentos, abreviaturas, e-sports, 10 resultados máx. |
| `toggleSelections` con snapshot | Solo `set({oddIds})` | 5 ms vs 40–220 ms; con fallback al público |
| Validar contra `localStorage` + eventos | Leer el DOM | Estado estructurado; el cupón colapsado no muestra detalles |
| Navegador con ventana + perfil persistente | Headless | Cloudflare bloquea headless; la sesión se conserva |
| Servicio HTTP local como frontera | Integración directa en el código Telegram | Aislamiento de procesos; el navegador vive aparte; lenguaje-agnóstico |
| TypeScript/Node | Python | Playwright Node es la implementación de referencia; el código en página es JS; el contrato HTTP/JSON Schema permite cliente en cualquier lenguaje |
