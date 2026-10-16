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
