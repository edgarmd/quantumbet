# Plan 02 · Terminar 1xBet, implementar Betway y automatizar Draftea

Fecha: 2026-10-08 · Estado: **Betway (borrador) y 1xBet ampliado, hechos; Draftea descartada por ahora (decisión del usuario); falta el menú de Telegram multi-casa (§9).** Ver §15.
Objetivo del documento: que la ejecución sea lo más rápida posible, con arquitectura, carpetas, tipo de código,
paquetes de trabajo paralelizables, criterios de aceptación y las decisiones que necesito del usuario.

Convenciones: **[V]** = verificado con datos reales en esta sesión · **[?]** = por verificar (hay un spike que lo resuelve) ·
tamaños S (≤ 1 h de trabajo), M (1–3 h), L (3–8 h); son estimaciones mías, no mediciones.

---

## 0. Resumen ejecutivo

| Casa | Acceso | Qué falta | Riesgo |
|---|---|---|---|
| **1xBet México** | web `1-x.mx` + API JSON pública sin sesión [V] | refactor al kit común, más mercados, nombres validados, menú de Telegram, "cupón borrador" (código de reserva) | bajo; hay que ser amable con el sitio (ya nos limitó la IP una vez) |
| **Betway México** | web `betway.mx` + API POST pública sin sesión [V] (hoy carga en Playwright sin bloqueo) | todo (feed, índice, conversor, motor, enlace/borrador) | medio: anti-bot de Cloudflare ya nos bloqueó antes con un perfil limpio; hay que probar Node puro [?] |
| **Draftea** | **solo app móvil**: `draftea.mx` es una página de presentación tras Cloudflare [V]; iOS vigente (v5.20.2), Android **retirada de Google Play el 2026-04-17**, última v5.16.3 solo en espejos [?: fuente: sitios de APK] | spike para saber si hay API alcanzable, y por qué vía | **alto**: reseñas reportan cierres de cuenta con depósitos retenidos por violar términos; su promo "4 apuestas gratis" está prohibida por tu regla de no bonos |

Decisiones que necesito (con mi recomendación por omisión) en la §12. Orden recomendado:
**F0 kit común → (en paralelo) 1xBet + Betway lectura → menú de Telegram multi-casa → spike Draftea (con puerta de decisión) → Draftea.**

---

## 1. Hallazgos por casa (evidencia)

### 1.1 1xBet México [V]
- `1xbet.com` → 302 → `https://1-x.mx` (versión México). Web completa, API pública en `https://1-x.mx/service-api/main-line-feed/v3`.
- Endpoints: `leftMenuSports`, `games1x2` (máx. **50** por petición, sin paginación), `gameEvents` (todos los mercados de un evento), `topChamps`, `gameInfo`.
- **Parámetros en orden alfabético obligatorio** (si no, 400). Constantes: `fcountry=120`, `gr=669`, `ref=235`, `lng=mx`.
- `selectedMs` = `<columna>.<deporte>[.<liga>]` (columnas 1..10); `leftMenuSports` solo expande las ligas del deporte seleccionado.
- Mercados como (grupo, tipo, parámetro) **sin nombres** en el feed. Tabla grupo→mercado ya implementada y validada con matemática de cuotas (fútbol).
- Boleto web: "Agrega eventos al boleto de apuestas **o introduce un código para cargar los eventos** · Guardar/cargar eventos" → existe **código de reserva** [?]: es el candidato a "cupón borrador".
- Límite de tasa: 6 peticiones en paralelo sobre ~355 ligas hicieron que el sitio no respondiera desde esta IP durante minutos. Ya está mitigado (concurrencia 3, pausas, refrescos ligeros).

### 1.2 Betway México [V]
- `https://betway.mx/mx/es-mx/...` (Next.js). Hoy `playwright` headless carga la página con 200 y sin desafío visible (en 2026-10-01 un perfil limpio se atoró en Cloudflare: **el estado cambia**, hay que medirlo siempre).
- API pública POST (JSON) bajo `https://betway.mx/mx/api/sports/content/`:
  `getTopGroups`, `getTopGroupsInplay`, `getGroup`, `getEvents`, `getEventsWithMultipleMarkets`; y `/mx/services/api/Content/v1/GetMenus`.
- Cuerpo común: `{ BrandId:3, LanguageId:26, TerritoryId:143, TerritoryCode:"MX", ClientTypeId:2, JurisdictionId:7, ClientIntegratorId:1, CorrelationId:<uuid>, … }`.
  - `getGroup`: `GroupCName`, `CategoryCName`, `SubCategoryCName` → `EventSummaries[{EventId, StartTime}]`.
  - `getEventsWithMultipleMarkets`: `EventMarketSets:[{EventIds:[…], IncludeAllMarkets:true, MarketCNames:[…]}]` → `Events[]`, `Markets[]`, `Outcomes[]`.
  - `getEvents`: `ExternalIds`, `MarketCName`, `CategoryCName`, `IncludeAllMarkets`, `ScoreboardRequest`.
- Esquema rico [V]: `Event{Id, EventName, HomeTeamName, AwayTeamName, Milliseconds, GroupName, CategoryCName, **SportsRadarId**, IsLive, IsSuspended}`,
  `Market{Id, Title (en español), TypeCName, MarketCName, TemplateId, Handicap, IsSuspended}`,
  `Outcome{Id, OddsDecimal, OddsNum/OddsDen, BetName, CouponName, TeamCName, Handicap, IsActive}`.
- `SportsRadarId` permite **cruzar el partido con Ivibet (`sr:match:…`) sin comparar nombres**.
- `nextapi/getVersionInfo` → hay una versión mínima del cliente (patrón típico de "actualiza la app"; relevante para Draftea).
- Colocación: endpoint **no identificado** (no hace falta para el borrador).

### 1.3 Draftea
- Qué es: sportsbook con apuestas a jugadores ("props"), parlays, retiro anticipado ("Pago Anticipado"), en vivo; Drafter Tesorero S.A.P.I. de C.V. (App Store, v5.20.2 actualizada hace ~1 día) [V].
- `draftea.mx` = landing ("Descarga la app") con Cloudflare, **sin app web** [V]. (`draftea.casino` es otro dominio, no confirmado como suyo.)
- iOS: app vigente. Android `com.draftea`: retirada de Google Play el 2026-04-17, última versión pública 5.16.3 en APKPure/Uptodown/APKCombo [?].
- Reseñas: **cierres de cuenta con depósito retenido** por violación de términos [V, reseña]. Promo de bienvenida "4 apuestas gratis" → **incompatible con tu regla de no bonos**.
- El Simulador de iOS **no puede instalar apps de la App Store** (binarios de dispositivo). Opciones reales: ver §7.

---

## 2. Principios para ir rápido y no romper nada

1. **Un kit común, casas delgadas.** Hoy Ivibet (264 líneas de motor) y 1xBet (262) son casi idénticos: índice por deporte con TTL, `resolveLeg`, `finish`, `legError`. Se extrae a una clase base y cada casa queda en ~300 líneas (feed + conversor).
2. **Fixtures primero (TDD).** Cada casa se construye contra respuestas reales grabadas (`tools/record-fixtures.ts`). Los tests no tocan la red; la red solo se usa en `tools/<casa>-ticket.ts`.
3. **Mismo emparejamiento para todas** (`EventResolver`/`MarketResolver` sin tocar). Cada casa solo *convierte* a la forma Altenar/UOF.
4. **Seguridad deny-by-default en el transporte**: cada casa pasa por un `HttpTransport` con lista blanca (host + método + ruta). Betway lee por POST, así que la lista blanca permite solo `…/api/sports/content/get*` y `GetMenus`; cualquier otra ruta (apostar, login, cupón) lanza antes de salir a la red.
5. **Amable con el sitio**: concurrencia ≤ 3, pausa entre peticiones, caché con TTL, refresco ligero, backoff ante 429/5xx, `User-Agent` normal. Un interruptor por casa (`QB_BOOK_<ID>=off`).
6. **Borrador = nunca gasta.** Ninguna de las tres casas coloca. Playdoit/Ivibet conservan lo que ya tienen.
7. **Contrato único con pruebas de contrato**: el mismo set de picks se ejecuta contra cada motor y debe cumplir las mismas aserciones.

---

## 3. Arquitectura objetivo

```
Telegram ─► pipeline ─► Orchestrator ─► interpreter (LLM) ─► Bet
                                              │
                                   ┌──────────▼───────────┐
                                   │  BookRegistry        │  QB_BOOKS=playdoit,ivibet,onexbet,betway,draftea
                                   │  (descriptores)      │
                                   └─┬────┬────┬────┬────┬┘
                       Playdoit    Ivibet 1xBet Betway Draftea     ◄── cada una implementa BookEngine
                       (browser)   (REST) (REST) (REST) (API/device)
                                   └────────┬───────────┘
                                  BaseBookEngine<TRaw,TRef>   ◄── kit común (índice, resolver, finish)
                                  HttpTransport + Allowlist   ◄── red amable y segura
                                           │
                              PickDecision (menú dinámico por casa) ─► Telegram
```

### 3.1 Interfaces (TypeScript, estrictas)

```ts
// src/books/types.ts  (extiende lo existente, sin romper PlaydoitEngine)
export type BookId = 'playdoit' | 'ivibet' | 'onexbet' | 'betway' | 'draftea';

export interface BookCapabilities {
  quote: true;                       // todas: precio en dryRun
  slipAdd?: boolean;                 // agrega al cupón real del servidor (Playdoit, Ivibet)
  draftLink?: boolean;               // enlace al evento / código de reserva (1xBet, Betway)
  place?: false;                     // ninguna coloca desde el bot (decisión del usuario)
  sports: SportKey[];
}
export interface BookDescriptor {
  id: BookId; label: string; capabilities: BookCapabilities;
  create(deps: { log: Logger; cfg: AppConfig }): BookEngine;
}

// src/books/kit/base-engine.ts  — lo que hoy está duplicado en Ivibet y 1xBet
export abstract class BaseBookEngine<TEvent, TRef> implements BookEngine {
  protected abstract readonly book: BookId;
  protected abstract readonly sports: ReadonlyArray<SportKey>;
  protected abstract loadSport(sport: SportKey, t0: number): Promise<{ events: IndexedEvent[]; raw: Map<number, TEvent>; activeGroups: Set<number> }>;
  protected abstract detailsFor(id: number, ev: IndexedEvent, raw: TEvent): Promise<AEventDetails & { refs: Record<number, TRef> }>;
  protected abstract linkFor(raw: TEvent): string;
  /* ensure(), refresh ligero/completo, resolveLeg(), legError(), finish(), health(), dryRun-only guard */
}

// src/books/kit/http.ts
export interface HttpPolicy { hosts: string[]; allow: Array<{ method: 'GET' | 'POST'; path: RegExp }>; concurrency: number; delayMs: number; timeoutMs: number; retries: number }
export class HttpTransport { constructor(policy: HttpPolicy, fetchImpl?: typeof fetch); json<T>(method, url, body?): Promise<T> /* lanza BookSafetyViolation si no está en la lista blanca */ }
```

### 3.2 Árbol de carpetas (lo nuevo en **negrita**)

```
src/books/
  types.ts                 BookId, BookEngine, **BookDescriptor, BookCapabilities**
  registry.ts              activeBookIds(), **descriptors**, **buildBooks(cfg)**
  **kit/**
    base-engine.ts         BaseBookEngine (índice, TTL, refresh ligero/completo, resolveLeg, finish)
    http.ts                HttpTransport + Allowlist + BookSafetyViolation
    index-cache.ts         SportIndex (at, fullAt, activeGroups)
    cross-book.ts          crossBookKey(): sr:match, o (equipos normalizados + hora)
    contract.ts            suite de contrato reutilizable por los tests de cada casa
  ivibet/                  (se migra a BaseBookEngine; comportamiento idéntico)
  onexbet/                 feed.ts · convert.ts · **markets.ts** (tabla) · engine.ts (delgado) · **reservation.ts** (código de reserva, si el spike lo permite)
  **betway/**              client.ts · feed.ts · catalog.ts · convert.ts · markets.ts · engine.ts · link.ts
  **draftea/**             (según la vía elegida en §7: client.ts · convert.ts · engine.ts · props.ts)
automation/                **solo si la vía de Draftea es el dispositivo** (§7.4)
  device/ (adb.ts, simctl.ts) · appium/ · mitm/ (scripts de captura) · flows/ (YAML/TS)
tools/
  record-fixtures.ts       graba respuestas reales (sanitizadas) → tests/fixtures/<casa>/
  onexbet-ticket.ts        (hecho) · **betway-ticket.ts** · **draftea-ticket.ts**
  **book-smoke.ts**        corre el mismo pick en todas las casas activas y compara
tests/
  fixtures/{onexbet,betway,draftea}/
  unit/{onexbet,betway,draftea,book-kit,decision-multibook}.test.ts
  **contract/books.contract.test.ts**
docs/ (onexbet.md, **betway.md**, **draftea.md**, esta página)
```

### 3.3 Estilo de código
TypeScript estricto (`strict`, sin `any` salvo en bordes de JSON con zod/guards), ESM, Node ≥ 22, sin dependencias nuevas para REST (solo `fetch`),
funciones puras en `convert.ts`/`markets.ts` (tablas declarativas, testeables con fixtures), efectos (red/tiempo) solo en `feed.ts`/`engine.ts`,
inyección de `fetch`/`now` para tests, errores tipados (`EngineError`), logs con el logger existente. Cada archivo con cabecera que explica "por qué", como los actuales.

---

## 4. Fase 0 — Kit común (previa a todo; **serial**, tamaño M)

Archivos: `src/books/kit/*`, migrar `ivibet/engine.ts` y `onexbet/engine.ts`, `tests/unit/book-kit.test.ts`, `tests/contract/books.contract.test.ts`.

1. Extraer `BaseBookEngine` de `onexbet/engine.ts` (la más reciente) con `loadSport / detailsFor / linkFor` abstractos.
2. Migrar 1xBet y luego Ivibet; **los 498 tests existentes deben seguir verdes sin editarlos** (criterio de aceptación).
3. `HttpTransport` con lista blanca, concurrencia/pausas/reintentos; `feed.ts` de 1xBet e Ivibet lo usan.
4. `crossBookKey()` (Sportradar si existe; si no, equipos normalizados + hora ±2 h).
5. Suite de contrato: dado el mismo `Bet`, todo motor debe devolver `READY` con precio > 1, `UNAVAILABLE` para deporte no soportado, `FAILED` sin `dryRun`, y nunca lanzar.
6. `BookDescriptor` + `registry.buildBooks()`; `system.ts` deja de tener un `if` por casa.

Aceptación: `npx tsc` limpio · 498+ tests · `tools/onexbet-ticket.ts` da los mismos resultados que hoy.

---

## 5. 1xBet — terminar (paquetes X1–X8)

| # | Paquete | Qué se hace | Archivos | Tam. |
|---|---|---|---|---|
| X1 | Migrar a kit | usar `BaseBookEngine` + `HttpTransport` | `onexbet/*` | S |
| X2 | Nombres de mercados | spike: leer títulos reales con Playwright **no headless** (scroll del bloque de mercados) o hallar el diccionario; validar básquet G101, tenis, béisbol; guardar `markets.ts` con nombres | `onexbet/markets.ts` | M |
| X3 | Más mercados | primer/segundo tiempo (`subGamesForMainGame`), córners/tarjetas, resultado+total; hockey solo si se confirma la semántica (tiempo regular vs prórroga) | `convert.ts`, `markets.ts` | M |
| X4 | Código de reserva (cupón borrador) | spike: ¿"Guardar/cargar eventos" genera un código sin sesión? capturar endpoint con Playwright; si sí → `reservation.ts` (`POST` con lista blanca solo a esa ruta); si no → solo enlace | `onexbet/reservation.ts` | M [?] |
| X5 | Menú de Telegram | 1xBet como opción del menú (§9) | `app/decision.ts` | (en §9) |
| X6 | Rendimiento y amabilidad | índice por deporte con lotes, caché de `gameEvents` (TTL 5 s), refresco ligero; métricas en `qb status` | `engine.ts`, `system.ts` | S |
| X7 | Fixtures y pruebas | grabar fixtures de básquet/tenis/béisbol/periodos; pruebas de contrato | `tests/…` | S |
| X8 | Docs | `docs/onexbet.md` actualizado | docs | S |

Criterio de "terminado": 4 deportes con nombres validados, borrador con enlace (y código de reserva si X4 lo permite), menú de Telegram, 0 peticiones fuera de la lista blanca, prueba en vivo con `book-smoke`.

---

## 6. Betway — implementar (paquetes B0–B8)

**B0 · Spike de acceso (S, primero y decisivo).** Probar, en este orden, hasta que uno funcione: (a) `fetch` de Node con cabeceras de navegador contra `getGroup`; (b) igual con cookies de una carga previa con Playwright (`cf_clearance`); (c) transporte "navegador" (Playwright persistente) como último recurso. Resultado → `betway/client.ts` con la estrategia que ganó. Si ninguna sirve sin sesión del perfil de Brave, se documenta y Betway queda condicionada a "Brave cerrado" como ya estaba previsto.

| # | Paquete | Detalle | Archivos | Tam. |
|---|---|---|---|---|
| B1 | Cliente | `BetwayClient` (cuerpo común + `CorrelationId` uuid, `post<T>(path, body)`), lista blanca solo `getTopGroups/getGroup/getEvents/getEventsWithMultipleMarkets/GetMenus` | `client.ts` | S |
| B2 | Índice | por deporte: `getTopGroups` (categoría) → `getGroup` por liga → `EventSummaries` → `getEventsWithMultipleMarkets` en lotes de ≤ 15 ids (la propia web manda lotes así) | `feed.ts` | M |
| B3 | Catálogo | herramienta que recorre respuestas y enumera `(CategoryCName, TypeCName, MarketCName, TemplateId, Title, Handicap)` → `catalog.json` revisable | `catalog.ts`, `tools/record-fixtures.ts` | M |
| B4 | Conversor | `Event`→`IndexedEvent` (con `SportsRadarId` como `crossBookKey`); `Market/Outcome`→`AEventDetails` usando **tabla declarativa** `markets.ts` (preferir `TemplateId`/`TypeCName` sobre slugs) | `convert.ts`, `markets.ts` | L |
| B5 | Motor | `BetwayEngine extends BaseBookEngine`; `refs` = `{ eventId, marketId, outcomeId }` (el `data-outcomeid` de los botones) | `engine.ts` | S |
| B6 | Borrador | enlace `…/mx/es-mx/sports/event/<id>`; spike [?]: ¿hay deep-link que preseleccione la cuota? (no se usa cupón del servidor) | `link.ts` | S–M |
| B7 | Pruebas | fixtures grabados, contrato, `betway-ticket.ts` en vivo | tests/tools | M |
| B8 | Docs | `docs/betway.md` | docs | S |

Mapeo de mercados (a confirmar con B3): fútbol `win-draw-win`→1, `double-chance`→10, `both-teams-to-score`→29, totales→18, hándicap asiático→16;
básquet `basketball-point-spread`→223, `basketball-total-points`→225, `money-line`→219; béisbol `baseball-run-line`→256, `baseball-total-runs`→258, `money-line`→251;
tenis 186/187/189. (Los slugs de arriba son los vistos en las peticiones reales; el resto sale del catálogo B3.)

Aceptación: mismo pick que en 1xBet/Ivibet resuelve en Betway con precio; cruce por `SportsRadarId` demostrado contra Ivibet; 0 peticiones fuera de la lista blanca; `book-smoke` compara las casas.

---

## 7. Draftea — investigación y plan

### 7.1 Estado real
- No hay web utilizable → **no se puede repetir el truco de 1xBet/Betway** de leer la API desde el navegador.
- iOS (vigente, v5.20.2) vs Android (retirada de Play, v5.16.3 vieja): **la app que usas hoy es la de iOS**.
- Riesgo de cuenta (reseñas) y regla de no bonos.

### 7.2 Matriz de vías

| Vía | Qué es | Pros | Contras | Viabilidad |
|---|---|---|---|---|
| **A. iOS en el Mac (Apple Silicon) + proxy** | si la app permite "iPhone y iPad apps en Mac", correrla nativa y capturar tráfico (mitmproxy/Proxyman) para ver la API | misma versión que usas; sin emulador | depende de que el desarrollador permita Mac; *certificate pinning*; Apple ID | **[?] a comprobar primero** (tú miras en la Mac App Store → "Apps para iPhone y iPad") |
| **B. iPhone real + proxy en el Mac** | Wi-Fi del iPhone → proxy del Mac con CA instalada | la más fiable para iOS | no es emulador; pinning igual | alta si no hay pinning |
| **C. Android emulador + APK 5.16.3** | emulador (ya tienes `Pixel_10_Pro`, arm64, con Play Store, solo 2 GB de RAM) | herramientas maduras (Frida, apk-mitm, Appium) | versión vieja → probable "actualiza la app" (`minimumVersion`); APK de espejos (riesgo de malware; verificar firma/hash) | media-baja |
| **D. Simulador de iOS** | — | — | **imposible** instalar la app de la App Store | descartada |
| **E. Automatizar la interfaz** (Appium/UiAutomator2 en Android, o accesibilidad en Mac) | leer pantallas | no requiere API | lento, frágil, más riesgo de bloqueo de cuenta | último recurso |

### 7.3 Spikes con puertas de decisión (todos de solo lectura, sin depositar, sin bonos)
- **D0 · Riesgo (tú decides).** Aceptar que Draftea puede cerrar la cuenta por automatización. Recomendado: **no usar tu cuenta principal**; primero solo observar tráfico **sin iniciar sesión** (¿las líneas se ven sin cuenta?).
- **D1 · Vía A/B (S–M).** Instalar `mitmproxy`; apuntar el tráfico de la app (Mac nativa o iPhone); ver si el *pinning* lo impide. Salida: lista de endpoints (catálogo de eventos, props, cuotas) y si requieren token.
- **D2 · Vía C (M)**, solo si A/B fallan: imagen Android `google_apis` arm64 (rooteable; la de Play Store no se puede rootear), subir RAM a 4 GB, `apk-mitm` o Frida para *pinning*, instalar el APK verificando firma contra la clave pública de Play; ver si la v5.16.3 aún arranca.
- **D3 · Decisión.** Si hay API alcanzable → vía REST (como 1xBet/Betway). Si no → decidir si vale la pena E (fragilidad + riesgo) o dejar Draftea fuera.

### 7.4 Si hay API (lo esperable) — cómo se construye
`src/books/draftea/` con `client.ts` (transporte + autenticación si hace falta: token guardado en `data/`, nunca en el repo), `convert.ts`, `props.ts` (mercados de **jugadores**: puntos, rebotes, asistencias, goles… → `player_points`, `player_rebounds`… del catálogo, usando `src/markets/player.ts` para el emparejamiento de nombres), `engine.ts` (`BaseBookEngine`).
Draftea es fuerte en *props*, así que su valor es comparar **líneas de jugadores** (no solo ML/totales).

### 7.5 Si solo hay dispositivo (vía E) — arquitectura
`automation/` con `device/adb.ts` (arranque/instantáneas del AVD), `appium/` (UiAutomator2), `flows/*.ts` (buscar jugador → leer línea → volver), un **puente local** (`http://127.0.0.1:PORT/quote`) que `DrafteaEngine` consume, **un solo dispositivo = cola serial**, tiempo por cotización de segundos (no de ms), y *kill-switch*. Es la opción más cara y frágil; solo si D3 lo justifica.

### 7.6 Herramientas a instalar (según vía)
`brew install mitmproxy` · `pip install frida-tools` · `npm i -g apk-mitm appium && appium driver install uiautomator2` · `sdkmanager "system-images;android-34;google_apis;arm64-v8a"` · (opcional) `maestro` para flujos rápidos.

---

## 8. Capa común de seguridad y operación

- **Lista blanca por casa** en `HttpTransport` (hosts, método, ruta) + pruebas que intentan rutas prohibidas (`/Betting/Place*`, `/coupon/place`, `/login`) y exigen `BookSafetyViolation`.
- **Interruptores**: `QB_BOOKS`, `QB_BOOK_<ID>=off`, `QB_BOOK_<ID>_MAX_RPS`.
- **Salud** en `qb status`: por casa, eventos indexados, edad del índice, errores 4xx/5xx, última respuesta.
- **Sin cuentas ni credenciales** en 1xBet/Betway (lectura pública). Para Draftea, cualquier token vive en `data/` (gitignored).
- **Regla de no bonos** y **colocación humana** se mantienen; el motor de las tres casas falla explícitamente sin `dryRun`.

---

## 9. Menú de Telegram multi-casa (paquete D-flow, M)

Hoy `src/app/decision.ts` conoce solo `'playdoit' | 'ivibet' | 'both' | 'skip'`, con campos `ivibetAdded`, `ivibetSlip`, y textos fijos. Cambios:

1. `Choice = BookId | 'all' | 'skip'` (datos, no código): los botones salen de `BookDescriptor.capabilities` de las casas activas, ordenadas por mejor cuota (usa `compare.ts` ya existente).
2. `Pending.added: Map<BookId, ReleaseHandle>` en vez de `ivibetAdded`; `slipAdd`/`remove` por casa vía descriptor.
3. Para casas `draftLink` (1xBet, Betway, Draftea): el mensaje muestra **precio + enlace (+ código de reserva)** y la nota "colócala tú"; sin 2FA ni "Apostar".
4. Etiquetas de `NAMES`/textos desde el descriptor.
5. Pruebas: `decision-multibook.test.ts` (3 casas activas, elegir la de mejor cuota, "todas", "dejar pasar", expiración y regeneración).

---

## 10. Pruebas y calidad

- **Fixtures reales** grabados con `record-fixtures.ts` (sanitiza ids de sesión/correlación) → pruebas deterministas.
- **Contrato** común (`tests/contract/books.contract.test.ts`).
- **Cruce de casas**: `book-smoke` ejecuta el mismo pick en todas y muestra la tabla de cuotas (como `compare.ts`).
- **En vivo** (manual, con amabilidad): `tools/<casa>-ticket.ts --league …`.
- **Presupuesto de rendimiento**: resolver un pick ≤ 1.5 s con índice caliente; índice completo de un deporte en segundo plano; 0 ráfagas.
- Definición de terminado por casa: tsc limpio · suite verde · prueba en vivo · docs · commit.

---

## 11. Paralelización (para ir mucho más rápido)

Dependencias: `F0` → {`1xBet`, `Betway`, `D-flow`} en paralelo → `Draftea` (su spike D0–D3 puede empezar **ya**, en paralelo con F0, porque no toca código).

| Pista | Propietaria de archivos (sin solaparse) | Depende de |
|---|---|---|
| T0 kit | `src/books/kit/**`, `ivibet/engine.ts`, `onexbet/engine.ts`, `registry.ts` | — |
| T1 1xBet | `src/books/onexbet/**`, `tests/unit/onexbet*` | T0 |
| T2 Betway | `src/books/betway/**`, `tests/unit/betway*`, `tests/fixtures/betway` | T0 (B0 y B1–B3 pueden empezar antes) |
| T3 flujo | `src/app/decision.ts`, `compare.ts`, `tests/unit/decision-multibook*` | T0 |
| T4 Draftea spike | `docs/draftea.md`, `automation/**` (solo si aplica) | — |

Ejecución recomendada: **un subagente por pista** (T1, T2, T3, T4) con la propiedad de archivos de la tabla, tras terminar T0 yo solo; integración y suite completa al final. Coste de tokens: mayor al de hacerlo en serie en el momento, pero el tiempo total baja mucho; **tú decides si lo corremos así** (necesito tu "sí" explícito para lanzar varios agentes).

Orden de entrega sugerido: (1) T0 → (2) T1+T2+T3 → (3) integración → (4) T4/Draftea según puertas.

---

## 12. Decisiones que necesito de ti

1. **¿Corremos en paralelo con varios agentes (más rápido, más tokens) o en serie (más lento, menos tokens)?** Recomiendo: T0 en serie y luego T1+T2+T3 en paralelo.
2. **Draftea · riesgo de cuenta:** ¿aceptas que automatizar puede cerrar la cuenta y retener depósito? Recomiendo observar solo **sin sesión** y no usar la cuenta principal.
3. **Draftea · vía:** ¿puedes comprobar en la Mac App Store (con tu Apple ID) si Draftea aparece en "Apps para iPhone y iPad" (vía A)? Si no, ¿tienes un iPhone disponible para la vía B?
4. **Betway · acceso:** si el spike B0 muestra que solo funciona con tu perfil real de Brave (cerrado), ¿lo aceptas o prefieres dejar Betway en pausa?
5. **1xBet · código de reserva:** si el spike X4 confirma que genera un código sin sesión, ¿lo quieres en el mensaje de Telegram junto al enlace?
6. **Alcance de mercados**: ¿solo principales (ML/total/hándicap/BTTS/doble oportunidad) + periodos, o también *props* de jugadores desde el inicio (necesario para sacarle provecho a Draftea)?
7. **Subir a GitHub** al terminar cada pista (commit por pista) o todo junto.

---

## 13. Riesgos y mitigaciones

| Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|
| Límite de tasa / bloqueo de IP (ya pasó con 1xBet) | media | medio | concurrencia ≤ 3, pausas, refresco ligero, interruptor por casa, backoff |
| Betway: Cloudflare bloquea Node puro | media | alto | spike B0 con 3 estrategias; plan C = Playwright persistente |
| Cambio de API sin aviso (ambas casas) | media | medio | fixtures + pruebas de contrato fallan rápido; `getVersionInfo`/versiones vigiladas |
| Mapeo de mercados equivocado (sin nombres en 1xBet) | media | alto (muestra otro mercado) | validación con matemática de cuotas + nombres reales (X2) + enlace al partido para cotejar |
| Draftea sin API alcanzable | media-alta | alto | puertas D0–D3; vía E o dejarla fuera |
| Cierre de cuenta en Draftea | media | alto | no usar cuenta principal, solo observar sin sesión |
| APK de espejos con malware | media | alto | verificar hash/firma; emulador aislado; no iniciar sesión real |
| Refactor F0 rompe Ivibet/Playdoit | baja | alto | los 498 tests existentes sin editar son el criterio de aceptación |

---

## 14. Apéndice — comandos y datos útiles

```bash
# 1xBet (hecho)
npx tsx tools/onexbet-ticket.ts --home Puebla --away Leon --market total --side over --line 2.5 --league "Liga MX"

# Betway: ejemplo de petición (lectura pública)
curl -s -X POST https://betway.mx/mx/api/sports/content/getGroup -H 'content-type: application/json' \
  -d '{"BrandId":3,"LanguageId":26,"TerritoryId":143,"TerritoryCode":"MX","ClientTypeId":2,"JurisdictionId":7,"ClientIntegratorId":1,"CorrelationId":"<uuid>","GroupCName":"nba-preseason","CategoryCName":"basketball","SubCategoryCName":"usa","PremiumOnly":false}'

# Emulador Android existente
~/Library/Android/sdk/emulator/emulator -avd Pixel_10_Pro   # arm64, Play Store, 2 GB RAM (subir a 4 GB para mitm/Frida)
```

Fuentes consultadas (2026-10-08): App Store de Draftea (id1601469072), APKPure/Uptodown/APKCombo (estado de `com.draftea`), `draftea.mx`, observación directa de `1-x.mx` y `betway.mx` con Playwright (solo lectura, sin sesión).

---

## 15. Registro de ejecución (2026-10-08)

Decisiones del usuario: Betway primero, luego 1xBet; Draftea descartada por ahora; mercados = los mismos que ya tienen Playdoit e Ivibet.

- **F0 (kit):** hecho en parte. `src/books/kit/http.ts` (transporte con lista blanca, concurrencia, pausas y reintentos) y
  `src/books/kit/base-engine.ts` (`BaseBookEngine`); el motor de 1xBet se migró sin tocar sus tests. **Ivibet NO se migró**: se dejó
  intacto a propósito para no arriesgar lo que funciona; migrarlo queda como paso opcional con la suite como guardia.
  No se hizo `BookDescriptor`/registro dinámico ni la suite de contrato compartida.
- **Betway (B0–B8):** hecho (borrador). B0: Node puro funciona. Cliente, índice (grupos + calendario + lotes), conversor, tabla de
  mercados, motor, herramienta en vivo y 27 tests con fixtures reales; verificado en vivo en los 5 deportes. Detalle en
  [../betway.md](../betway.md). Un agente de otra sesión construye encima el cupón en navegador (archivos propios).
- **1xBet (X1–X8):** X1 hecho (kit); X3 parcial (tiempos y córners; ver [../onexbet.md](../onexbet.md)); X2 (nombres) **no resuelto**
  (canvas); X4 (código de reserva) no investigado; X6/X7/X8 hechos (rendimiento amable, fixtures, docs).
- **Pendiente:** menú de Telegram multi-casa (§9, `decision.ts` sigue conociendo solo Playdoit/Ivibet), mercados de 1xBet por
  identificar con nombres, hockey en Betway, `SportsRadarId` como clave de cruce, migrar Ivibet al kit, y Draftea cuando se retome.
- **Suite:** 541 → ver el conteo final en el commit; typecheck limpio.

### 15.1 Menú de Telegram multi-casa (2026-10-08, segunda parte)

Hecho: `src/app/decision.ts` conoce N casas (`Choice = BookId | 'all' | 'skip'`): un botón por casa con el pick, "Todas" y "Dejar
pasar"; Betway arma su cupón en el navegador (`BetwaySlip`) y 1xBet entrega un ticket borrador con enlace
(`src/present/draft-ticket.ts`); "Apostar" solo coloca en Playdoit/Ivibet y marca "colócala tú" para las otras dos. 7 tests nuevos en
`tests/unit/decision.test.ts`. Spike 1xBet (cupón/código de reserva): el clic sobre el canvas no agrega la cuota y no hay forma de
precargar el boleto → ticket borrador. Con el intérprete desactivado el bot avisa una sola vez.
