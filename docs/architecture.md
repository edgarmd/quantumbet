# Arquitectura

QuantumBet es **un solo proyecto TypeScript y un solo proceso** (`qb run`) que integra lo que antes eran
dos sistemas: *betbot* (Python: Telegram, intérprete con visión, banca) y el *motor de Playdoit*
(TypeScript: resolución por API, cupón por SDK). El análisis y las decisiones de la fusión están en
[`archivo/plan/00-plan-de-integracion.md`](archivo/plan/00-plan-de-integracion.md).

## Flujo

```text
Telegram (GramJS, sesión propia, SOLO LECTURA — docs/telegram.md)
   │  clasificador · ventana de contexto · OCR local y triaje de imágenes · caché incremental
   ▼
Orquestador ── ¿texto sin apuesta? → ignorado · ¿complemento de una apuesta en revisión? → se fusiona
   │
   ▼
Intérprete (Claude, visión + structured outputs) ── extrae piernas tal como están escritas
   │                                              └── verificación adversarial independiente (en paralelo)
   ▼
Normalizador de mercados (determinista, por niveles) ── Leg canónica por pierna · alias validados
   │
   ▼
Bet v2 { type: single | parlay, legs[] } ── riesgo: gates + monto
   │
   ▼
Motor ── resolución concurrente por pierna (fuera de la cola del cupón)
   │       evento (índice local) → familia del mercado (índice → detalle cacheado) → selección EXACTA
   │     reglas de parlay (mismo evento, repetidas) → snapshot único → cupón en un paso → validación
   ▼
READY (cupón retenido hasta que el humano coloca / descarta / expira)
   │    UNAVAILABLE · REJECTED · FAILED  → piernas culpables + alternativas + última cuota conocida
   ▼
Registro (SQLite) · memoria de cuotas · tarjeta en Telegram (bot con botones)
```

## Módulos

| Carpeta | Responsabilidad |
|---|---|
| `app/` | `system.ts` (ensambla todo en un proceso), `orchestrator.ts` (flujo Telegram → cupón) |
| `telegram/` | frontera de seguridad (allow-list), fuentes (GramJS / fixtures), clasificador, contexto, patrones, pipeline, práctica |
| `ocr/` | OCR local (Vision de macOS) y triaje de imágenes |
| `interpret/` | cliente Claude, prompts, JSON Schema de salida, extracción → `Bet` |
| `markets/` | catálogo por deporte, reglas es/en, normalizador, diccionario semilla, jugadores |
| `model/` | vocabulario canónico (`market.ts`), `Bet` v2 y `BetRequest` v1 (`bet.ts`, `bet-v1.ts`), resultados |
| `resolver/` | evento, familia de mercado, selección exacta, reporte de disponibilidad |
| `engine/` | motor N piernas, reglas de parlay, política de precio, errores tipados |
| `betslip/` + `browser/` | contrato del cupón, validador N piernas, helper en página, sesión con ventana, SafetyGuard |
| `altenar/` | cliente de la API pública de datos (listados, detalle, snapshot, destacados, populares) |
| `catalog/` | normalización de nombres de equipos, alias de equipos, índice de eventos en memoria |
| `memory/` | memoria de cuotas (latest + historial muestreado) |
| `store/` | SQLite (`node:sqlite`, WAL, migraciones): apuestas, piernas, eventos, equipos, cuotas, alias, banca, mensajes |
| `risk/` | banca y límites (portado de betbot) |
| `notify/` | bot de Telegram (Bot API) o consola — la cuenta de usuario nunca escribe |
| `football/` | explorador de partidos y ranking |
| `present/` | textos compartidos por Telegram y CLI |
| `cli/` | `qb` |
| `service/` | HTTP local `/v1` (compatibilidad) y `/v2` |

## Decisiones y por qué

**Un solo lenguaje (TypeScript).** El camino crítico (resolución + cupón) ya estaba en TS, medido y con
tests; lo que aportaba betbot eran ~1 400 líneas de pegamento con equivalente directo en Node. Dos
lenguajes habrían significado dos modelos, dos configuraciones y dos bases de datos sincronizadas por HTTP.

**Un solo proceso.** El orquestador llama al motor en memoria (sin serializar) y todo comparte el índice
caliente, la caché de detalles y la memoria de cuotas. El HTTP local queda para integraciones y para que
la CLI hable con el proceso vivo.

**La IA transcribe, el código decide.** El LLM devuelve el texto del mercado *tal como lo escribió el
tipster* más una sugerencia; el mercado canónico lo decide un normalizador determinista con alias
validados. Si ambos discrepan, gana la duda (revisión humana). Así un cambio de comportamiento del modelo
no puede cambiar silenciosamente qué se apuesta.

**Resolución fuera de la cola, cupón dentro.** El cupón es un recurso único, pero resolver es de solo
lectura: cada apuesta empieza a resolverse al llegar, aunque otra esté ocupando el cupón. Cuando le toca,
armar el cupón cuesta ~100 ms.

**Nunca se coloca.** El motor no pulsa el botón final (guard + bloqueo de red por defecto). Para que el
usuario coloque desde la ventana del motor se arranca con `QB_BLOCK_PLACEMENT=0`; el sistema detecta la
colocación por los eventos del SDK y la registra como `PLACED`.

**SQLite embebido (`node:sqlite`).** Sin servidor ni dependencias nativas; WAL permite que la CLI lea
mientras `qb run` escribe. Las escrituras no críticas van por lotes fuera del camino crítico.

## Estados de una apuesta

```text
RECEIVED → NEEDS_REVIEW | UNRECOGNIZED | IGNORED | RISK_BLOCKED
         → READY | UNAVAILABLE | REJECTED | FAILED
READY    → PLACED | DISMISSED | EXPIRED | CHANGED | RELEASED
```

`UNAVAILABLE` (el mercado/línea/selección no se ofrece, está suspendida o no combina) se distingue de
`FAILED` (no se resolvió o hubo un error técnico) porque el registro diario los cuenta por separado.
