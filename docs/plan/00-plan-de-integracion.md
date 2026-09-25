# Plan de integración · betbot + QuantumBet → un solo sistema

Fecha: 2026-09-24 · Estado: **aprobado** (D1, D2, D3 y D6 decididos por el usuario el 2026-09-24; D4, D5 y D7 con el valor recomendado)

Este documento reúne el análisis de ambos repositorios, las decisiones de arquitectura y el plan de trabajo
detallado (archivo por archivo, con interfaces y criterios de aceptación) para que la implementación sea
mecánica y rápida. La investigación que lo respalda:

- [08 · Parlays en Playdoit](../investigacion/08-parlays-en-playdoit.md) (spike con navegador real, hoy)
- [09 · Catálogo real de mercados](../investigacion/09-catalogo-de-mercados.md) (feed en vivo, hoy)
- §9 de este documento: señales de relevancia para priorizar partidos (endpoints verificados hoy)

---

## 1. Análisis de los dos proyectos

### 1.1 betbot (`github.com/edgarmd/betbot`, Python 3.12, ~1 400 líneas + 14 tests)

| Módulo | Qué hace | Valor | Estado real |
|---|---|---|---|
| `telegram_listener.py` | Telethon (cuenta de usuario), varios canales, álbumes, descarga de fotos, dedup en SQLite, reconexión con backoff | **Alto** — no existe en QuantumBet | Funcional. Álbum con espera fija de 2.5 s (latencia en el camino crítico) |
| `interpreter.py` | Claude con visión: extracción estructurada (tool use) + **segunda pasada adversarial independiente** | **Alto** — no existe en QuantumBet | Funcional. Cliente síncrono dentro de código async (bloquea el event loop). Salida en texto libre (`market: "Total"`, `line: "Over 2.5"`) que no sirve directamente para resolver |
| `staking.py` | Staking plano %, tope absoluto, stop-loss diario/semanal, pausa por pérdidas consecutivas, kill switch | Medio | Funcional. **Bug**: `week_start_balance` nunca se reinicia al cambiar de semana. Las pérdidas consecutivas dependen de liquidación, que no existe |
| `confirmation.py` | Botones ✅/❌ en Telegram, `/estado`, `/pausar`, `/reanudar` | Medio | **No funciona como está**: una cuenta de usuario (Telethon) no puede enviar botones inline; solo los bots pueden |
| `orchestrator.py` | Pipeline completo, ventana de 180 s para "complementar" una apuesta con texto posterior | Medio (la lógica de flujo) | Funcional hasta la ejecución |
| `bookmakers/base.py` + `data/selectors/*.json` | Motor genérico por selectores CSS (buscar texto → click) | **Nulo** — superado | Nunca configurado (selectores de ejemplo). Abre y cierra un navegador por apuesta. Ruta de envío automático (`submit`) |
| `odds.py` | Americano/decimal/fraccional | Bajo — duplicado | QuantumBet ya tiene americano↔decimal |
| `db.py` | SQLite: mensajes procesados, apuestas, auditoría, banca | Medio | Funcional |
| `schemas.py` | `StructuredBet { bet_type, legs[] }` | Medio — ya pensaba en piernas | Texto libre, sin semántica de mercado |
| `deploy/` | launchd, systemd, Docker | Bajo | Docker no sirve: Playdoit exige navegador con ventana (Cloudflare) |

### 1.2 QuantumBet (`github.com/edgarmd/quantumbet`, TypeScript/Node 22, ~3 600 líneas + 91 tests)

| Módulo | Qué hace | Estado |
|---|---|---|
| `altenar/` | Cliente de la API pública de datos de Playdoit (keep-alive, reintentos, métricas) | Sólido, medido |
| `catalog/` | Normalización de nombres, alias de equipos, índice de eventos en memoria (~700 eventos) refrescado en segundo plano | Sólido |
| `resolver/` | Evento (puntuación + desambiguación + fallback búsqueda), catálogo de mercados, mercado/selección/línea | Sólido pero **una sola selección**; catálogo corto |
| `browser/` + `betslip/` | Sesión persistente con ventana, helper en página, API del SDK (`toggleSelections`/`set`), escalera de fallbacks, `SafetyGuard`, validador del cupón | Sólido pero el validador **exige exactamente 1 selección** |
| `engine/` | Cola FIFO, modo optimista, política de precio, timeout con cancelación, vaciado tras fallo | Sólido, p50 95 ms |
| `observability/` | Traza por etapas, JSONL, métricas, benchmark | Sólido |
| `service/` + `cli/` | HTTP local (`/v1/bets/prepare`…), `login`, `serve`, `prepare-bet`, `report` | Sólido |
| Persistencia | Solo JSONL de métricas | **Falta**: no hay memoria de apuestas, cuotas ni eventos |

### 1.3 Comparativa y veredicto por funcionalidad

| Funcionalidad | betbot | QuantumBet | Se queda |
|---|---|---|---|
| Recepción Telegram | ✅ | — | betbot (portado) |
| OCR/visión + verificación | ✅ | — | betbot (portado y adaptado al modelo normalizado) |
| Modelo de apuesta | `StructuredBet` (texto libre, piernas) | `BetRequest` v1 (semántico, 1 selección) | **Nuevo `Bet` v2**: semántico de QuantumBet + piernas de betbot |
| Resolución evento/mercado | selectores CSS genéricos (sin configurar) | API + índice + catálogo | QuantumBet |
| Cupón | clicks por selectores, abre navegador por apuesta | SDK, sesión caliente, validación real | QuantumBet |
| Colocación | envío automático opcional | **nunca** (confirmación humana) | QuantumBet (el usuario confirma en la ventana) |
| Cuotas | parse americano/decimal/fraccional | americano↔decimal | QuantumBet + parser fraccional |
| Banca/riesgo | ✅ | — | betbot (portado, bug corregido) |
| Persistencia | SQLite (apuestas, auditoría) | JSONL métricas | SQLite unificada y ampliada |
| Observabilidad/latencia | logs | trazas por etapa, bench | QuantumBet |
| Draftea | placeholder sin selectores | — | Fuera de alcance (ver §12) |

### 1.4 Qué se elimina por duplicidad

`betbot/bookmakers/*`, `data/selectors/*`, `scripts/login_capture.py` (reemplazado por `qb login`),
`betbot/odds.py`, `betbot/schemas.py`, `betbot/db.py`, `deploy/Dockerfile`, `deploy/docker-compose.yml`
y todo el código Python tras portarlo. Nada útil se pierde: cada pieza con valor tiene destino en §4.

---

## 2. Decisión principal: un solo proyecto en TypeScript

**Recomendación: portar betbot a TypeScript dentro de QuantumBet y eliminar Python.**

Por qué:

1. **El camino crítico ya está en TS** (resolución, cupón, SDK) con 91 tests y latencia medida. Portarlo a
   Python sería reescribir la parte más difícil y probada para ganar nada.
2. **Lo que aporta betbot es pegamento** (~1 400 líneas): listener, llamada al LLM, staking, SQLite.
   Todo tiene equivalente directo y maduro en Node: GramJS (`telegram` 2.26), `@anthropic-ai/sdk`,
   `node:sqlite` (incluido en Node 22, verificado en esta máquina).
3. **Dos lenguajes = dos modelos, dos configs, dos bases de datos, dos procesos**, justo lo que se quiere
   evitar. Con un solo proceso el orquestador llama al motor en memoria (sin HTTP, sin serializar) y comparte
   índice, caché y memoria de cuotas.
4. Un proceso de larga duración con navegador caliente es el modelo correcto para latencia baja.

El servicio HTTP se mantiene para integraciones externas y para que la CLI hable con el proceso vivo.

Repositorio resultante: `edgarmd/quantumbet` como proyecto único (ver decisión abierta D2 en §12).

---

## 3. Arquitectura unificada

```text
                        ┌──────────────────── proceso único `qb run` ─────────────────────┐
Telegram ─► telegram/listener ─► app/orchestrator ─► interpret/ (LLM extrae) ─► markets/normalizer
 (GramJS)   álbumes, dedup        cola por mensaje        │            (LLM verifica ‖ en paralelo)
                                                           ▼
                                                  Bet v2 { type, legs[] }
                                                           │  risk/ (gates, monto)
                                                           ▼
                                   engine/ ── resolveLegs (concurrente, por pierna)
                                     │         ├─ resolver/event      (índice local ~3 ms)
                                     │         ├─ resolver/market     (familia de cuotas: índice → detalle cacheado)
                                     │         └─ resolver/selection  (exacta o AvailabilityReport)
                                     │      ── parlay checks (mismo evento, duplicados)
                                     │      ── snapshot único GetEventsByOdds(todas) ‖ cupón optimista
                                     │      ── betslip: toggleSelections([...]) → betType → monto → validar
                                     ▼
                         READY / UNAVAILABLE / FAILED / REJECTED  ──► store/ (SQLite)  ──► notify/ (Telegram)
                                     │                                   ▲
                         slip lock hasta que el humano coloca/descarta   │ memory/odds (observa todo lo que ve)
                                                                         │ football/ explorer (eventos + ranking)
CLI `qb …` ─────────── lee SQLite directamente (consultas) · habla con el proceso vivo por HTTP (acciones)
```

### 3.1 Estructura de carpetas (destino)

```text
src/
  app/            orchestrator.ts (pipeline), main.ts (arranque de `qb run`), slip-lock.ts
  telegram/       listener.ts (GramJS), album-buffer.ts, bet-text.ts (looks_like_bet_text)
  notify/         notifier.ts (interfaz), bot-api.ts (Bot API por fetch, botones), saved-messages.ts, cards.ts (formato)
  interpret/      interpreter.ts (extracción + verificación), prompts.ts, tools.ts (JSON schema de la herramienta), to-bet.ts
  model/          bet.ts (Bet v2, zod), bet-v1.ts (BetRequest v1 + adaptador), result.ts, market.ts (kinds, periods, sides)
  markets/        catalog/{soccer,tennis,basketball,us-sports,index}.ts, normalizer.ts, rules.ts, text.ts, player.ts
  resolver/       event-resolver.ts (existente, recibe Leg), market-resolver.ts (familias), selection-resolver.ts, availability.ts
  engine/         engine.ts (N piernas), parlay.ts, price-policy.ts, errors.ts
  betslip/        driver.ts, selection-builder.ts, betslip-validator.ts (N piernas, betType)
  browser/        session.ts, page-helper.ts (betType, monto múltiple, totales), playwright-driver.ts, safety.ts
  altenar/        client.ts (+ topEvents, highlights, popularBets, favouriteChamps, upcoming paginado), details-cache.ts
  catalog/        event-index.ts, index-refresher.ts, normalize.ts, aliases.ts (semilla de equipos)
  store/          db.ts (node:sqlite, WAL, migraciones), migrations.ts, bets.ts, events.ts, odds.ts, aliases.ts, bankroll.ts, messages.ts
  memory/         odds-memory.ts (mapa caliente + escritura por lotes fuera del camino crítico)
  risk/           staking.ts (portado de betbot)
  football/       explorer.ts, ranking.ts, league-tiers.ts
  observability/  logger.ts, trace.ts, metrics.ts
  service/        http-server.ts (/v1 compat + /v2)
  cli/            qb.ts (entrada única, node:util parseArgs), commands/*.ts, format.ts (tablas/ANSI sin dependencias)
```

Dependencias nuevas (solo 2): `telegram` (GramJS), `@anthropic-ai/sdk`. SQLite con `node:sqlite` (sin
nativos). CLI sin frameworks (`node:util.parseArgs`). Si `node:sqlite` diera problemas, `store/db.ts` es la
única pieza que cambiaría (a `better-sqlite3`).

---

## 4. Modelo normalizado `Bet` v2 (el corazón del cambio)

Principio: **apuesta = una o varias selecciones**. Un single es un parlay de una pierna a efectos de
resolución; lo que cambia es cómo se arma el cupón (`betType`) y dónde vive el monto.

```ts
// src/model/market.ts
export const BET_TYPES = ['single', 'parlay'] as const;          // futuro: 'system', 'bet_builder'
export const SPORTS = ['soccer', 'basketball', 'tennis', 'american_football', 'baseball', 'ice_hockey'] as const;
export const PERIODS = ['full_game', 'regulation', 'first_half', 'second_half', 'q1', 'q2', 'q3', 'q4',
  'first_period', 'set_1', 'set_2', 'set_3', 'set_4', 'set_5'] as const;   // v1 'first_set' → 'set_1'
export const MARKET_KINDS = [
  'moneyline', 'match_result', 'double_chance', 'draw_no_bet',              // resultado
  'total', 'handicap', 'euro_handicap', 'team_total', 'set_handicap',       // líneas
  'btts', 'odd_even', 'correct_score', 'ht_ft', 'result_btts', 'result_total', 'total_btts',
  'clean_sheet', 'win_to_nil', 'corners_total', 'cards_total',
  'goalscorer', 'player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_pra',
  'player_milestone', 'player_games_total', 'player_wins_set',
] as const;
export const SIDES = ['home', 'away', 'draw', 'over', 'under', 'yes', 'no', 'odd', 'even',
  'home_or_draw', 'home_or_away', 'draw_or_away', 'first', 'last', 'anytime'] as const;

// src/model/bet.ts
interface Leg {
  sport: SportKey;
  league?: string;
  event: { home?: string; away?: string; participants?: string[]; startTime?: string; live?: boolean };
  market: { kind: MarketKind; period: Period /* default full_game */; team?: 'home' | 'away'; player?: string };
  selection: { side?: Side; team?: string; line?: number; player?: string; value?: string /* "2:1", "home/home", "10+" */ };
  odds?: { format: 'american' | 'decimal'; value: number };
  raw?: { event?: string; market?: string; selection?: string; odds?: string };   // tal como lo escribió el tipster
  hints?: { eventId?: number; oddId?: number; champId?: number };
  normalization?: { source: 'hint' | 'structured' | 'alias' | 'llm' | 'fuzzy'; confidence: number; aliasIds?: number[]; notes?: string[] };
}
interface Bet {
  version: 2;
  requestId: string;
  receivedAt?: string;
  type: 'single' | 'parlay';          // single ⇔ legs.length === 1; parlay ⇔ 2..30
  legs: Leg[];
  odds?: { format: 'american' | 'decimal'; value: number };   // cuota total del tip (parlay) si la trae
  stake?: { amount: number; currency?: 'MXN' };
  pricePolicy?: { mode: 'any' | 'min_decimal' | 'max_drop_pct'; value?: number };  // por pierna y sobre el total
  source?: { channel?: string; messageIds?: string[]; rawText?: string; imagePaths?: string[] };
  meta?: { confidence?: number; ambiguities?: string[] };
}
```

Reglas zod (superRefine): coherencia `type`/`legs.length`; por pierna las mismas de v1 (línea obligatoria
en mercados de línea, lado over/under en totales, jugador obligatorio en mercados de jugador, `value` en
marcador exacto/HT-FT); en parlay, `oddId` repetido → inválido.

**Compatibilidad**: `bet-v1.ts` conserva `BetRequestSchema` y `fromV1(req) → Bet` (single). `POST /v1/bets/prepare`
sigue devolviendo el `PrepareResult` v1 (derivado de la pierna 0) → los 91 tests actuales siguen valiendo.
`EventResolver.resolve` pasa a recibir una `Leg` (mismos campos que ya usa).

### 4.1 Resultado v2

```ts
type BetStatus = 'READY' | 'UNAVAILABLE' | 'FAILED' | 'REJECTED';
interface PrepareResultV2 {
  requestId: string; type: 'single' | 'parlay'; status: BetStatus;
  legs: LegOutcome[];                      // SIEMPRE una por pierna, aunque falle otra
  failedLegs: number[];                    // índices exactos de las piernas que fallaron
  error?: EngineErrorJSON;                 // primer error bloqueante (con leg)
  combined?: { priceDecimal: number; priceAmerican: number; tipDecimal?: number; deltaPct?: number };
  betslip?: BetslipView & { betType: 0 | 1 | 2; totals?: { oddsText?: string; stake?: number; potentialWin?: number } };
  warnings: Warning[]; timings: Timings; attempts: { retries: number; fallbacks: string[] }; finishedAt: string;
}
interface LegOutcome {
  index: number;
  status: 'RESOLVED' | 'UNAVAILABLE' | 'NOT_FOUND' | 'AMBIGUOUS' | 'SUSPENDED' | 'INCOMPATIBLE' | 'REJECTED' | 'ERROR';
  resolved?: ResolvedBet;                  // forma actual (event, market, selection, tip, source)
  error?: EngineErrorJSON;
  availability?: AvailabilityReport;       // §6
}
```

`UNAVAILABLE` (mercado/línea/selección no ofrecida, suspendida, evento cerrado) se distingue de `FAILED`
(no resuelto, ambiguo, error técnico) porque el registro diario los cuenta por separado.

---

## 5. Parlays

Diseño derivado del spike ([08](../investigacion/08-parlays-en-playdoit.md)):

1. **Resolver todas las piernas en paralelo** (`Promise.all`), sin cortocircuito: si fallan dos, se
   informan las dos. Lectura pura: no toca el cupón.
2. **Chequeos de combinabilidad antes del cupón** (`engine/parlay.ts`, función pura):
   mismo `eventId` en dos piernas → `PARLAY_INCOMPATIBLE` en ambas; mismo `oddId` → inválido; > 30 piernas;
   cuota por pierna < 1.01.
3. Si alguna pierna no está `RESOLVED` → el parlay **no se arma** (nunca un parlay reducido). Estado
   `UNAVAILABLE` o `FAILED` según la causa; todas las piernas quedan registradas con sus cuotas.
4. **Un solo snapshot** `GetEventsByOdds(oddIds[])` (~95 ms, igual que para una). Por pierna: estado abierto,
   línea exacta, política de precio. Cuota combinada = producto; política sobre el total si el tip la trae.
5. **Cupón en un paso**: `toggleSelections([...])` (modo optimista en paralelo al snapshot, como hoy) →
   `set({ betSlipType: 1 })` → `set({ betSlipStake: { value, betType: 1, index: 0 } })` → expandir → leer.
   Respaldo: `set({ oddIds: [...] })` (orden no garantizado: la validación compara conjuntos). El fallback
   por UI queda solo para singles.
6. **Validación del cupón para N piernas** (`betslip-validator.ts`): mismo conjunto de `oddId` y mismo
   número; `betType === 1`; por pierna tipo de mercado, `sv`, estado y precio; monto en `betStakes.multiple`;
   "Momios" del panel ≈ producto (aviso si difiere); mensajes (`not_combinable` → identifica piernas por
   evento repetido o marca el parlay entero). Si con ≥2 selecciones el SDK queda en `betType 2` → `PARLAY_INCOMPATIBLE`.
7. **Cambio de cuota**: por pierna (`ODDS_CHANGED` con índice) y total. Con el cupón READY, el SDK sigue
   consultando precios; el motor se suscribe a `onOddsChangeDataReceived` y notifica "pierna 2: 1.85 → 1.72".
8. **Fallo de una pierna tras tocar el cupón** (suspendida al validar, etc.) → se vacía el cupón completo
   y el resultado indica la pierna exacta.

Cambios en `page-helper.ts`: `readSlip()` devuelve `betType`, `multipleStake`, `totals` (textos de
`TotalsValue`/`TotalWinValue`) y selecciones; `prepare()` acepta `betType` y fija monto en el almacén correcto.

### 5.1 Slip lock (problema real del flujo que hay que resolver)

El cupón es un recurso único y la confirmación es humana: si llega otra apuesta mientras la anterior está
READY esperando al usuario, prepararla **borraría** la anterior. Solución:

- Una apuesta READY **retiene el cupón** hasta: el usuario la coloca (evento del SDK `onBetAccepted`/
  `onBetPlacement` observado pasivamente → estado `PLACED`), la descarta (cupón vaciado por el usuario →
  `DISMISSED`), comando `/siguiente` o `qb next`, o expira (`QB_SLIP_HOLD_MS`, p. ej. 120 s → `EXPIRED`, se notifica).
- Mientras tanto las apuestas siguientes **se resuelven por adelantado** (piernas, oddIds, disponibilidad)
  y quedan en cola; cuando se libera el cupón, armarlas cuesta ~50–150 ms.
- Para que el usuario pueda colocar en la ventana del motor se arranca con `QB_BLOCK_PLACEMENT=0`
  (decisión explícita, como hoy). El motor sigue sin pulsar nunca el botón.

---

## 6. Mercados, normalización y resolución

### 6.1 Catálogo (`src/markets/catalog/*.ts`)

Una entrada por mercado canónico × periodo, generalizando el `MarketSpec` actual:

```ts
interface MarketSpec {
  sport: SportKey; kind: MarketKind; period: Period; team?: 'home' | 'away';
  typeIds: number[]; namePattern?: RegExp;             // cuartos / sets comparten typeId
  sides: Partial<Record<Side, number[]>>;               // side → odd.typeId
  line?: 'total' | 'handicap' | 'euro_handicap' | 'milestone';
  player?: boolean;                                     // jugador en el nombre de la cuota/mercado
  valueParser?: 'score' | 'ht_ft' | 'combo';            // selección por valor
  inIndex?: boolean;                                    // aparece en listados (camino rápido)
  priority: 'P0' | 'P1' | 'P2';
  labels: { es: string[]; en: string[] };               // nombres de Playdoit (para mostrar y sembrar alias)
}
```

Contenido: tablas de [09](../investigacion/09-catalogo-de-mercados.md). Alcance de esta fase: **todo P0 y P1**
de fútbol, tenis y básquet; NFL/MLB/NHL conservan lo que ya hay.

### 6.2 Normalización por niveles (`src/markets/normalizer.ts`)

Entrada: pierna con `raw` (texto del tipster) y, si existe, la sugerencia estructurada del LLM.
Salida: `market` + `selection` canónicos + `normalization { source, confidence, notes }` o `MARKET_UNRECOGNIZED`.

| Nivel | Qué hace | Se usa para preparar |
|---|---|---|
| 1 · ID | `hints.oddId` / `eventId` del origen | Sí (se valida consistencia, como hoy) |
| 2 · Estructurado | Campos semánticos ya dados (API/LLM), validados contra el texto crudo con las reglas | Sí si el texto los respalda |
| 3 · Texto normalizado | minúsculas, sin acentos, `2,5→2.5`, `o2.5→over 2.5`, `1T/HT/1H/PT→first_half`, `Q1/1C→q1` | Sí |
| 4 · Alias validados | tabla `aliases` (solo `validated`) + reglas gramaticales por deporte (`(más de|over|o|altas) N` → over N) | Sí |
| 5 · Fuzzy controlado | solo nombres de equipo/jugador (umbral + margen de ambigüedad, ya existe) y frases de mercado a distancia ≤1 en tokens ≥5 letras | **Nunca por sí solo**: crea alias *sugerido* y marca la apuesta para revisión |
| 6 · No encontrado | `MARKET_UNRECOGNIZED` con el texto crudo; se registra como alias *desconocido* | No |

Regla de oro: **si el LLM y el normalizador determinista discrepan, gana la duda** (revisión humana).
Ambigüedad típica que el normalizador resuelve por contexto: "Over 2.5" sin palabra de mercado → `total`
del deporte (goles/puntos/juegos); "+1.5" con equipo → `handicap`; "ML" en fútbol → `moneyline` (lado sin
empate) — en fútbol "gana" = 1X2 del lado (typeId 1), no DNB.

### 6.3 Alias y aprendizaje controlado

Tabla `aliases(scope: market|team|player|league, sport, phrase_norm, target_json, status: unknown|suggested|validated|rejected, source: seed|llm|fuzzy|manual, hits, first_seen, last_seen, example_bet_id)`.

- Semilla `validated`: labels del catálogo (es/en) + diccionario curado (ML, 1X2, DC, DNB, AH, BTTS/GG/NG,
  altas/bajas, córners/tiros de esquina, tarjetas, pts/reb/ast/PRA, juegos/sets…) + alias de equipos actuales.
- Se crean `suggested`: frase que el LLM estructuró pero ningún alias validado cubre; equipo resuelto por
  fuzzy con puntuación alta; frase desconocida (`unknown`) vista varias veces.
- **Solo `validated` participa en la resolución automática.** Promoción explícita: `qb aliases approve <id>`
  (o desde Telegram). Rechazo: `qb aliases reject <id>`.

### 6.4 Resolución: mercado → selección → disponibilidad

Se divide el `MarketResolver` actual en dos piezas (la segunda es pura y fácil de testear):

- `market-resolver.ts`: con el spec, busca **la familia completa** de cuotas del mercado en el evento
  (índice → `GetEventDetails` con caché de 3 s prematch / 1 s live y deduplicación de peticiones en vuelo).
  Devuelve todas las opciones parseadas `{ oddId, side, line, player, value, price, status, marketId, sv }`.
- `selection-resolver.ts`: elige **la opción exacta** (lado + línea + jugador/valor; lado desde el equipo
  nombrado como hoy). Si no existe → `AvailabilityReport`:

```ts
interface AvailabilityReport {
  event: { id: number; name: string };
  marketFound: { typeId: number; name: string } | null;
  requested: { kind: MarketKind; period: Period; side?: Side; line?: number; player?: string; label: string }; // "Over 3.5"
  reason: 'MARKET_NOT_OFFERED' | 'LINE_NOT_OFFERED' | 'SELECTION_NOT_OFFERED' | 'PLAYER_NOT_FOUND' | 'SUSPENDED' | 'EVENT_CLOSED';
  available: Array<{ label: string; side?: Side; line?: number; priceDecimal: number; priceAmerican: number; oddId: number; open: boolean }>;
  lastKnown?: { priceDecimal: number; open: boolean; observedAt: string; oddId: number };   // memoria de cuotas
}
```

**Nunca se sustituye la selección pedida.** Las alternativas solo se muestran (Telegram, CLI, BD).

Jugadores (`markets/player.ts`): parseo de `"Nombre (EQ) Más De 15.5"`, coincidencia por apellido +
nombre/inicial con umbral alto y margen de ambigüedad; ambiguo → `AMBIGUOUS` con candidatos.

---

## 7. Memoria de cuotas y almacén (`store/`, `memory/`)

SQLite en `data/quantumbet.sqlite3`, WAL, migraciones por `PRAGMA user_version`.

```sql
processed_messages(channel_id, message_id, group_id, processed_at, bet_id, PRIMARY KEY(channel_id, message_id))
bets(id PK, created_at, day /* fecha local CDMX, indexada */, status, type, legs_count, source_channel,
     source_message_ids, raw_text, image_paths, confidence, stake, tip_odds, combined_odds, error_code,
     error_leg, prepare_ms, e2e_ms, data_json)
bet_legs(bet_id, idx, sport, league, event_text, market_kind, period, side, line, team, player, raw_market,
         raw_selection, tip_odds, status, event_id, market_type_id, odd_id, price, error_code,
         availability_json, normalization_source, PRIMARY KEY(bet_id, idx))
actions_log(id PK, bet_id, ts, stage, detail_json)
events(event_id PK, sport, sport_id, champ_id, league, category, home, away, home_id, away_id, start_time,
       status, market_count, flags_json /* top, highlight, popular, stream, stats */, first_seen, last_seen)
teams(competitor_id PK, sport, name, norm, abbreviation, events_seen, first_seen, last_seen)
odds_latest(odd_id PK, event_id, market_type_id, market_kind, period, side, line, player, name, price, status, observed_at)
odds_history(id PK, odd_id, event_id, market_type_id, side, line, player, price, status, observed_at, source)
aliases(...)                         -- §6.3
bankroll_ledger(...)                 -- portado de betbot + week_start_date (corrige el bug semanal)
```

`OddsMemory`:
- Mapa caliente `oddId → {price, status}`; `observe(payload, source)` compara y encola solo **cambios**.
- `odds_latest` se actualiza en cada cambio. `odds_history` guarda: todo lo relacionado con apuestas
  (familia completa del mercado de cada pierna, en cada intento) + muestreo del resto (un punto por cuota
  como máximo cada `QB_ODDS_HISTORY_SAMPLE_MS`, p. ej. 15 min). Así no se escriben millones de filas al día.
- `lastKnown(eventId, typeId, side, line, player?)` busca por clave semántica (no solo por `oddId`).
- Escritura por lotes en una transacción, programada con `setImmediate`, **fuera del camino crítico**.
- Fuentes: cada refresco del índice, cada detalle consultado, cada snapshot de apuesta.

---

## 8. Registro diario y CLI

Entrada única `qb` (alias `quantumbet`), `node:util.parseArgs`, sin dependencias. Las consultas leen SQLite
directamente (no hace falta el proceso vivo); las acciones usan el HTTP local del proceso vivo o arrancan el
motor en el propio comando si no hay proceso.

| Comando | Qué hace |
|---|---|
| `qb run` | Sistema completo: Telegram + intérprete + motor + HTTP |
| `qb serve` | Motor + HTTP (sin Telegram) |
| `qb login` · `qb telegram login` | Sesión de Playdoit (perfil persistente) · sesión de Telegram (StringSession) |
| `qb status` | Salud (navegador, SDK, sesión, índice, Telegram, cola, slip lock) + resumen del día |
| `qb bets [today\|--date D] [--failed]` | Registro diario (formato abajo) |
| `qb bet <id>` | Detalle: piernas, resolución, cuotas, alternativas, última cuota conocida, tiempos por etapa |
| `qb failed [--date D]` | No disponibles y errores con alternativas |
| `qb prepare <bet.json> \| --text "…"` | Prepara desde JSON (v1/v2) o desde texto (pasa por el intérprete) |
| `qb next` | Libera el cupón (siguiente apuesta de la cola) |
| `qb odds <evento\|eventId> [--market total]` | Memoria de cuotas de un evento (actual + historial) |
| `qb football events [--date D] [--days 3] [--league X] [--top 40] [--all] [--explain] [--json\|--csv]` | Explorador de partidos (§9) |
| `qb aliases [pending\|list\|approve <id>\|reject <id>\|add …]` | Gestión de alias |
| `qb markets [soccer\|tennis\|basketball]` | Catálogo soportado |
| `qb pause\|resume` · `qb report` · `qb bench [--parlay 3]` | Riesgo · latencias · benchmark |

Formato de `qb bets today` (una consulta indexada por `day`; ANSI solo si es TTY):

```text
QUANTUMBET — 25 SEP 2026

Apuestas recibidas     24
Preparadas             19
Parlays                15
Singles                 9
No disponibles          3
Errores                 2
────────────────────────────
Últimas apuestas

✓ 10:31  Parlay 3 selecciones        +595   142 ms
✓ 10:34  Single — Over 2.5           1.72    96 ms
⚠ 10:41  Over 3.5 — no disponible    (Over 2.5 @ 1.65 · Under 3.5 @ 1.85)
✗ 10:52  Parlay 2 — pierna 2: evento no encontrado
```

---

## 9. Explorador de partidos de fútbol y ranking

Verificado hoy en el feed (todo público y de solo lectura):

| Señal | Endpoint | Qué indica |
|---|---|---|
| Eventos destacados por el operador | `widget/GetTopEvents?sportId=66` (15) · `widget/GetHighlights` (20) | Curación del propio Playdoit (Liga de Naciones, Liga MX…) |
| Apuestas populares | `widget/GetPopularBets` | Dónde apuesta la gente |
| Ligas favoritas del operador | `widget/GetFavouritesChamps` | Liga MX, NFL, MLB, Champions… |
| Orden del menú | `widget/GetSportMenu` (categorías y ligas **ordenadas**: Mundo, México, Europa, España, Inglaterra…) | Relevancia curada por liga |
| Profundidad de mercados | `event.mc` (Liga de Naciones ~410, Liga MX ~300, U20 China ~20) | Correlaciona fuerte con importancia |
| Todos los próximos | `widget/GetUpcoming?sportId=66&eventCount=100&page=N` (9 páginas ≈ 900 eventos, ~200 ms c/u) | Universo |
| Historial propio | tablas `events`/`teams`/`bets` de QuantumBet | Crece con el uso (0 al principio) |

Puntuación transparente 0–100 (`--explain` muestra cada componente; lo que no existe no suma):
top event +25 · highlight +15 · popular +10 · liga favorita +10 · nivel de liga (lista editable
`league-tiers.ts`: T1 +30, T2 +18, T3 +8; si no está listada, orden del menú hasta +10) · profundidad
`mc` (log, hasta +20) · historial propio (equipos vistos/apostados, hasta +10). Marcas (no puntos inventados):
juveniles (Sub-/U\d\d), femenil, reservas, amistosos. E-sports/virtuales excluidos siempre.

Salida agrupada por fecha (hora CDMX), ordenada por puntuación: hora, liga, partido, puntuación, `mc`,
1X2 y Más/Menos 2.5 (americano). Todo se guarda en `events` + `odds_latest` → base para
`qb football analyze --date …` en una fase posterior (no se construye modelo de predicción ahora).

---

## 10. Orquestador, Telegram, intérprete y riesgo (portados de betbot)

- **Listener (GramJS)**: cuenta de usuario (necesaria para leer canales), `StringSession` en `data/`,
  varios canales, dedup en `processed_messages`, reconexión automática. Álbumes: evento `Album` de GramJS
  o debounce de 500 ms con tope de 2.5 s (en vez de la espera fija actual). Las fotos se pasan al LLM
  **desde memoria** y se guardan a disco en segundo plano.
- **Intérprete**: herramienta de extracción nueva que devuelve piernas casi-v2: `sport` (enum), liga,
  equipos, `market_text`/`selection_text` crudos, línea, momio exacto, sugerencia estructurada
  (`kind/period/side/team/player` en enums), confianza y dudas. El normalizador determinista (§6.2) produce
  el `market`/`selection` final. Cliente asíncrono, *prompt caching* del sistema + herramientas.
- **Verificación en paralelo** (`QB_VERIFY_MODE=parallel|sequential|off`, defecto `parallel`): la segunda
  pasada adversarial corre mientras el motor resuelve y arma el cupón; la notificación READY sale solo
  cuando la verificación pasa. Si encuentra discrepancias → cupón vaciado, apuesta `NEEDS_REVIEW`, mensaje
  con las discrepancias y `/preparar <id>` para forzar. Ahorra una llamada entera al LLM en el camino crítico.
- **Complemento de apuesta** (texto posterior dentro de 180 s): se conserva la lógica de betbot.
- **Notificaciones** (`notify/`): tarjetas READY (piernas, cuotas, total, monto, latencia), UNAVAILABLE
  (pedido vs. disponible + última cuota conocida), FAILED. Canal admin por **Bot API** (token de BotFather,
  `fetch` + long polling, botones ✅ Preparar / ❌ Descartar / 🔁 Reintentar) — los botones no funcionan desde
  una cuenta de usuario. Sin token: comandos de texto en Mensajes Guardados (`/ok 12`, `/hoy`, `/siguiente`).
  Comandos: `/estado`, `/hoy`, `/pausar`, `/reanudar`, `/siguiente`, `/reintentar <id>`.
- **Riesgo** (`risk/staking.ts`): gates antes de preparar (pausa, stop-loss), monto plano % con topes;
  corrección del reinicio semanal; saldo en vivo desde la página de Playdoit como mejora posterior
  (hoy `BANKROLL_FALLBACK`). Si el tip trae monto explícito o unidades, ver D7.
- **Eliminado**: `AUTO_EXECUTE`/`submit`/`STOP_BEFORE_FINAL_SUBMIT`. "Automático" pasa a significar
  *preparar sin pedir permiso*; colocar es siempre del humano.

Configuración: un solo `src/config/config.ts` + `.env` que reúne las variables `QB_*` actuales y las de
betbot (`TG_*`, `ANTHROPIC_*`, banca). Las de betbot conservan nombre para no romper `.env` existentes.

---

## 11. Rendimiento

Presupuesto medido hoy (single): p50 95 ms motor. Objetivos nuevos:

| Tramo | Objetivo p50 | Cómo |
|---|---:|---|
| Parlay 3 piernas, mercados de cabecera (motor) | < 180 ms | resolución concurrente, **un** `GetEventsByOdds`, `toggleSelections` único en paralelo al snapshot |
| Parlay con 1 pierna de detalle (props, líneas alternativas) | < 350 ms | detalles en paralelo, caché + dedupe en vuelo |
| Preflight | 0 ms en camino crítico | en paralelo con la resolución (hoy es secuencial) |
| Telegram → READY (imagen) | extracción LLM + motor | verificación en paralelo, imagen en memoria, sin espera fija de álbum, prompt caching |
| Escrituras SQLite | 0 ms en camino crítico | lotes con `setImmediate` |
| Apuesta en cola con cupón retenido | ~50–150 ms al liberarse | resolución adelantada (§5.1) |

Medición: trazas con etapas por pierna (`resolveEvent[1]`, `resolveMarket[2]`…), desglose extremo a extremo
(descarga, LLM extracción, normalización, motor, verificación), `qb bench --parlay 3|5`, `qb report` con p50/p90
por tipo de apuesta. Después de medir, optimizar solo lo que el perfil señale.

---

## 12. Decisiones

| # | Decisión | Resultado |
|---|---|---|
| D1 | Lenguaje del sistema unificado | ✅ **TypeScript** y eliminar Python (§2) — decidido |
| D2 | Repositorio final | ✅ **`edgarmd/quantumbet`** como único; `edgarmd/betbot` se archiva con un README que apunte aquí (no se reescribe su historial) — decidido |
| D3 | Canal de administración | ✅ **Bot de Telegram** (token BotFather) para notificaciones con botones; la cuenta de usuario solo lee canales — decidido |
| D4 | Draftea | Fuera de alcance en esta fase (betbot solo tenía un placeholder sin selectores) |
| D5 | Colocación | **Siempre humana** en la ventana del motor (`QB_BLOCK_PLACEMENT=0`); el sistema detecta la colocación y registra `PLACED` |
| D6 | Mercado entendido por el LLM sin alias validado | ✅ **Preparar con advertencia** visible y crear alias *sugerido* (la confirmación final es humana) — decidido |
| D7 | Monto | Staking plano de betbot por defecto; si el tip trae monto o unidades, usarlo con los mismos topes |

---

## 13. Plan de trabajo (orden de implementación)

Sigue el orden pedido, agrupado en hitos con criterio de aceptación. Entre paréntesis, archivos principales.
"≈" = tamaño estimado. Los hitos marcados ⇄ pueden hacerse en paralelo una vez cerrado H1.

### H0 · Fundaciones (≈ ½ día)
- `store/db.ts`, `store/migrations.ts` (esquema §7), repos `bets/events/odds/aliases/messages/bankroll`.
- `config.ts` unificado (+ `TG_*`, `ANTHROPIC_*`, banca, `QB_SLIP_HOLD_MS`, `QB_VERIFY_MODE`, muestreo de cuotas).
- `cli/qb.ts` con subcomandos vacíos; `package.json` `bin: { qb, quantumbet }`; scripts npm antiguos como alias.
- ✅ Migraciones idempotentes con test; `qb --help`; los 91 tests siguen verdes.

### H1 · Modelo `Bet` v2 + motor N piernas (≈ 1½ días) — pasos 4–5
- `model/market.ts`, `model/bet.ts`, `model/bet-v1.ts` (`fromV1`), `model/result.ts` (v2 + `toV1Result`).
- `resolver/event-resolver.ts` recibe `Leg`.
- `engine/engine.ts`: `prepareBet(bet)` → `resolveLegs` concurrente → `parlay.ts` checks → snapshot único →
  cupón → validación; `prepare(input)` detecta v1/v2. Preflight en paralelo. Registro en `store` al terminar.
- `betslip/betslip-validator.ts` N piernas + `betType` + monto múltiple; `browser/page-helper.ts` (`betType`,
  `multipleStake`, `totals`); `driver.ts` (`betType` en opciones).
- `service/http-server.ts`: `POST /v2/bets/prepare`; `/v1` intacto.
- ✅ Tests: parlay 3 piernas READY; pierna 2 no encontrada → `failedLegs=[1]`, cupón intacto; mismo evento →
  `PARLAY_INCOMPATIBLE`; SDK en `betType 2` → incompatible; pierna suspendida al validar → cupón vaciado e
  índice correcto; cuota cambiada en una pierna; timeout con parlay; v1 sin cambios.

### H2 · Catálogo de mercados (≈ 1 día) ⇄ — paso 6
- `markets/catalog/{soccer,tennis,basketball,us-sports,index}.ts` (P0+P1 de [09](../investigacion/09-catalogo-de-mercados.md)).
- Fixtures nuevos (`tools/build-fixtures.ts`): detalle de un partido de liga principal de fútbol (córners,
  tarjetas, goleadores), Euroliga/NBA (props), ATP (sets); páginas de upcoming; top/highlights.
- ✅ Test por mercado P0/P1: se resuelve contra un fixture real; `qb markets` lista el catálogo.

### H3 · Normalización + alias (≈ 1 día) ⇄ — paso 7
- `markets/text.ts`, `markets/rules.ts` (gramática es/en por deporte), `markets/normalizer.ts`, `store/aliases.ts`,
  semilla desde labels del catálogo + diccionario; `qb aliases`.
- ✅ Tabla de ≥120 frases reales es/en (fútbol/tenis/básquet) → canónico esperado; frases ambiguas → revisión;
  alias `suggested` nunca usados para resolver; discrepancia LLM/determinista → revisión.

### H4 · Resolver de mercado y de selección + disponibilidad (≈ 1 día) — pasos 8, 9, 11
- `resolver/market-resolver.ts` (familias), `resolver/selection-resolver.ts`, `resolver/availability.ts`,
  `markets/player.ts`, `altenar/details-cache.ts`.
- ✅ Over 3.5 inexistente → `LINE_NOT_OFFERED` con opciones y precios; mercado inexistente; jugador ambiguo;
  línea asiática ±0.25; set 2 vs set 1 por nombre; cuarto por nombre; nunca devuelve otra línea.

### H5 · Memoria de cuotas + eventos (≈ ½ día) — paso 10
- `memory/odds-memory.ts`, enganches en `index-refresher`, detalle y snapshot; `store/events.ts` (`teams`).
- ✅ Solo cambios se escriben; `lastKnown` tras quedar no disponible; volumen/día estimado con el muestreo;
  `qb odds <evento>`.

### H6 · Port de betbot (≈ 1½ días) ⇄ (tras H1)
- `telegram/*`, `interpret/*` (usar el skill de la API de Claude para modelos/caching al escribirlo),
  `notify/*`, `risk/staking.ts`, `app/orchestrator.ts`, `app/slip-lock.ts`, `app/main.ts` (`qb run`).
- Tests portados: 6 de staking (+ caso semanal), 8 de cuotas/resumen; nuevos: álbum/dedup (cliente falso),
  intérprete → `Bet` (cliente Anthropic falso), verificación paralela que falla → cupón vaciado, slip lock.
- ✅ Mensaje de texto y captura de un parlay de 3 → READY en el cupón y tarjeta en Telegram (prueba manual).

### H7 · Explorador de fútbol (≈ 1 día) ⇄ — paso 12
- `altenar/client.ts` (nuevos endpoints), `football/explorer.ts`, `football/ranking.ts`, `football/league-tiers.ts`.
- ✅ `qb football events --days 3` en < 5 s; `--explain`; persiste en `events`/`odds_latest`; ranking determinista
  con fixtures.

### H8 · Registro diario + CLI completa (≈ ½ día) — pasos 13–14
- `cli/commands/*.ts`, `cli/format.ts`.
- ✅ Snapshot (golden) de `qb bets today`, `qb bet <id>`, `qb failed`; `qb status` < 200 ms.

### H9 · Medir y optimizar (≈ ½ día) — pasos 15–16
- `tools/bench-engine.ts --parlay`, trazas por pierna, desglose extremo a extremo.
- ✅ Objetivos de §11 medidos contra el sitio real y documentados; optimizaciones solo donde el perfil lo diga.

### H10 · Tests en vivo, documentación, revisión, retirada de Python (≈ 1 día) — pasos 17–19
- Integración en vivo (solo lectura): parlay de 3 resuelto; explorador. E2E: parlay 3 piernas READY con
  `betType 1` y monto múltiple, 0 peticiones de colocación; parlay mismo evento → incompatible.
- Documentación obligatoria (§14). Revisión completa (`/code-review`). Archivar betbot (D2).

Total estimado: **8–10 días de trabajo** en secuencia; con H2/H3/H6/H7 en paralelo, bastante menos.

---

## 14. Documentación a producir

```text
docs/
 ├── architecture.md          arquitectura unificada, flujo, por qué un solo proceso TS
 ├── parlays.md               modelo, construcción en Playdoit, validación, fallos por pierna, slip lock
 ├── markets.md               catálogo por deporte, prioridades, cómo añadir un mercado
 ├── market-normalization.md  niveles, reglas, alias y su ciclo de vida, por qué precisión > coincidencia
 ├── odds-memory.md           qué se guarda, cuándo, muestreo, consultas
 ├── football-events.md       fuentes, puntuación, qué no se usa y por qué
 ├── cli.md                   comandos y ejemplos de salida
 └── performance.md           presupuesto, mediciones, optimizaciones y descartes
```

Se conservan `docs/investigacion/*` y `docs/diseno/*` (se actualizan 02 y 05 al modelo v2).

---

## 15. Riesgos

| Riesgo | Mitigación |
|---|---|
| Contrato interno del SDK (`toggleSelections`, claves de `localStorage`) cambia | Validación obligatoria tras cada paso + respaldo `set({oddIds})` + e2e diario |
| Reglas de combinabilidad del operador no descubiertas | Se valida el estado real del cupón; una regla nueva es un fallo tipado, nunca una apuesta distinta |
| Falsos positivos de normalización | Niveles con precisión primero; fuzzy nunca decide; alias solo validados; discrepancia → revisión |
| Volumen de `odds_history` | Solo cambios + muestreo; índices; purga configurable |
| `node:sqlite` experimental | Aislado en `store/db.ts`; plan B `better-sqlite3` |
| Términos de la casa prohíben automatización | Confirmación humana, sin evasión anti-bot (sin cambios respecto a hoy) |
