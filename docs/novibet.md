# Novibet México (investigación) — 2026-10-08

Estado: **investigación con tráfico real capturado hoy, nada implementado todavía**. El usuario quiere Novibet
(https://www.novibet.mx/apuestas-deportivas) como una de las casas principales. Sigue el mismo patrón de
[1xBet](onexbet.md) y [Betway](betway.md) (ver también [Varias casas](casas-de-apuestas.md)): se investiga y documenta
primero, se implementa después, y solo al final entra al menú de Telegram.

## 1. Qué es Novibet

- Operador con licencia **Malta Gaming Authority** (`Logflex MT Limited`), presente en México, Brasil, Chile, Ecuador y
  Canadá además de Europa.
- Plataforma **propia** (no es un white-label de Altenar/Digitain/etc.): confirmado en el tráfico real — Angular
  (`sentry.javascript.angular/10.75.2`, `<app-root>`) en el cliente; la segmentación de rutas (`/spt/…`, `/mrk/…`,
  `/nat/…`, `/cas/…`, `/ngapi/…`) sugiere varios microservicios .NET detrás, como reportan perfiles públicos de la
  empresa (Azure, .NET Core + Angular — no verificado de primera mano, son fuentes externas).
- App MX permite combinadas de hasta 12 selecciones, en vivo, cash-out y "bet builder" (mercados combinados del mismo
  partido) — ninguna de las casas ya integradas lo mapea; queda fuera de alcance por ahora.

## 2. Acceso: Cloudflare exige un navegador real, a diferencia de Betway

Spike de acceso 2026-10-08 (con autorización del usuario para cerrar Brave y usar su perfil real):

1. **Perfil limpio de Playwright → bloqueado.** `https://www.novibet.mx/apuestas-deportivas` con un perfil nuevo
   responde 403 y queda atascado en un reto de Cloudflare Turnstile — mismo síntoma ya documentado para
   Betway/Ivibet antes de usar el perfil real.
2. **Perfil real de Brave del usuario (ya con su cuenta logueada) → pasa.** Con
   `chromium.launchPersistentContext(<perfil real de Brave>, …)` (Brave cerrado primero, `tools/research/novibet_recon.mjs`,
   deny-by-default para todo lo que no sea GET/HEAD/OPTIONS) la página carga completa y dispara **41 peticiones JSON
   reales** sin ningún reto.
3. **`curl`/`fetch` plano, sin navegador → bloqueado (403, "Just a moment...").** A diferencia de Betway (que sí
   responde a `fetch` de Node sin cookies), Novibet exige la cookie `cf_clearance` que solo entrega un navegador real
   tras pasar el reto JS de Cloudflare. **Esto cambia la arquitectura**: no alcanza un cliente REST plano como
   `betway/client.ts`; hace falta una sesión de navegador viva (igual patrón que `IvibetSession`:
   `src/books/ivibet/session.ts`, perfil real de Brave, deny-by-default, abrir→usar→cerrar) y leer vía
   `page.evaluate(() => fetch(url))` dentro de la página (mismo origen, cookies automáticas) en vez de un cliente HTTP
   aparte.
4. **No se confirmó si hace falta sesión de cuenta** (vs. solo pasar el reto de Cloudflare como invitado): las
   peticiones se hicieron con la cuenta del usuario ya logueada (`useraccount/usersessionstate` lo confirma), así que
   no se puede distinguir todavía "cookie de Cloudflare basta" de "hace falta estar logueado". Pendiente de probar con
   el perfil cerrando sesión de Novibet (sin tocarla a propósito ahora, para no arriesgar nada en la cuenta real).

## 3. La API (`https://www.novibet.mx/spt/...`) — capturada en vivo, muy superior a 1xBet en legibilidad

| Endpoint | Para qué |
|---|---|
| `spt/feed/navigation/menu/4323` | menú "populares" (ligas top, NFL, MLB, ATP/WTA, NBA, NHL, Liga MX, anticipadas) |
| `spt/feed/navigation/menu/4324` | **lista de deportes** con su `marketViewGroupId` (fútbol 4372606, americano 4372609, básquet 4372811, béisbol 4372721, tenis 4372812, MMA, boxeo, F1, golf, hockey hielo 4372608, esports, volleyball, handball… 32 deportes) |
| `spt/feed/marketviews/location/v2/<menuId>/<contentId>/` | partidos + **todos sus mercados y cuotas** para un "content id" (visto: carruseles de la portada con partidos de varias ligas mezclados; falta encontrar el id por-liga/competición para indexar como Betway/1xBet) |
| `spt/betslips/betslip/getorcreate` (POST) | boleto — **nunca permitido**, bloqueado por el deny-by-default del recon |
| `spt/api/configuration/getclientconfiguration`, `nat/config/api/getfeatureflagconfig`, `ngapi/desktop/es/useraccount/usersessionstate` | configuración/sesión, no datos de apuestas |

Parámetros fijos de la query: `lang=es-MX&timeZ=Central Standard Time (Mexico)&oddsR=3&usrGrp=MX` (+ `timestamp` que
parece ser solo cache-busting, no se validó si es obligatorio).

### 3.1 Forma de los datos — mucho más rica que 1xBet y que Betway

Un partido real capturado (Lens–Olympique Lyonnais, Ligue 1, 2026-10-09):

```json
{
  "eventBetContextId": 48177377,
  "competitionMarketViewId": 6436969,
  "competitionLocationId": 5910637,
  "competitionRootLocationId": 4372606,
  "sportradarMatchId": 72036204,
  "competitionCaption": "Ligue 1", "regionCaption": "Francia",
  "startDateTime": "2026-10-09T18:45:00+00:00", "path": "matches/lens-olympique-lyonnais",
  "numMarkets": 1366,
  "markets": [
    { "marketId": 1732908194, "betTypeSysname": "SOCCER_UNDER_OVER",
      "betItems": [
        { "code": "O", "caption": "Más de 3.5", "instanceCaption": "3.5", "price": 2.25, "oddsText": "+125", "isAvailable": true },
        { "code": "U", "caption": "Menos de 3.5", "instanceCaption": "3.5", "price": 1.57, "oddsText": "-175", "isAvailable": true }
      ] }
  ]
}
```

- **`sportradarMatchId`**: igual que Betway, cruce directo con Ivibet (`sr:match:…`) sin comparar nombres.
- **Nombres de mercado ya vienen en español, con `betTypeSysname` como id canónico legible** (`SOCCER_MATCH_RESULT`,
  `SOCCER_UNDER_OVER`, `SOCCER_DOUBLE_CHANCE`, `SOCCER_BOTH_TEAMS_TO_SCORE`, `SOCCER_CORNERS_UNDER_OVER`,
  `SOCCER_POINT_CARDS_UNDER_OVER`, `SOCCER_FIRST_HALF_RESULT`, `SOCCER_FIRST_HALF_UNDER_OVER`,
  `SOCCER_CORNERS_FIRST_HALF_UNDER_OVER`) — a diferencia de 1xBet (sin nombres, hay que inferir por matemática de
  cuotas) y Betway (slugs sin traducir), **aquí no hace falta adivinar nada**: el mapeo canónico es casi una tabla de
  transcripción directa `betTypeSysname → mercado del motor`.
- **La línea/hándicap viene en `instanceCaption`** (`"3.5"`) y la cuota en dos formatos ya listos: `price` (decimal) y
  `oddsText` (americana, `"+125"`/`"-175"`) — no hace falta convertir decimal→americana como en las otras tres casas.
- `numMarkets: 1366` en un solo partido (!) sugiere un catálogo enorme; lo que trae `location/v2/…` por defecto son
  solo 10 (los "destacados" de cada partido, vistos arriba) — falta encontrar cómo pedir el resto (parámetro o
  endpoint de detalle por partido, análogo a `getEventDetails` de Betway o `gameEvents?countEvents=1200` de 1xBet).

### 3.2 Pendiente para indexar por liga (como Betway/1xBet, no solo "lo que la portada destaca")

Los `contentId` vistos hoy (`4807908`, `4807909`…`4807917`, `450145`, `6051393`, `7051845`, `4371338`) devuelven
carruseles de la portada (mezclan Ligue 1, Liga MX, Bundesliga, Championship en el mismo "menú" — p. ej. `4807908`
trajo Lens–Lyon, Puebla–León, Tigres–Toluca, Dortmund–Bremen, West Ham–QPR en una sola respuesta). Sirven para
confirmar la forma de los datos, pero no para recorrer "todos los partidos de la Liga MX las próximas 72 h". El
partido trae `competitionRootLocationId` (= el id del deporte, fútbol 4372606) y `competitionLocationId` (`5910637`,
probablemente el id de la competición "Ligue 1" dentro de fútbol) — la hipótesis a validar es que
`location/v2/<competitionRootLocationId>/<competitionLocationId>` da todos los partidos de esa liga, igual que
`getGroup` en Betway. Falta repetir el recon navegando a una página de liga específica (ej. `/apuestas-deportivas/soccer/mexico/liga-mx`) para confirmarlo.

## 4. Decisión de arquitectura (para cuando se implemente)

- **No sirve un cliente REST plano.** Hace falta una sesión de navegador viva sobre el **perfil real de Brave**
  (mismo patrón que `src/books/ivibet/session.ts`): abrir bajo demanda, `assertProfileFree()` (verifica
  `SingletonLock`), deny-by-default para todo no-GET, leer con `page.evaluate(() => fetch(url).then(r => r.json()))`,
  cerrar. Candidato: `src/books/novibet/session.ts` + `feed.ts` que la usa.
- Alternativa más barata (sin confirmar): capturar las cookies (`cf_clearance` + sesión) una vez y reusarlas en un
  cliente HTTP plano hasta que expiren — **riesgo**: `cf_clearance` suele ir atado al fingerprint TLS/JA3 del cliente
  que lo obtuvo, puede no funcionar fuera de un navegador real. Probar antes de asumir que funciona.
- Igual que Betway/1xBet: **deny-by-default** en todo el transporte (ya probado en el recon: bloqueó
  `betslips/betslip/getorcreate` sin que nadie lo pidiera explícitamente), **modo borrador** (nunca coloca), **nunca
  bonos** ([casas-de-apuestas.md §5.1](casas-de-apuestas.md#51-nunca-bonos-siempre-saldo-en-efectivo-no-negociable)).
- Candidato a reusar: `BaseBookEngine` (`src/books/kit/base-engine.ts`) una vez resuelto el acceso — el resto
  (índice, `resolveLeg`, `finish`) es el mismo patrón que 1xBet/Betway.

## 5. Pendiente (próxima sesión)

1. Confirmar el endpoint por-liga (`location/v2/<rootId>/<competitionLocationId>`) navegando a una página de liga.
2. Confirmar si hace falta sesión de cuenta o solo la cookie de Cloudflare (probar sin login, con cuidado).
3. `src/books/novibet/session.ts` (perfil real de Brave, deny-by-default) + `feed.ts` + `markets.ts` (la transcripción
   `betTypeSysname` → mercado debería ser rápida, los nombres ya vienen resueltos).
4. Motor sobre `BaseBookEngine`, fixtures reales, pruebas.
5. **Solo al final**: opción "Novibet" en el menú "¿Dónde la quieres?" de Telegram (`src/app/decision.ts`) — no se
   agrega al menú un motor que no existe todavía, igual que se hizo con 1xBet y Betway.

## 6. Nota de seguridad de esta sesión (2026-10-08)

El recon se hizo sobre el perfil real de Brave del usuario con deny-by-default activo para **toda** petición no-GET, a
**cualquier** host (no solo Novibet) — por diseño, ya que el perfil tenía otras pestañas abiertas (WhatsApp Web,
Claude.ai, build.nvidia.com) que Brave restauró al lanzar el contexto. El guardia bloqueó, entre otras,
un `POST .../api/auth/logout` de `claude.ai` que de otro modo habría cerrado esa sesión — confirma que el
deny-by-default también protege pestañas ajenas a la casa que se está investigando. Brave se cerró con autorización
del usuario y no se tocó nada dentro de las otras pestañas.

## 7. Resuelto en vivo (2026-10-16) — los 3 pendientes de §5 ya tienen respuesta

Investigación para FKG Scout (`fkg_scout/`, proyecto Python aparte, solo lectura — ver su propio
`pyproject.toml`). Todo confirmado sin tocar la cuenta (perfil real de Brave, deny-by-default, nunca
login, nunca cupón).

1. **No hace falta sesión de cuenta.** El feed de partidos y el detalle completo de mercados
   responden igual con `"isAuthenticated": false` en `useraccount/usersessionstate`. Solo la cookie de
   Cloudflare importa — confirma la hipótesis de §2.4, resuelta sin tocar la cuenta real.
2. **No existe un endpoint "por liga".** La pestaña "Juegos" (todos los partidos de fútbol, todas las
   ligas mezcladas, con los chips 3h/12h/Hoy/Mañana/día-específico) es en realidad **una sola llamada
   por día**, filtrada y ordenada 100% del lado del cliente:
   `GET /spt/feed/marketviews/location/v2/4324/5117425/<dayOffset>/` — `dayOffset` 0=hoy (ventana
   rodante ~24h desde ahora), 1=mañana, 2=pasado mañana, etc. (confirmado clic a clic con Playwright:
   mismo `eventBetContextId`, mismo payload, solo cambia el offset). Cada partido trae
   `competitionOrdering` (entero bajo = liga destacada por Novibet; `32767` = sin prioridad explícita)
   — es la señal de popularidad **nativa** de Novibet, no hace falta replicar el score multi-fuente de
   `football/ranking.ts` (eso era necesario para Playdoit, que no expone nada parecido).
3. **El catálogo completo de mercados es por categoría (`filterAlias`), no un solo payload gigante.**
   `GET /spt/feed/marketviews/event/4324/<eventId>?filterAlias=<ALIAS>` — sin `filterAlias` solo trae
   `MAIN` (~10 destacados). Alias confirmados pidiendo cada uno en vivo contra un partido real (Necaxa
   vs Atlas, Liga MX): `MAIN`, `GOALS`, `HALVES`, `PLAYERS`, `PLAYER_SPECIALS`, `CORNERS`, `CARDS`,
   `STATS`, `SPECIALS`, `ASIAN`, `COMBO_BETS`, `10_MINUTES_MARKETS`. `CORNERS` por sí solo ya cubre y
   supera el pedido del usuario: totales, por equipo (`SOCCER_CORNERS_HOME/AWAY_UNDER_OVER`), 1ª y 2ª
   mitad por equipo, hándicap (`SOCCER_CORNERS_HANDICAP`), "1er córner"
   (`SOCCER_TEAM_TO_WIN_CORNER_N`/`SOCCER_RACE_TO_CORNERS_N_3_WAY`), marcador exacto de córners. `MAIN`
   y `PLAYER_SPECIALS` traen el prop de remates a puerta por jugador
   (`SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER`). Cada mercado ya viene con su nombre en español listo
   para mostrar (`caption`/`displayCaption`, ej. "Córners con Hándicap (3 opciones)") — no hace falta
   un normalizador de texto como `markets/normalizer.ts` (ese resuelve texto libre de tipster; aquí la
   API ya da el mercado estructurado).
   - `metadata.tournamentRound` del detalle de un partido da la "Jornada N" cuando existe.
   - Algunos `betItems` vienen como `null` dentro del arreglo (selección suspendida) en mercados con
     muchas props — hay que filtrarlos (`src/books/novibet/feed.ts` lo hace); si no, revienta con
     `TypeError: Cannot read properties of null (reading 'code')` justo en partidos de ligas grandes
     con catálogos profundos.

**Implementado**: `src/books/novibet/{session.ts,feed.ts}` (sesión + feed, siguiendo exactamente el
plan de §4) y `src/service/scout-server.ts` (límite HTTP de solo lectura, `npm run scout:serve`,
puerto 8788 por defecto) para que `fkg_scout/` (Python) nunca necesite Playwright ni vea una ruta que
coloque algo — esa ruta no existe en ese servidor. Pendiente real: el endpoint de colocación
(`spt/betslips/betslip/getorcreate`) sigue sin observarse — cualquier trabajo de colocación para
Novibet (fuera de alcance de FKG Scout) tendría que investigarlo desde cero, con el mismo cuidado de
nunca tocar "confirmar".

## 8. Armado real del cupón (2026-10-16) — en progreso, retomar mañana

**Contexto de este pase:** el usuario pidió implementar el **armado real** del cupón en Novibet (no solo
lectura), con el mismo espíritu que Betway/Ivibet: el sistema arma la selección y escribe el monto, el
clic final de "Confirmar apuesta"/"Realizar apuesta" **siempre** es del usuario (ver
[casas-de-apuestas.md §5](casas-de-apuestas.md) y la regla del proyecto: nunca bonos, nunca el clic final).

**Punto de partida que ya existía (de otra sesión en paralelo, proyecto "FKG Scout", solo lectura):**
`src/books/novibet/session.ts` (`NovibetSession`: perfil real de Brave, deny-by-default para todo método
no-GET, más `FORBIDDEN_NOVIBET_PATHS` que bloquea **todo** `/spt/betslips/`, `/account/`, `/payments?/`,
`/deposit`, `/withdraw` — a propósito, porque esa sesión nunca debía tocar un cupón) y
`src/books/novibet/feed.ts` (`listMatches`, `eventMarkets`/`eventMarketsAll`). **No tocar esos dos
archivos** — son de esa otra sesión/proyecto; el armado real va en archivos nuevos al lado
(`slip.ts`/`betslip.ts`, `engine.ts`, `markets.ts`). Esa sesión iba a hacer `git commit`+push de esos dos
archivos a `main` esta misma noche — **hacer `git pull` antes de seguir** y confirmar que siguen igual
antes de construir encima.

### 8.1 Lo único confirmado hasta ahora sobre el armado

- `spt/betslips/betslip/getorcreate` se dispara solo, al cargar cualquier página — es la única llamada de
  cupón que alguien ha visto jamás, y siempre bloqueada (nunca se vio su respuesta). **Nadie ha observado
  todavía la llamada real de "agregar selección" ni la de "fijar monto" ni la de "confirmar"** — es
  territorio nuevo, confirmado también por la otra sesión cuando se le preguntó.
- Arquitectura decidida (igual que Betway, ver `src/books/betway/slip.ts`): un guardia de red que NO
  bloquea todo por defecto (bloquear todo impediría observar/usar la llamada de "agregar", que es
  inofensiva — no mueve dinero, igual que seleccionar una cuota en Playdoit/Ivibet/Betway nunca mueve
  dinero), sino que bloquea por **patrón de palabras clave** de lo que sí es peligroso: `confirm|place|
  submit|accept` + `bet`, `cashout`, `withdraw`, `deposit`, `/payments?/`, `logout`, `password`,
  `/account(-api)?/`. Y además, en la capa de interacción: nunca se hace clic en nada cuyo texto visible
  coincida con `realizar apuesta|apostar ahora|^apostar$|place bet|aceptar y realizar|confirmar apuesta`
  (mismo patrón que `PLACE_TEXT` en `src/browser/safety.ts`). `release()` levanta el guardia al final para
  que el clic real del usuario funcione, igual que en Betway.

### 8.2 Qué se intentó hoy y por qué no se llegó más lejos

1. **Grep estático de los bundles JS** (sin ninguna interacción, cero riesgo): script nuevo
   `tools/research/novibet_betslip_bundle_recon.mjs` — carga `/apuestas-deportivas`, descarga los ~400
   bundles `.js` que pide esa página, busca el string `betslip` (insensible a mayúsculas). **0 resultados.**
   Lectura: el código de interacción con el cupón casi seguro se carga perezosamente solo en la página de
   un partido (lazy-loaded route), no en el home — hay que repetir esto navegando a un partido real, o
   abandonar esta vía y quedarse con el click-probe (abajo).
2. **Click-probe en una página de partido real**: script nuevo
   `tools/research/novibet_betslip_click_probe.mjs` (ya con el guardia por palabras clave + el filtro de
   texto de botón descritos en 7.1 — reusable tal cual). Partido de prueba obtenido con el feed ya
   existente (`NovibetSession`+`listMatches`, ver `tools/research/novibet_pick_match.mts` — script
   temporal, se puede borrar o dejar): *Adelaide City vs Avondale FC* (Australian Championship,
   `eventId 48227256`, hoy). **Resultado: 404.** La URL que se asumió
   (`https://www.novibet.mx/apuestas-deportivas/matches/<slug>`) **no es la estructura real** — el `path`
   que trae el feed (`matches/adelaide-city-avondale-fc`) necesita un prefijo distinto (quizá con el
   deporte/región/competición en la ruta, o sin el segmento `apuestas-deportivas`). No se adivinó más:
   mejor navegar desde la página de inicio por la UI real (buscador, o un listado de liga) y leer el
   `href` de un link real a un partido (`document.querySelector('a[href*="matches/"]').href` tras navegar
   a una liga), en vez de seguir probando formatos a ciegas.
3. **Bloqueo real encontrado: la sesión de Brave usada para este recon NO tiene la cuenta de Novibet
   logueada** (se ve "Iniciar sesión"/"Regístrate" en la barra, no el estado de cuenta). El feed de lectura
   funciona sin login (`isAuthenticated: false`, confirmado en `docs/novibet.md` §2.4 arriba), pero
   **agregar algo a un cupón que luego hay que cobrar casi seguro necesita cuenta** — probarlo deslogueado
   no sería representativo del flujo real aunque la llamada "funcione" de alguna forma.

### 8.3 Siguiente sesión — pasos en orden

1. **El usuario inicia sesión en Novibet manualmente**, una sola vez, en su perfil real de Brave (cerrar
   Brave por completo primero — Cmd+Q — antes de que cualquier script la abra; mismo candado
   `SingletonLock` que ya se respeta en Ivibet/Betway/Playdoit). Nunca pedirle ni manejar su contraseña
   desde la automatización.
2. Con sesión activa, encontrar la URL real de un partido navegando la UI de verdad (no adivinando), y
   anotar el patrón para `feed.ts`-style paths → URL.
3. Repetir el click-probe (`tools/research/novibet_betslip_click_probe.mjs`, ajustando `MATCH_PATH` o el
   `goto` al patrón real) sobre un partido real: debe quedar en `network_log.json` la llamada real de
   "agregar selección" (método, ruta, payload, respuesta) — el guardia por palabras clave ya deja pasar lo
   que no coincide con confirmar/pagar/cuenta, así que esa llamada se verá sin que nadie la bloquee.
4. Repetir buscando el campo de monto (si aparece tras agregar algo) para capturar también esa llamada,
   con el mismo cuidado: nunca hacer clic en nada que coincida con el patrón de confirmación.
5. Con ambas llamadas conocidas, construir `src/books/novibet/slip.ts` calcado de
   `src/books/betway/slip.ts` (`add()`, `setStake()`, `view()`, `release()`, `remove()`, `close()`, más una
   función pura de guardia de red exportada y con su propio test, igual que
   `betwayRequestBlocked`/`tests/unit/betway-slip-guard.test.ts` → `novibetRequestBlocked`/
   `tests/unit/novibet-slip-guard.test.ts`).
6. `src/books/novibet/engine.ts` sobre `BaseBookEngine` (`src/books/kit/base-engine.ts`), reusando
   `feed.ts`/`session.ts` para índice/resolución — la traducción `betTypeSysname` → `MarketKind` de este
   proyecto debería ser rápida (ya está casi lista en la tabla de la §3.1 de arriba: `SOCCER_UNDER_OVER`→
   `total`, `SOCCER_CORNERS_UNDER_OVER`→`corners_total`, `SOCCER_MATCH_RESULT`→`match_result`,
   `SOCCER_BOTH_TEAMS_TO_SCORE`→`btts`, `SOCCER_DOUBLE_CHANCE`→`double_chance`, etc.).
7. Registrar `'novibet'` como `BookId` (`src/books/types.ts`, `src/books/registry.ts`) y conectarlo en
   `src/cli/apostar.ts` (`ALL_BOOKS`, `NAME`, el bloque de armado) siguiendo el mismo patrón que `betway`/
   `ivibet` ahí mismo.
8. Fixtures + tests unitarios calcados de los de Betway/Ivibet.
9. **No conectar Novibet a ningún flujo automático/`--casa todas` por defecto hasta que el usuario pruebe
   a mano un armado real de principio a fin** y confirme que el cupón queda bien armado y que el guardia
   bloquea lo que debe bloquear — mismo criterio que ya se sigue para todo lo demás en este proyecto.

### 8.4 Avance (2026-10-16, noche) — lo que no depende de la captura en vivo

Hecho sin tocar `session.ts`/`feed.ts` (siguen igual que en `main`) y sin abrir ningún navegador (Brave estaba
abierto; los pasos 1–4 de §8.3 siguen pendientes y son del usuario):

- `src/books/novibet/markets.ts` — tabla `marketSysname` → tipo de mercado del catálogo (paso 6). Solo los sysnames
  **vistos en payloads reales** (1X2, 1X2 1ª mitad, doble oportunidad, ambos anotan, total de goles, total 1ª mitad,
  córners total y 1ª mitad). Algunos llegan con sufijo `_PRELIVE` (`SOCCER_MATCH_RESULT_PRELIVE`): se quita. La línea
  sale de `instanceCaption` o, si viene `null` (pasa en el detalle por partido), del texto "Más de 2.5". Cada línea es
  **un mercado aparte** (un `marketId` por línea), no varias líneas en uno.
  - `SOCCER_POINT_CARDS_UNDER_OVER` se terminó **mapeando a `cards_total`** (§8.5.5), por decisión del usuario.
    Tampoco entran córners 1X2/hándicap, "(N)º gol" ni props de jugador (sin equivalente en el catálogo).
- `convert.ts` + `engine.ts` — `NovibetEngine` sobre `BaseBookEngine` (paso 6): indexa con una llamada de feed por
  día (`offset 0..⌈ventana/24h⌉`), detalle con `eventMarketsAll` (una llamada por alias; **10 por partido** al
  resolver — ~3 s por el espaciado de 250 ms de la sesión; ajustable con `aliases`). Solo fútbol. Modo borrador:
  sin `dryRun` falla explícito. `linkFor` devuelve el sitio de apuestas, **no** la página del partido: el patrón de
  URL por partido sigue sin confirmarse (§8.2.2).
- `guard.ts` — `novibetRequestBlocked` (puro) + `NOVIBET_PLACE_TEXT`. **Decisión distinta a §8.1**: en vez de solo
  palabras clave, bajo `/spt/betslips/` un no-GET solo sale si está en `ALLOWED_BETSLIP` (hoy únicamente
  `getorcreate`), como el `ALLOWED_BETTING` de Betway. Razón: el endpoint de colocar no se conoce, y una lista de
  palabras no atrapa un nombre que no se previó. Costo: agregar una selección **falla cerrado** hasta que se
  capture la llamada real y se añada a `ALLOWED_BETSLIP` (justo lo que piden los pasos 3–4). Las palabras clave
  siguen aplicando fuera de `/betslips/`. Opción `blockForeignWrites` para el perfil real de Brave (§6).
  El `novibet_betslip_click_probe.mjs` conserva el modo por palabras clave, que es el que sirve para *descubrir*.
- `BookId` ahora incluye `'novibet'` (`src/books/types.ts`) y `NAME` en `ticket-resolve.ts`. **No** está en
  `ALL_BOOKS` ni en `--casa todas` (§8.3.9).
- Tests: `tests/unit/novibet-engine.test.ts` (fixtures reales de Necaxa–Atlas) y `novibet-slip-guard.test.ts`.
  Suite completa: 581 pasan.

**Queda para después de la captura:** `slip.ts` (selectores y llamadas de agregar/monto), conectar `apostar.ts` /
`ticket-resolve.ts` (bloque de armado + `makeNovibet`), y exponer el `id` de cada `betItem` en `feed.ts` si el
cupón lo necesita (hoy `NovibetSelection` no lo trae; `NovibetRef` identifica la selección por `marketId`+`code`).

**Idea a decidir (no implementada):** perfil propio `.profile-novibet` en vez del perfil real de Brave, como
Betway/Ivibet — evitaría tener que cerrar Brave cada vez y el riesgo de las pestañas ajenas. Duda: Cloudflare
Turnstile bloqueó un perfil limpio de Playwright (§2.1); habría que probar si un reto resuelto a mano una sola vez
queda guardado en ese perfil (`cf_clearance`).

## 8.5 Captura en vivo y `slip.ts` (2026-10-16, tarde) — el armado real ya funciona

Todo con un perfil **propio** (`.profile-novibet`, Brave como ejecutable, **anónimo**: sin cuenta, sin tocar el Brave
real del usuario) y deny-by-default a cualquier host. **Nunca se pulsó "Apostar"**. Aclara/corrige §8.2–§8.4:

1. **No hace falta el Brave real ni sesión.** Cloudflare deja pasar un perfil limpio de Brave (200, sin reto), así que
   la duda de §8.4 se resolvió: perfil propio como Betway/Ivibet; el usuario inicia sesión en esa ventana, a mano, solo
   para apostar. El cupón es anónimo (`player: Anonymous`, MXN, `oddsChangeStrategy: Reject`, máx. 30 selecciones).
2. **URL del partido**: `/apuestas-deportivas/matches/<slug>/e<eventId>` = el `path` del feed + `/e<eventId>`
   (`engine.ts` → `matchUrl`; ya no devuelve solo el sitio). Las cuotas se *muestran* en formato americano
   (`oddsRepresentation: Moneyline`), pero las llamadas llevan precio **decimal** (coincide con el feed).
3. **Llamadas de cupón** (todas `POST /spt/betslips/betslip/…?betslipId=<id>`; los nombres exactos viven en
   `ALLOWED_BETSLIP` de `guard.ts`):
   - `getorcreate` — abre/crea el cupón (la página lo dispara sola).
   - `toggleitem` — agrega **y quita** (alterna): `{betContextId: <eventId>, betInstanceId: <betItem.id>,
     marketInstanceId: <marketId>, price: <decimal>}`. Por eso `add()` mira `.marketBetItem.selected` antes de pulsar.
   - `saveamounts` — `[{combinationId, amount}]`, se dispara al teclear en el campo.
   - `clear` — la papelera del cupón.
   - Bet Builder (observadas por la otra sesión, `tools/research/novibet_betbuilder_probe.mjs`):
     `mergeBetContextSelections` (botón «Crear Bet Builder») y `togglebetbuilder` (interruptor «CA»).
   - La llamada que **coloca** la apuesta sigue sin observarse y nunca se permite. Una llamada "pelada" desde `fetch`
     da 400: la página manda ~15 cabeceras `x-gw-*` (incl. `x-gw-betslipid`); se descartó replicar su API.
4. **Interfaz** (la usa `slip.ts`): los mercados viven en pestañas = el `filterAlias` del feed (Apuestas Principales,
   Goles, Mitades, Jugadores, Especiales para jugadores, Córners, Tarjetas, Estadísticas, Especiales, Lineas Asiáticas,
   Combo Bets, Minutos). Cada mercado es `app-event-marketview#<marketId>`; los de varias líneas (goles, córners,
   tarjetas, totales por equipo) son **una sola vista cuyo `id` concatena los `marketId` de todas las líneas** y trae
   todas las cuotas en el DOM → se ubica con `[id*="<marketId>"]` y se elige la cuota por su texto. Botón =
   `sb-market-bet-item.marketDisplay_item`. **Cuidado**: los combos prearmados "NoviApuestas" (`footer_odds`,
   `bbChain_*`) también tienen cuotas, son apuestas combinadas y no se tocan.
5. **Cupón**: arranca colapsado ("Boleto N", abajo a la derecha; se abre pulsando el título, no la papelera ni la
   flecha). Hay una caja por selección (`input.betslipInput_display`) y, con ≥2 selecciones de **partidos distintos**,
   una caja **"Parley"** (la última). Con ≥2 del **mismo partido** sale «Selecciones no combinables» y solo sencillas;
   ahí aparece «Crear Bet Builder» (2–12 piernas de un partido, cuota calculada por la casa).
   - **Monto**: `fill()` deja el número a la vista pero **no guarda** (Apostar sigue gris); teclear de corrido pierde
     dígitos (cada `saveamounts` re-renderiza el campo). Se teclea un dígito y se espera su respuesta. En modo parlay
     solo se escribe en la caja «Parley» (si no existe devuelve `false` en vez de ensuciar una sencilla).
   - Banner de cookies («Aceptar») y aviso push («No, gracias», nunca «¡Sí!») tapan el cupón en un perfil nuevo.
6. **`SOCCER_POINT_CARDS_UNDER_OVER`**: Novibet lo llama «Total de tarjetas» (los rojos son otro mercado) y muestra
   "Prom. 3.6". El sysname dice *POINT* y no publica la regla de puntuación, así que un rojo podría pesar distinto que en
   Playdoit. Se mapeó igual (`cards_total`, total y 1ª mitad) como mejor esfuerzo pedido por el usuario; el cupón muestra
   el nombre de la casa. También entran los totales de goles por equipo (`SOCCER_HOME/AWAY_UNDER_OVER`, por mitad:
   `…FIRST_HALF_…`/`…SECOND_HALF_…`), verificados por la otra sesión con el feed de 6 partidos. **No** se mapean los
   `*_UNDER_OVER_3_WAY` (tienen resultado "exacta", no es un total normal) ni los córners por equipo (el catálogo no
   tiene ese tipo).
7. **Implementado**: `src/books/novibet/slip.ts` (`NovibetSlip`: `add`, `setStake`, `view`, `createBetBuilder`,
   `remove`, `clear`, `release`, `close`, `screenshot`) + `guard.ts` + `markets.ts` ampliado. Probado en vivo con
   `tools/research/novibet_slip_smoke.mts`: parlay de 2 partidos con monto 10 ✔, no combinables detectado ✔,
   Crear Bet Builder ✔, el guardia no bloqueó nada de lo permitido. Sondas: `novibet_betslip_click_probe.mjs`
   (captura de llamadas), `novibet_tabs_probe.mjs`, `novibet_api_probe.mjs` (la vía de API, descartada),
   `novibet_cards_probe.mjs`, `novibet_match_url_probe.mjs`.
8. **Pendiente** (lo de este punto quedó resuelto en §8.6): conectar `NovibetSlip`/`NovibetEngine` a `apostar.ts` y
   `ticket-resolve.ts`, y que el usuario pruebe a mano un armado real antes de entrar a `--casa todas` (§8.3.9).

## 8.6 Integración y demo (2026-10-16, tarde)

**Cómo se usa.** Novibet solo entra pidiéndola **por nombre** (`OPT_IN_BOOKS`; "todas" no la incluye):

```
npx tsx src/cli/qb.ts apostar parlay "Necaxa vs Atlas más de 2.5 goles" "Necaxa vs Atlas ambos equipos anotan" \
  "Atlante vs Pumas más de 9.5 córners" --casa novibet --monto 10
npx tsx tools/novibet_cotizar.mts parlay "…" "…"     # solo cotiza (no toca el cupón)
```

- **Una sola ventana** (perfil `.profile-novibet`) lee el feed (`NovibetSlip.fetchJson`, solo `/spt/feed/…`) y arma el cupón;
  las operaciones del navegador van en cola (una a la vez). `NovibetEngine` recibe esa ventana como sesión
  (`FeedSession`), así que ya no hace falta cerrar el Brave real para cotizar.
- **Flujo de `prepareTicketCore`**: cotiza (por defecto lee solo las 5 pestañas que `markets.ts` sabe mapear) → vacía el cupón
  de la ventana (es solo de QuantumBet y persiste entre corridas) → agrega las piernas → si un partido trae ≥2 piernas,
  pulsa «Crear Bet Builder» una vez por partido (la cuota combinada la fija la casa; no es el producto) → escribe el monto
  (en la caja «Parley» si hay Parley; en la única si todo quedó en un Bet Builder o es sencilla) → `release()` → avisa.
  Avisa si la casa movió la cuota (>4 %), si no vio todos los «Creador de apuestas» y si hay que iniciar sesión.
  Pruebas con motores falsos (nunca navegador real): el núcleo genérico (Playdoit servicio/motor, Ivibet sin sesión, Betway,
  los aborts de equipo no reconocido / sin motor disponible) en `tests/unit/ticket-resolve.test.ts`; lo específico de Novibet
  (Bet Builder, piernas que se pisan, `sameEventGroups`) en `tests/unit/ticket-novibet.test.ts`.
- **Novibet sí combina piernas del mismo partido** (Bet Builder, 2–12 por partido); las demás casas no. Más de 12 en un
  partido se rechaza al cotizar.
- **Partido a punto de empezar**: Novibet lo pasa a «en vivo» ~2 min antes del saque y quita el mercado pre-partido aunque
  el feed lo siga listando; el motor lo rechaza (`EVENT_NOT_OPEN`) si faltan <3 min.
- **Cableado**: `apostar.ts` (retiene la ventana hasta Enter/Ctrl+C), `ticket-route.ts` + `ticket-ui.html` (casilla Novibet),
  `system.ts` (activa la ventana si `QB_BOOKS` incluye `novibet`; **no** entra a la comparación de Telegram: abriría el
  navegador en cada pick). Para el servicio 24/7 hace falta ponerla en `QB_BOOKS` y reiniciarlo (`tools/service.sh restart`).
- **Candado de perfil**: `SingletonLock` es un symlink a la nada; `fs.existsSync` lo seguía y daba siempre `false`. El helper
  `profile.ts` (`profileHolderPid`, con readlink + `kill -0`) lo corrige en `slip.ts` y en `session.ts` (el feed del Brave
  real de FKG Scout). Si el usuario cierra la última ventana, Brave sigue vivo reteniendo el perfil: `NovibetSlip` termina
  su propio Brave y relanza; si lo tiene otro proceso, error claro con su pid.
- **Demo real** (2026-10-16 10:2x, perfil propio, anónimo): parlay de 3 piernas, Bet Builder de las 2 de Necaxa–Atlas
  (-103), parlay con córners de Atlante–Pumas, monto $10 → el cupón mostró +252 (3.52). Nada apostado.
- **Piernas redundantes en un Bet Builder** (hallazgo de la sesión del Bet Builder): dos líneas del mismo mercado y partido se
  pisan (más de 9.5 córners ya incluye más de 7.5); Novibet quita la sobrante («Esta opción será eliminada… no aumenta el
  momio total… Eliminar selecciones innecesarias») y cotiza como si no estuviera (3 piernas → 1.87, no el producto 2.26).
  `parseSlipText` lo marca (`redundant`) y el flujo de ticket avisa. La otra sesión lo detecta antes de armar en
  `src/books/novibet/picks.ts` (UI propia `npm run novibet:ui`, camino directo sin `ticket-resolve`).
- **La sesión sí persiste** entre reinicios del navegador (probado por la otra sesión en `.profile-novibet-bb`: logueado
  tras cerrar y reabrir); falta confirmarlo en `.profile-novibet`.
- **Cuotas en decimal o americano** (preferencia de la página, cambia): `parseSlipText` entiende ambas y siempre devuelve
  `american` (string, `Number()` seguro) y `decimal`/`parleyDecimal`. Un lector solo-americano no veía el «Parley» en una ventana
  en decimal y escribía el monto en la caja del Bet Builder (una sencilla) en vez de en la del Parley (visto 2026-10-16).
- **Banner amarillo** para saber de quién es cada ventana: `NovibetSlip({ banner })` pinta una píldora arriba al centro (clics
  la atraviesan, se repone si la página re-renderiza). `apostar` usa «AGENTE «JORNADA» · QuantumBet» (`QB_NOVIBET_BANNER` lo
  cambia). El script va como **texto plano**, no como función: `tsx`/esbuild inyecta `__name` en las funciones que se pasan
  al navegador y allí fallan en silencio (el primer intento no pintaba nada).
- **Piernas que se pisan** (más de 9.5 córners ya incluye más de 7.5; más de 2.5 y menos de 1.5 no pueden cumplirse a la vez):
  `legOverlaps` (misma regla que `checkLegs` de `picks.ts`) avisa en la cotización de `--casa novibet` y bloquea las imposibles.
- **Sigue pendiente**: el usuario prueba un armado a mano de principio a fin (iniciar sesión en la ventana propia y dar él
  el clic en «Apostar»); comprobar si la cookie de sesión persiste en `.profile-novibet`; la opción en el menú de Telegram
  (`decision.ts`, solo al final); y Novibet en `--casa todas` solo tras esa prueba.

## 8.7 Metedor de apuestas (`npm run novibet:ui`): cómo lee lo que escribes (2026-10-21)

El extractor es `src/books/novibet/picks.ts` (pruebas en `tests/unit/novibet-picks.test.ts`, con payloads reales del feed).
Formas que entiende, una jugada por línea:

| Escribes | Lo entiende como |
|---|---|
| `Rapid–Hartberg Total goles +1.5 1.11` | goles del partido, más de 1.5 (la cuota de la tabla solo sirve para avisar si se movió) |
| `Kiel–Hertha Goles Hertha +0.5` | goles de Hertha (visita) |
| `Everton más de 0.5 goles` | goles de Everton en su **próximo** partido (un solo equipo = total de ese equipo) |
| `Everton partido más de 2.5 goles` | total del partido de Everton |
| `Man City Ipswich gol Primer Tiempo` | equipos pegados: prueba todas las particiones y se queda con un partido real; «gol» en un tiempo sin número = más de 0.5 |
| `Birmingham vs QPR - Birmingham más de 0.5 goles` | partido + equipo tras el guion: goles de Birmingham City en Birmingham City–Queens Park Rangers |
| `Birmingham–QPR: Birmingham +0.5 goles` | igual, con dos puntos |
| `PSV Eindhoven gana` · `PSV vs Willem II gana PSV` | 1X2 a 90 min: gana ese equipo (un solo equipo = su **próximo** partido) |
| `PSV–Willem II empate` | 1X2: empate |
| `PSV o empate` · `PSV no pierde` · `PSV–Willem II 1X` | doble oportunidad |
| `PSV sin empate` | «Apuesta sin empate» (si empatan, se devuelve) |
| `PSV–Willem II ambos anotan` · `… ambos anotan no` | ambos anotan: sí / no |
| `PSV gana primer tiempo` | cualquiera de los anteriores, de ese tiempo |

- **Abreviaturas**: prefijos («Man» = Manchester), una letra de diferencia, `utd/spurs/wolves/nottm/gladbach/boro/barca/atleti`
  y **acrónimos** (QPR = Queens Park Rangers, PSG, WBA).
- **Nombres que coinciden con varios equipos** («Birmingham» = Birmingham City y Birmingham Legion): ya no se toma el más
  próximo en silencio. Si escribiste la cuota y **solo un** partido la tiene parecida (±0.05 o ±5 %), se usa ese y lo dice.
  Si no, la jugada sale con una **lista desplegable** (partido · liga · hora · cuota de esa línea en cada uno); al elegir,
  se vuelve a meter todo con esa elección. No cuentan como duda el mismo equipo en otra jornada (se toma el próximo) ni su
  femenil / Sub-19 / filial («Everton (F)», «Rapid Vienna II»), salvo que lo escribas.
- **Un equipo coincide y el rival no** («Waalwijk vs Volendam», cuando Novibet trae RKC Waalwijk–Almere City y
  Volendam–De Graafschap): la jugada sale con la lista de esos partidos, con liga, hora y cuota. Se confirma por la hora y se
  vuelve a meter todo; aquí nunca se elige solo, ni siquiera por la cuota de la tabla.
- **Si queda una jugada sin resolver y otras sí**, no se toca el cupón hasta decidir: *Armar el cupón sin la que falta*,
  *Dejarlo* (no arma nada) o *Esperar: la integro yo a mano* (arma lo que sí está, sin monto, y deja la ventana lista).
- Nada se sustituye por algo parecido: si la línea no existe dice cuáles sí ofrece Novibet; si no hay partido, lo dice.
  «PSV–Willem II gana» (sin decir quién) se rechaza pidiendo el equipo. Hándicap, gana a cero, marcador, tarjetas y goleador
  todavía no se leen aquí: la fila se omite con esa razón.

## 8.8 Novibet en los avisos de Telegram y básquetbol (2026-10-22)

- **Avisos**: con `novibet` en las casas del día (`qb plan casas playdoit,novibet`), cada pick se cotiza también en Novibet y
  la tarjeta trae su botón («Novibet 2.12»). Al elegirla y poner monto, el bot arma el cupón en la ventana propia
  (`.profile-novibet`): selecciones, Bet Builder si hay ≥2 piernas del mismo partido y el monto. «Apostar» lo pulsas tú.
  La ventana se abre con el primer pick que Novibet pueda tener (fútbol o básquetbol) y la cotización y el cupón comparten
  esa misma ventana (Cloudflare solo confía en un navegador real; la versión sin ventana recibe 403).
- **Básquetbol**: el cupón diario de básquetbol es `location/v2/4324/5117403/<día>/` (sale de `dailyCouponInfo` del
  cupón de navegación `navigation/coupon/v2/4324/4372811`; `tools/research/novibet-menu-recon.mts`). Se leen las pestañas
  MAIN, HALVES y TEAMS. Mapeado (`markets.ts`): Ganador (incl. prórroga) → 219, Handicap y Handicap (adicional) → 223,
  Total de puntos (+ adicional) → 225, totales por equipo → 227/228, y la 1ª mitad → 64/66/68/69/70. El resultado a 3
  opciones (tiempo regular) no tiene equivalente y no se ofrece.
- Probado en vivo el 22/10 con PHI 76ers vs CLE Cavaliers: las 5 cotizaciones (ganador, hándicap +8.5, total 230.5,
  1ª mitad 116.5, total de CLE) y un Bet Builder de 2 piernas armado con $20 (cuota 2.00), después vaciado.

## 8.9 Cuota real del Bet Builder antes de armar (2026-10-22)

Novibet no tiene una llamada de solo lectura para cotizar un Bet Builder: el precio vive en el cupón del servidor después de
`toggleitem` (cada pierna) y `mergeBetContextSelections` («Crear Bet Builder»). El cotizador (`src/books/novibet/pricer.ts`) usa
**su propio cupón anónimo** en una ventana oculta con perfil aparte (`.profile-novibet-pricer`), nunca tu ventana de Novibet:
`getorcreate` → `clear` → `toggleitem` × piernas → `mergeBetContextSelections` por partido → lee
`state.combinations[0].prices.current.value` → `clear`. Guarda: solo GET y esas 4 llamadas POST; sin monto, no se puede colocar.
Hacen falta las cabeceras `x-gw-*` de la app (sin ellas Novibet responde 400) y el `id` de cada selección (`betInstanceId`), que
ya viene en el feed. Medido en vivo: «Flamengo o empate + Más de 2.5» = 2.20 (producto 2.23); con CLE Cavaliers (2.15) = 4.73.
Si el perfil nuevo choca con Cloudflare, se abre una vez con ventana. En la tarjeta: «Novibet 2.20 · Bet Builder»; si no se pudo
cotizar, el producto con «Bet Builder, cuota aprox.».

## 8.10 La página «Meter apuestas» arma en Novibet, Playdoit o las dos (2026-10-22)

`npm run novibet:ui` (http://127.0.0.1:8790) tiene el selector **Casa: Novibet · Playdoit · Las dos**. El lector de jugadas es el
mismo (abreviaturas, «A vs B - Equipo», lista para elegir partido cuando un nombre es ambiguo). Para Playdoit, las jugadas ya
resueltas con los nombres de Novibet se convierten en apuesta v2 (`picksToBetLegs` en `picks.ts`: total / goles de un equipo /
córners del partido o de un equipo, por mitad) y van a `POST /v2/bets/prepare?hold=1` del servicio de QuantumBet encendido, que
arma su cupón (con «Crear apuesta» si hay piernas del mismo partido). Probado en vivo: «Flamengo vs Estudiantes más de 2.5 goles»
+ «… - Flamengo más de 1.5 goles», $20, Las dos → Playdoit «Crear apuesta» 2.30 · Novibet Bet Builder 2.22 (sin apostar).
Sin el servicio encendido, Playdoit lo dice y Novibet funciona igual.

## 8.11 «Meter apuestas»: básquetbol, partidos en vivo y sesión que sobrevive al reinicio (2026-10-30)

- **Básquetbol** (`picks.ts`): «X gana» = Ganador con prórroga incluida (`BASKETBALL_MATCH_RESULT_NODRAW`), «más de 220.5 puntos» del
  partido o de un equipo (con la línea ≥ 50, «puntos» se puede omitir) y «X hándicap -4.5» (hace falta la palabra: «X -4.5» a secas no
  se adivina). Las líneas de «(adicional)» cuentan como el mismo mercado. Por 1.ª mitad: ganador, hándicap y puntos; 2.ª: ganador.
- **Qué deporte**: lo escrito manda («NBA», «básquetbol», «fútbol»); si no, el mercado (puntos/hándicap = básquetbol; goles, córners,
  empate, doble oportunidad… = fútbol). «X gana» busca en los dos: si el nombre existe en ambos, pregunta, y la opción dice «Básquetbol».
- **En vivo**: `location/v2/4324/4390/` trae todo lo que se juega ahora (`betViews` por deporte → `competitions` → `events`, sin hora de
  inicio). Se lee antes que los listados diarios; un equipo que juega ahora es ese partido, aunque tenga otro después (se avisa con «también
  coincide»). La URL de pre-partido redirige sola a `/apuesta-en-vivo/`. Esa página **no pone el `marketId` en el DOM**
  (`app-event-marketview` sin `id`), así que `slip.ts` reconoce el mercado por su título (`app-bet-title`, igual al `groupCaption` del feed o,
  si no hay, al `caption`). Probado el 30/10 con Lyon Villeurbanne vs Baskonia: ganador, puntos y hándicap, solo una selección a la vez.
- **Nombres**: «Asvel» = Lyon Villeurbanne; la NBA llega como «CLE Cavaliers» y también vale la ciudad completa. Si solo coincide parte del
  nombre, se listan los parecidos con su hora; nunca se elige solo.
- **Sesión**: el login de Novibet es una cookie de sesión (`.AspNet.SharedAuth`), que el navegador borra al arrancar; `--restore-last-session`
  no la conserva con un cierre normal. `slip.ts` le pone caducidad (30 días) cada 10 s y al cerrar, solo en cookies de `novibet.mx`: queda en
  el perfil, sin archivos nuevos ni contraseña. La casa sigue decidiendo cuánto dura el login, y cerrar sesión borra la cookie. La página usa
  `closesOnSignals`: Playwright no maneja las señales, porque su salida mataba a Brave antes de escribir las cookies y Ctrl+C perdía un login reciente.
  Sin ese modo (bot, `qb apostar`), un login de los últimos ~30 s puede perderse con Ctrl+C. Mecánica probada con perfiles desechables;
  con una cuenta real la prueba es entrar, reiniciar y mirar el estado de la página.

## 8.12 El bot da el clic de «Apostar» en Novibet (2026-11-06)

Igual que en Playdoit: en Telegram eliges casa → monto → ✅ Apostar → tu código 2FA → el bot da **un** clic en «Apostar» del
cupón de la ventana de Novibet. Solo con `QB_ALLOW_PLACEMENT=1`.

- **Antes del clic** (`slip.ts` `place`): el cupón debe ser el que se armó para ESA apuesta (`claim(requestId)` al armar; cualquier
  `clear`/`add`/`remove` posterior lo suelta), con el mismo número de selecciones, el monto aprobado visible en las cajas, sesión
  iniciada y el botón «Apostar» visible y activo. Si algo no cuadra, no hay clic y se dice por qué.
- **Red**: el guardia vuelve a encenderse y arma un permiso de **un solo uso** (`novibetPlacementCandidate`, guard.ts): la primera
  escritura a Novibet que el guardia bloquearía y que no sea cuenta/pagos/retiros/cash-out/cerrar sesión sale una vez y queda en el
  log (`[novibet] ALLOWED one placement request …`). Capturada en la primera apuesta real (2026-11-06, «Apostar $20.00» → 200):
  **`POST /spt/betslips/betslip/submit`**; desde entonces el permiso deja salir SOLO esa llamada (`NOVIBET_PLACE_CALL`, guard.ts).
- **Después**: veredicto por la respuesta y el texto del cupón (`placeVerdict`): aceptada, rechazada, cambió la cuota (el cupón es
  `oddsChangeStrategy: Reject`, nunca se aceptan cambios), saldo insuficiente o **no confirmada** — en ese caso no se deja volver a
  tocar «Apostar» (se revisa «Mis apuestas» a mano). Capturas antes/después en `logs/screens/`.

## 9. Más sondas genéricas (`tools/research/`)

Mismo perfil real de Brave y mismo deny-by-default que `novibet_recon.mjs` (§2), pero para investigar sin repetir todo el
guion de ese script:

- `novibet_probe.mjs` — pide URLs concretas por `fetch` desde la misma pestaña ya cargada (`page.evaluate`, cookies
  reales incluidas) en vez de solo grabar lo que la página carga sola; sirve para probar un endpoint puntual
  (`node tools/research/novibet_probe.mjs <outdir> <url1> [url2…]`).
- `novibet_deep_recon.mjs` — como `novibet_recon.mjs` pero en varios pasos dentro de la misma sesión (lista de rutas),
  grabando red + screenshot + HTML por paso; útil para mapear un flujo completo (p. ej. menú → liga → partido) en una
  sola corrida en vez de repetir el recon página por página.
