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
| Cupón | SDK en la página (`set`/`toggleSelections`), resuelto | en el servidor (`/api/v4/coupon/get`); **sin investigar** | en la página (botones `data-outcomeid`); **sin investigar** |
| Sesión | perfil persistente, login manual | la cuenta ya tenía sesión en Chrome | sin sesión en Chrome |

Lo que **no** se hizo a propósito: nada de cupón en Ivibet ni en Betway (agregar una selección cambia el
estado de la cuenta) ni login. Antes de tocar un cupón hay que identificar el endpoint de colocación de
cada casa y bloquearlo, como ya se hace con Playdoit (ver §5).

Consecuencias para el diseño:

- **Ivibet es la más barata de integrar**: los mercados siguen el estándar público UOF de Sportradar, así
  que el mapeo canónico → casa es una tabla de ids estable, y cualquier otra casa sobre UOF la reutiliza.
- **Betway necesita su propio catálogo** (slugs), capturado con fixtures como el de Playdoit.
- El id Sportradar de Ivibet permite, cuando exista en otra casa, cruzar el mismo partido sin comparar
  nombres. Mientras tanto se cruza como hoy: equipos normalizados + hora de inicio.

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

El principio no cambia: el sistema prepara el cupón y el clic final siempre es humano.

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
