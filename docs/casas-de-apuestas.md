# Varias casas de apuestas: Playdoit, Ivibet, Betway

Estado: **diseño** (2026-09-30). Hoy el sistema solo habla con Playdoit. Este documento describe qué se
encontró en cada casa y cómo separar el código para añadir Ivibet y Betway sin tocar lo que ya funciona.

## 1. Qué usa cada casa (observado el 2026-09-30, solo lectura)

| | Playdoit | Ivibet (`ivibettnow.com/mx`) | Betway (`betway.mx/mx/es-mx`) |
|---|---|---|---|
| Plataforma | Altenar (SDK `window.altenarWSDK` embebido) | propia (SPA React; errores a `sentry.softlabs.com`) | propia de Betway (Next.js con SSR) |
| Datos de eventos | API del feed de Altenar | REST JSON `platform.ivibettnow.com/api/…` (`/api/event/list`, `/api/v2/league/list`, `/api/v4/menu/line/es`) | vienen en el HTML (payload RSC de Next); en la navegación del cliente, `/mx/api/sports/content/getEvents`, `getEventsWithMultipleMarkets`, `getGroup` |
| Id de evento | id Altenar | id propio **+ `vendorEventId: "sr:match:…"` (Sportradar)** | id propio numérico; no se vio un id externo |
| Mercados | `typeId` Altenar + `odd.typeId` | **Sportradar UOF**: `vendorMarketId` + `specifiers` (`hcp=-1.5`) + `vendorOutcomeId` (verificado: 1 = 1x2, 18 = Total, 29 = Ambos marcan, 188 = hándicap de sets) | slugs: `marketCName` (`match-winner`) + `typeCName` (`to-win`) + `handicap`; selección `teamCName` (`1`/`2`), `oddsDecimal`, `handicapDecimal` |
| Catálogo de mercados | capturado y validado (`markets/catalog`) | publicado por la casa: `/api/market-descriptions/get-all-markets/es` (5175 mercados con `vendorMarketId`) y `get-all-outcomes` | sin endpoint de catálogo visto; se captura de las páginas, como se hizo con Playdoit |
| Cupón | SDK en la página (`set`/`toggleSelections`), resuelto | **agregar: `POST platform.ivibettnow.com/api/v2/coupon/add`** (verificado 2026-10-01, ver §1.1) | botones `data-outcomeid`; **endpoint de colocación aún sin identificar** |
| Sesión | perfil persistente, login manual | perfil real de Brave del usuario (ver §1.2); **confirmada con saldo real** | perfil real de Brave; **no confirmó sesión activa pese a cookies — ver §1.2** |

Antes de tocar un cupón hay que identificar el endpoint de colocación de cada casa y bloquearlo, como ya
se hace con Playdoit (ver §5). Para Ivibet ya se hizo la práctica de simple + parlay (§1.1); para Betway
sigue pendiente (sin sesión confirmada todavía).

### 1.1 Ivibet — práctica de cupón (2026-10-01, cuenta real, 0 colocaciones)

Con un guardia de red **deny-by-default** para todo POST/PUT (solo se permitió explícitamente
`coupon/add` tras identificarlo), usando el perfil real de Brave del usuario (ya logueado, saldo
$372.35 MXN visible):

- **Simple**: `Alcaraz, Carlos — Michelsen, Alex`, mercado moneyline (`marketId: 910`, `outcomeId: 4`,
  `outcomeType: 1`), cuota 1.15. Agregado, visible en el cupón real, quitado sin tocar la red (el botón
  de basura de una selección no generó ninguna petición bloqueada ni permitida — parece puramente del
  lado del cliente).
- **Parlay de 3 piernas** (eventos distintos: Etcheverry/Tsitsipas, Nishikori/Tiafoe, Alcaraz/Michelsen):
  cuota combinada mostrada **20.29**, verificada contra el producto 3.6 × 4.9 × 1.15 = 20.286. Pestaña
  "Apuesta Combinada" confirmada funcional.
- Petición real capturada: `POST /api/v2/coupon/add?_trlang=mx` con body
  `{"outcomeId":4,"eventId":...,"marketId":910,"specifiers":"","outcomeType":1,"eventType":0,"madeFrom":1}`.
- **Pendiente**: identificar la petición real de colocación final (botón "APUESTA"). Los intentos con
  clicks por coordenadas resultaron frágiles (el mismo click alterna agregar/quitar si la cuota ya
  estaba seleccionada de una corrida anterior) y no llegaron a capturarla con el botón realmente
  habilitado; no hubo ningún riesgo (todo lo no permitido quedó bloqueado), solo quedó sin resolver.
  Repetir con selectores de Playwright basados en el DOM real (no coordenadas) en vez de adivinar.
- El cupón terminó vacío y verificado (`"Tu hoja de apuestas está actualmente vacía"`) en cada corrida.
- La página ofrece activamente bonos ("Bono de casino", "bono de bienvenida para deportes", "aumento
  para combinadas" al armar un parlay) — ninguno fue tocado, por la regla de §5.1.

### 1.1.1 Confirmado: marketId/outcomeId son globales; el feed de cuotas es por WebSocket, no REST

> **Superado (2026-10-01, tarde) por §1.4** para la lectura de cuotas: sí hay REST con eventos y cuotas, y los `vendorMarketId` sí son Sportradar UOF (los mismos ids que Playdoit). Se conserva como historia.

Verificado 2026-10-01 con 2 mercados distintos en 2+ partidos cada uno:

- **Moneyline** ("Ganador"): `marketId:910, outcomeId:4` idéntico en 3 partidos de tenis distintos.
- **Totales** ("Partidos totales"): `marketId:711, outcomeId:13` idéntico en 2 partidos distintos
  (la línea específica, ej. "20", va en `specifiers: "total=20"`, no en el id).

Son los `id` del catálogo público `/api/market-descriptions/get-all-markets/es` (globales, uno por
mercado lógico) — cada item también trae su `vendorMarketId` (Sportradar) para cruce externo si hace
falta, ej. `910 → vendorMarketId "186"`, `711 → vendorMarketId "189"`. **Importante**: estos
`vendorMarketId` NO coinciden con los ids que se habían anotado antes (§1, "1=1x2, 18=Total…") — esos
números parecían ser una referencia genérica de Sportradar UOF, no verificada contra el catálogo real
de Ivibet. Para construir el mapeo canónico, usar directamente `get-all-markets`/`get-all-outcomes` (ids
+ nombres en español parametrizados, ej. "Ganador", "Partidos totales", "{$competitor1} gana a cero"),
no la tabla genérica UOF.

**Hallazgo que cambia el diseño de `client.ts`**: el listado de eventos con cuotas en vivo NO viene por
REST plano. `/api/v4/menu/line/es` solo da conteos de deportes/ligas (sin eventos ni cuotas);
`/api/event/list` devuelve 400 sin params correctos (no se encontró la combinación correcta
adivinando); `/api/v2/event/<id>` da metadata del evento (incluido `vendorEventId: "sr:match:…"`) pero
`factors` (cuotas) viene vacío. Capturado en vivo: la página abre un WebSocket a
`wss://centrifugo.sysplatform.net/connection/websocket` (protocolo Centrifugo) — ahí es donde llegan
eventos y cuotas en tiempo real, no por REST. Esto es más complejo que Playdoit/Altenar (REST puro).

**Decisión (usuario, 2026-10-01): opción 2.** Se implementó así — ver §1.3.

### 1.2 Sesión por casa: perfil real de Brave, no un perfil dedicado de Playwright

> **Superado (2026-10-01, tarde) por §1.4** para la lectura de cuotas: sí hay REST con eventos y cuotas, y los `vendorMarketId` sí son Sportradar UOF (los mismos ids que Playdoit). Se conserva como historia.

Un perfil nuevo y vacío de Playwright/Chromium para Ivibet/Betway dispara la verificación
anti-automatización de Cloudflare (se quedó en "Verificando... ¿Atascado?" indefinidamente en Betway).
El perfil real de Brave del usuario (con historial/cookies reales) no la dispara. Decisión 2026-10-01:
usar `chromium.launchPersistentContext(<Brave user-data-dir>, { executablePath: <Brave binary> })`
apuntando directo al perfil real de Brave — **requiere que Brave esté completamente cerrado** (Cmd+Q)
mientras se usa, por el `SingletonLock` del perfil. Confirmado con Ivibet (sesión y saldo reales). Con
Betway, incluso permitiendo explícitamente `Account/v3/LoginFromCookie` (la única llamada de
"hidratación de sesión", no mueve dinero), la página siguió mostrando "Iniciar sesión" — no se investigó
más a fondo porque Betway es de menor prioridad hoy (sin saldo); antes de repetir, confirmar manualmente
en Brave que la sesión de Betway sigue activa.

Consecuencias para el diseño:

- **Ivibet es la más barata de integrar**: los mercados siguen el estándar público UOF de Sportradar, así
  que el mapeo canónico → casa es una tabla de ids estable, y cualquier otra casa sobre UOF la reutiliza.
- **Betway necesita su propio catálogo** (slugs), capturado con fixtures como el de Playdoit.
- El id Sportradar de Ivibet permite, cuando exista en otra casa, cruzar el mismo partido sin comparar
  nombres. Mientras tanto se cruza como hoy: equipos normalizados + hora de inicio.

### 1.3 Ivibet integrado al motor (F1, `dryRun`) — 2026-10-01

> **Superado (2026-10-01, tarde) por §1.4** para la lectura de cuotas: sí hay REST con eventos y cuotas, y los `vendorMarketId` sí son Sportradar UOF (los mismos ids que Playdoit). Se conserva como historia.

Implementado en paralelo bajo `src/books/ivibet/` (sin tocar `PlaydoitEngine`/`src/altenar/*`), siguiendo
la decisión de §1.1.1 (opción 2 — leer la página real, no el protocolo WebSocket):

- `client.ts` — sí es REST puro (sin navegador) para el catálogo público
  (`get-all-markets`/`get-all-outcomes`), que no necesita sesión.
- `catalog.ts` — mapeo canónico ↔ Ivibet para tenis P0: `moneyline`→"Ganador" (marketId 910,
  vendorMarketId 186), `total`→"Partidos totales" (711, 189), `handicap`→"Hándicap de juego" (1081, 187,
  **sin confirmar en vivo** — no estaba ofrecido en el partido de prueba; el id del catálogo es correcto,
  faltan los outcomeId/specifiers exactos).
- `session.ts` — perfil real de Brave bajo demanda (abre, resuelve, cierra), con chequeo de
  `SingletonLock` antes de abrir (mensaje claro si Brave sigue abierto) y deny-by-default para todo
  POST/PUT (ni un solo endpoint de escritura permitido en modo `dryRun` — no hace falta ninguno, toda la
  lectura es DOM).
- `page-reader.ts` — busca el evento por el buscador del sitio (`searchFor`), navega al partido
  (`openEventPage`, URL canónica `/mx/prematch/<deporte>/<liga>/<eventId>-<slug>`), y lee un mercado por
  su nombre exacto en español (`readMarketSection`) parseando el `innerText` de su sección línea por
  línea — no la estructura del DOM, que cambia entre la vista en línea y la página completa, mientras el
  texto renderizado no.
- `resolver.ts` + `engine.ts` — producen el mismo `BetResult`/`ResolvedBet`/`AvailabilityReport` que
  Playdoit, así que el resto del sistema (incluido el bot de §1.4/Fase 2) no distingue de qué casa viene.

**Confirmado en vivo** (Alcaraz vs Michelsen, misma cuenta real, cupón nunca tocado): `moneyline` away →
`Michelsen, Alex @ 5.4` y `total under 20.5 → 1.88`, ambos exactos contra lo visto manualmente. Tests
unitarios con fixtures para el catálogo y el parseo de texto (`tests/unit/ivibet-{catalog,parse}.test.ts`).
No hay todavía `tests/integration`/`tests/e2e` para Ivibet (pendiente, igual que lectura de saldo real y
F3/cupón real) — ver archivo/PROGRESO-hasta-2026-10-02.md 2026-10-01 para el resto.

### 1.4 Cuotas de Ivibet por REST, sin navegador (vigente desde 2026-10-01)

**Por qué se cambió.** La lectura por DOM (§1.3) abría el Brave real del usuario en cada pick: restauraba
todas sus pestañas, tardaba de 54 s a más de 3 min o se colgaba, exigía tener Brave cerrado y solo
cubría tenis. En la prueba en vivo falló 3 de 3 veces.

**Lo que hay** (verificado desde Node, sin cookies ni sesión; solo GET):

| Petición | Uso |
|---|---|
| `event/list?sportId_eq=1&status_in=0&time_gte=…&time_lte=…&limit=100&page=N&relations=competitors&relations=league&relations=sportCategories` | índice de partidos prematch de las próximas 48 h (fútbol ≈ 1060 en 11 páginas, ~14 s; básquet ≈ 290; tenis ≈ 350) |
| `event/list?status_in=0&leagueId_in=L&competitor1Id_in=A&competitor2Id_in=B&relations=odds&main=0` | todas las cuotas de un partido (≈ 690 mercados, ~850 KB, ~1.5 s). Sin `main=0` solo llegan los ~54 principales (sin primer tiempo) |

Reglas del API aprendidas: filtros `<campo>_<op>` (`_eq`, `_in`, `_gte`, `_lte`), fechas UTC
`YYYY-MM-DD HH:MM:SS` **codificadas** (con `+` en vez de `%20` el filtro devuelve vacío), `limit` máximo
100 (más da página vacía), filtros desconocidos se ignoran sin error (`id_in` no filtra nada) y el
orden **no** es por hora.

**Los ids son Sportradar UOF y coinciden con los de Playdoit/Altenar**: mercado 1 = 1X2, 10 = doble
oportunidad, 11 = empate no acción, 16 = hándicap asiático, 18 = total, 19/20 = total por equipo,
29 = ambos marcan, 60/68 = 1ª mitad, 166 = córners, 139 = tarjetas, 219/223/225 = básquet, 236 =
cuarto (`quarternr`), 186–189 = tenis, 204 = set (`setnr`), 251/256/258 = béisbol; selecciones 1/2/3,
12/13, 74/76, 9/10/11, 1714/1715, 1711/1712/1713, 70/72. Única diferencia: los ganadores a dos opciones
usan 4/5 en UOF y 1/3 en Altenar (se traduce). Ivibet tiene además 10015 "Asian Handicap" y 10007
"Asian total" (misma estructura que 16/18; se usan solo si el estándar no tiene la línea).

**Implementación** (`src/books/ivibet/feed.ts`, `convert.ts`, `engine.ts`): el índice y las cuotas de
Ivibet se convierten a la forma que ya leen `EventResolver` y `MarketResolver` de Playdoit, y se usan
**esos mismos resolvedores**: igual puntuación de equipos, orientación, femenil/juvenil, margen de
ambigüedad, catálogo y reglas de líneas. El índice se precarga al arrancar y se refresca cada 10 min.

**Validación cruzada contra Playdoit** (`tools/debug/ivibet-validate.ts`, 2026-10-01): 266
comparaciones en 23 partidos (fútbol, básquet, tenis, béisbol; 1X2, doble oportunidad, empate no
acción, totales, hándicap, totales por equipo, 1ª mitad, córners, tarjetas, par/impar, líneas de básquet,
tenis y béisbol). En las 137 que ambas casas ofrecen, la diferencia mediana es 2.4% (p90 6.7%) y **ningún
lado invertido**. En partidos grandes (Dinamarca–Portugal, Alemania–Serbia, Grecia–Países Bajos): 87/90
mercados en ambas, mediana 2.0%. Lo que no resuelve Ivibet es porque no lo ofrece (empate no acción en
ligas menores, líneas enteras de hándicap de básquet como -3, dobles de tenis, un juego de béisbol sin
cuotas). Tests con payloads reales: `tests/unit/ivibet-rest.test.ts`.

**Sigue pendiente**: cupón real de Ivibet (F3), en vivo (`status_in=1`, no indexado), mercados por valor
(marcador exacto, goleador, props de jugador: se reportan como no ofrecidos, nunca se adivinan).

## 2. Qué es de la casa y qué no

El mapa de acoplamiento del código actual:

| Ya es independiente de la casa | Es de Playdoit/Altenar |
|---|---|
| `interpret/`, `telegram/`, `risk/` (la banca ya va por `bookmaker`), `present/` | `altenar/` completo, `betslip/` (tipos con forma WSDK), `engine/engine.ts` (`PlaydoitEngine`) |
| `markets/normalizer`, `rules`, `dictionary`, `player` (producen un `MarketTarget` canónico) | los `MarketSpec` de `markets/catalog/*` mezclan lo canónico con `typeIds`/`sides` de Altenar |
| lógica del resolver: puntuación de equipos, `selectExact`, disponibilidad | `EventResolver`/`MarketResolver` reciben un `AltenarClient` |
| `model/market.ts`, casi todo `model/bet.ts` | `model/result.ts` (`typeId`, `oddId`), `bet.hints` (ids Altenar sin casa) |
| `browser/session.ts` (perfil persistente, service workers, keepalive), la idea del `SafetyGuard` | hosts, textos y clases de colocación, `page-helper.ts` (WSDK) |
| `store/db`, `aliases`, `telegram` | tablas `bet_legs`, `events`, `odds_*` sin columna de casa |

El orquestador solo usa `prepareBet`, `clearSlipFor`, `releaseSlip`, `health`, `start`/`stop` y los eventos
`slip`/`result` del motor: esa es ya la interfaz de una casa.

## 3. Estructura propuesta

```
src/
  books/
    types.ts          contrato Bookmaker + tipos normalizados (BookEvent, BookMarket, BookOutcome)
    registry.ts       construye las casas activas desde la config (QB_BOOKS=playdoit,ivibet,betway)
    playdoit/         lo que hoy es altenar/ + betslip/ + page-helper + PlaydoitEngine + mapa de mercados Altenar
    ivibet/           feed.ts (REST), markets.ts (mapa UOF), slip.ts, safety.ts, fixtures/
    betway/           feed.ts (SSR/JSON), markets.ts (slugs), slip.ts, safety.ts, fixtures/
    uof/              tabla canónica ↔ Sportradar UOF (reutilizable por cualquier casa UOF)
  markets/            catálogo CANÓNICO: {sport, kind, period, team, line, player, value, priority}, sin ids de casa
  resolver/           genérico: trabaja sobre BookEvent/BookMarket, no sobre payloads de Altenar
  browser/            sesión genérica; cada casa aporta su config de seguridad
  … (interpret, telegram, risk, store, app, cli: sin cambios de fondo)
```

Contrato de una casa (resumen):

```ts
interface Bookmaker {
  id: 'playdoit' | 'ivibet' | 'betway';
  feed: { events(q: { sport; from; to }): Promise<BookEvent[]>; markets(eventId: string): Promise<BookMarket[]> };
  markets: { find(target: MarketTarget, event: BookEvent, markets: BookMarket[]): BookOutcome[] }; // canónico → casa
  slip?: { prepare(sel: BookSelectionRef[], stake?: number): Promise<SlipView>; clear(): Promise<void> };  // opcional: casa solo lectura
  rules: { maxLegs: number; sameEventParlay: boolean };
  health(): Promise<BookHealth>; start(): Promise<void>; stop(): Promise<void>;
}
// ids siempre con casa: { book, eventId, marketId, outcomeId } como strings
```

`slip` es opcional a propósito: una casa se puede dar de alta primero **solo para leer cuotas y resolver**
(comparar precios, practicar con `qb telegram test`), y el cupón se añade después, cuando su seguridad
esté verificada.

Por qué así: el resolver, el normalizador y el intérprete ya son genéricos. Separar solo el feed, el
mapeo de mercados y el cupón deja una casa nueva en unos pocos archivos, sin tocar Telegram, banca ni CLI.

## 4. Datos y modelo

- **Catálogo**: cada `MarketSpec` se parte en dos. La parte canónica se queda en `markets/`. `typeIds`,
  `sides`, `namePattern` y `labels` pasan a `books/playdoit/markets.ts`, y cada casa tiene su propio mapa
  (UOF para Ivibet, slugs para Betway).
- **Resultado y apuestas**: `ResolvedEvent/Market/Selection` llevan `book` e ids en string; `bet.hints` pasa
  a `{ [book]: { eventId, outcomeId } }`.
- **SQLite**: migración que añade `bookmaker` (por defecto `'playdoit'`, así los datos actuales no cambian)
  a `bet_legs`, `events`, `odds_latest`, `odds_history`, con la casa dentro de la clave primaria. La memoria
  de cuotas queda por casa, lo que además permite comparar precios.
- **Parlays**: siempre de una sola casa (no se combinan piernas de casas distintas); cada casa declara sus
  reglas (mismo evento, máximo de piernas).

## 5. Seguridad por casa (no negociable)

Cada casa aporta a `browser/` su lista de endpoints de colocación bloqueados y sus patrones de botón final,
y su `slip` no se activa hasta que:

1. se identifica el endpoint de colocación real (con sesión, sin colocar nunca) y se bloquea en la red;
2. un test e2e prueba que el cupón queda READY con **0** peticiones de colocación, como con Playdoit.

El principio por defecto no cambia: el sistema prepara el cupón y el clic final es humano. **Única excepción (2026-10-25,
Playdoit):** con `QB_ALLOW_PLACEMENT=1` (apagado salvo que el usuario lo prenda), el clic lo da el bot — pero solo disparado
por el botón **✅ Apostar** del usuario en Telegram + su código 2FA, con un permiso de red de un solo uso que se consume en esa
única petición, y solo si el cupón coincide exactamente con lo aprobado (si no, aborta antes de clickear). Ver
[apostar-con-el-bot.md](apostar-con-el-bot.md) y [colocacion-real-spec.md](colocacion-real-spec.md). Las demás casas
(Novibet, Betway, 1xBet, Ivibet) siguen bajo el principio original: el clic final es siempre humano.

### 5.1 Nunca bonos, siempre saldo en efectivo (no negociable)

Regla del usuario (2026-09-30): el sistema **nunca** acepta, reclama ni activa un bono/promoción en
ninguna casa, en ninguna circunstancia. Siempre se juega con saldo en efectivo propio. Esto aplica a
cualquier interacción automatizada (navegación, cupón, registro) en Playdoit, Ivibet, Betway o cualquier
casa futura: ningún flujo debe tocar un enlace, botón o checkbox de "bono de bienvenida", "freebet",
"promoción", "x2/x4 tu depósito", etc. Los tips de Telegram frecuentemente incluyen estos enlaces (ver
`src/telegram/classifier.ts`, categoría PROMO) — se ignoran siempre, incluso cuando el tipster los mezcla
con una apuesta real válida.

## 6. ¿A qué casa va cada pick?

Hace falta una decisión tuya. Las opciones, de menos a más automática:

1. **La casa que diga el tip.** Muchos tipsters publican la captura de su cupón: el intérprete extrae la
   casa (campo `bookmaker` en la extracción) y, si no se puede leer, usa la casa por defecto.
2. **Lista de prioridad** (`QB_BOOKS=playdoit,ivibet,betway`): la primera casa donde el pick se resuelva READY.
3. **Mejor cuota**: se resuelve en todas (solo lectura, en paralelo) y se prepara donde el momio sea mayor,
   respetando saldo y límites de cada una.

Recomendación: empezar con 1 + 2, y dejar 3 como comparación informativa (comando nuevo por definir) hasta
tener datos de cuánto cambia el precio entre casas.

## 7. Plan por fases

| Fase | Qué | Cómo se valida |
|---|---|---|
| F0 | Contrato `Bookmaker`, mover Playdoit a `books/playdoit`, partir el catálogo, ids con casa, migración | los tests actuales verdes y el bench igual: **cero cambios de comportamiento** |
| F1 | Ivibet en lectura: feed REST + mapa UOF + fixtures | resolución de picks reales sin cupón (`qb telegram test` con una opción nueva de casa) |
| F2 | Betway en lectura: feed + captura de catálogo + mapa de slugs | igual que F1 |
| F3 | Cupón de Ivibet: investigar el cupón con sesión, bloquear la colocación, e2e | READY con 0 peticiones de colocación |
| F4 | Cupón de Betway | igual que F3 |
| F5 | Enrutado de picks (§6) y comparación de cuotas | registro diario con la casa de cada apuesta |

Ivibet va primero porque su catálogo sigue un estándar público y la cuenta ya tiene sesión. Betway exige
capturar un catálogo propio.

Pendientes que hay que confirmar en F1/F2: el formato de petición de `getEvents` de Betway (solo se vio la
ruta), si hay protección anti-bots al consultar los feeds fuera del navegador, y el dominio de Ivibet
(`ivibettnow.com` parece un espejo, así que la URL base debe ser configurable).

> `orchestrator/` (Python) ya tenía una abstracción de casas (`betbot/bookmakers/base.py`) que dependía de
> selectores CSS manuales. Este diseño la sustituye; no se recomienda extender la versión Python.
