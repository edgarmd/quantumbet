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

## 6. Nota de seguridad de esta sesión

El recon se hizo sobre el perfil real de Brave del usuario con deny-by-default activo para **toda** petición no-GET, a
**cualquier** host (no solo Novibet) — por diseño, ya que el perfil tenía otras pestañas abiertas (WhatsApp Web,
Claude.ai, build.nvidia.com) que Brave restauró al lanzar el contexto. El guardia bloqueó, entre otras,
un `POST .../api/auth/logout` de `claude.ai` que de otro modo habría cerrado esa sesión — confirma que el
deny-by-default también protege pestañas ajenas a la casa que se está investigando. Brave se cerró con autorización
del usuario y no se tocó nada dentro de las otras pestañas.
