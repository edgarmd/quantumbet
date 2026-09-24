# 04 · Red, API interna y modelo de datos

## Tecnologías de transporte detectadas

| Mecanismo | ¿Se usa? | Detalle |
|---|---|---|
| REST/JSON (fetch) | **Sí, todo** | Altenar `sb2*-altenar2.biahosted.com/api/…` y shell `www.playdoit.mx/api/…` |
| GraphQL | No | — |
| WebSocket | Solo tracker | `wss://mq.thesports01.com/mqtt` (MQTT, topic `v3/live/m1/<matchId>`), marcador en vivo. **No transporta cuotas.** `GetDefaultSystemParams.wsapiSocketsEnabled=["EventDetails"]`, pero no se abrió ningún socket de cuotas (prematch ni live). |
| SSE | No | — |
| Polling | **Sí** | Listas live 5 s, upcoming 30 s, detalle de evento live ~5.1 s, cupón `GetOddsStates` 2.5 s (live) / 60 s (prematch) |

## Parámetros comunes

```text
culture=es-ES & timezoneOffset=360 & integration=playdoit2 & deviceType=1 & numFormat=en-GB [& countryCode=MX]
```

- `culture` cambia idioma de nombres de mercados/selecciones y de selecciones nacionales
  (`es-ES`: "México vs. Colombia (Partidos Amistosos Internacionales)"; `en-GB`: "Mexico vs. Colombia (Int. Friendly Games)").
  Los clubes casi no cambian.
- Los precios siempre llegan en **decimal** (4 decimales); la UI los muestra en americano (`oddsFormat: 2`).

## Endpoints de datos (públicos, anónimos, solo lectura)

Base: `https://sb2frontend-altenar2.biahosted.com/api/`

| Endpoint | Método | Parámetros propios | Devuelve | p50 (keep-alive) | Tamaño | Cache |
|---|---|---|---|---:|---:|---|
| `widget/SearchEvents` | GET | `searchString` (≥3) | eventos **sin mercados**, ligas, competidores (máx. 10) | 145 ms | 1–6 KB | — |
| `widget/GetEventsByChamp` | GET | `champIds` (**solo respeta el primero**) | eventos de la liga + **mercados principales con cuotas y línea `sv`** | 91 ms | 20–80 KB | — |
| `widget/GetUpcoming` | GET | `sportId`, `eventCount` (≤100), paginado `pageCount` | próximos eventos + mercados principales | 94 ms | 28–270 KB | max-age 3 |
| `widget/GetLivenow` | GET | `sportId`, `eventCount` (≤100?) | eventos en vivo + mercados principales | 96 ms | ~80 KB | max-age 3 |
| `widget/GetEventDetails` | GET | `eventId`, `showNonBoosts=false` | **todos** los mercados/cuotas del evento | 137 ms | ~1.1 MB | — |
| `Widget/GetEventsByOdds` | GET | `oddIds` (lista) | evento/mercado/cuota mínimos para esas selecciones (lo que usa el cupón) | 94 ms | ~1.2 KB | max-age 3 |
| `Widget/GetOddsStates` | POST | body JSON (abajo) | `price`, `oddStatus`, `isLive` actuales por selección | 93 ms | 0.2 KB | — |
| `widget/GetSportMenu` | GET | `period` (0 = todo) | deportes → categorías → ligas con conteos | 56 ms | 103 KB | max-age 15 |
| `Widget/GetSportInfo` | GET | — | catálogo de deportes | — | 13 KB | — |
| `widget/GetBreadcrumbs` | GET | `sportId`, `eventId` | ruta del evento | — | — | — |
| `Scoreboard/GetScoreboardInfo` | GET | `eventId` | marcador | — | — | — |

Otros observados (no necesarios para preparar apuestas): `GetTopEvents`, `GetHighlights`, `GetPopularBets`,
`GetFavouritesChamps`, `GetTopSportMenu`, `GetStreamingEvents`, `GetMarketDisplaySettings`, `GetPromos`,
`BetCards/GetBetCards`, `BetMentor/GetSettings`, `WidgetBonus/GetMultipleBonuses`, `BoostedBets/GetCountsByIntegration`.

### Body de `GetOddsStates` (formato exacto del cupón)

```json
{
  "culture": "es-ES", "timezoneOffset": 360, "integration": "playdoit2", "deviceType": 1,
  "numFormat": "en-GB", "countryCode": "MX",
  "odds": [{ "oddId": 4531683724, "price": 1.7143, "eventId": 17641964, "marketTypeId": 18,
             "spov": "2.5", "selectionTypeId": 12, "sportTypeId": 1, "isBoost": false, "marketSliceType": 0 }]
}
```
Respuesta: `{"oddStates":[{"id":4531683724,"intSelectionId":10699,"intEventId":17641964,"price":1.7143,"oddStatus":0,"isLive":false,"isDirectBB":true}]}`

## Endpoints de sesión / cuenta / colocación

| Endpoint | Uso | Política del motor |
|---|---|---|
| `www.playdoit.mx/api/player/initDetails` | Sin sesión: `{"error":"NoAvailableSessionException","errorCode":115}` | **Health-check de sesión** (GET desde la página, mismo origen) |
| `sb2auth…/WidgetAuth/SignIn`, `/Refresh`, `/GetSystemParams` | Auth del SDK con el token del shell | Solo observar |
| `sb2betgateway…/api/widget/placeWidget` | **Colocar apuesta** | ⛔ **Bloqueado por defecto** (route abort) |
| `sb2betgateway…/api/widget/placeToto` | Colocar quiniela | ⛔ Bloqueado |
| `sb2betgateway…/api/WidgetBetOperations/processPendingBet` | Confirmar apuesta pendiente | ⛔ Bloqueado |
| `sb2betgateway…/api/WidgetBetOperations/cancelBet`, `widgetCashout` | Cancelar / cashout | ⛔ Bloqueado |
| `sb2betslip…/api/Betslip/reserveBet`, `Itcomb/Validate`, `Suggestion/Find` | Reserva/validación de cupón | No usar |
| `sb2betgateway…/SkinConfig/SetUserDefaultStake` etc. | Cambia configuración de cuenta | No usar |

## Modelo de datos (formato normalizado de Altenar)

Todas las respuestas de listas comparten un formato **normalizado por IDs** (tipo base de datos):

```text
{ events[], markets[], odds[], sports[], categories[], champs[], competitors[], headers[] }

event  { id, name, sportId, catId, champId, startDate, status, competitorIds[], marketIds[],
         liveTime?, score?, extId, code, isBooked, isParlay, offers[], mc (nº mercados) }
market { id, typeId, sportMarketId, name, oddIds[], sv? (línea: "2.5", "-4.5"; compuesta en periodos:
         "7.5|1" = línea|cuarto, tenis "1|12.5" = set|línea), sn? }
odd    { id, typeId (tipo de selección), name, price (decimal), oddStatus, competitorId?, isMB, isDBB, offers[] }
```

`GetEventDetails` usa otra forma: `{ id, name, sport, champ, category, competitors[], marketGroups[],
markets[] (con desktopOddIds 1D/2D), childMarkets[] (con sv), odds[] }`. En detalle, **las distintas
líneas de un total/hándicap se agrupan en un único mercado** (variant 8/slider) y la línea **solo aparece
en el nombre de la cuota** (`"Más de 2.5"`, `"Atlante FC (+1.5)"`). En listados y en `GetEventsByOdds`,
cada línea es un mercado independiente con `sv`.

### Enums (extraídos del código del SDK)

| Enum | Valores |
|---|---|
| `oddStatus` | `Open 0`, `Win 1`, `Lost 2`, `Deleted 4`, `HalfLost 5`, `HalfWin 6`, `Suspended 7`, `Disabled 8` |
| Estado de selección en cupón | `Ok 0`, `Suspended 1`, `Incompatible 2` |
| Formato de cuota | `Decimal 0`, `Fractional 1`, `American 2`, `HongKong 3`, `Indonesian 4`, `Malaysian 5` |
| Tipo de apuesta (cupón) | `Single 0`, `Multiple 1`, `System 2`, `Teaser 3` (con 2 selecciones el cupón emitió `betType: 2`) |
| Política cambio de cuota | `AlwaysAsk 0` (defecto), `AcceptHigherOdds 1`, `AcceptAnyOddsChange 2`, `TryAcceptInitialOdds 3` |
| Errores de colocación | `General 0, Limits 1, IncOdds 2, EventsError 3, SelectionError 4, InternalError 5, OddsChanged 6, MinStake 7, RepeatedBet 8, … InsufficientFunds 15 … DisabledLive 26, DisabledPreLive 27 … UserIsLocked 31 … MaxOdds 33 … LimitExceeded 38 … DailyBetsLimit 46 … HardMaxStake 52, GeoIpCountryBlocked 54 …` (57 códigos) |

### Tipos de selección (`odd.typeId`)

| typeId | Significado |
|---:|---|
| 1 / 2 / 3 | Local (competidor 1) / Empate / Visitante (competidor 2) — también "jugador 1/2" en tenis |
| 12 / 13 | Más de / Menos de |
| 1714 / 1715 | Hándicap local / visitante |
| 1711 / 1712 / 1713 | Hándicap europeo local / empate / visitante |
| 9 / 10 / 11 | Doble oportunidad 1X / 12 / X2 |
| 74 / 76 | Sí / No |
| 7 | Ninguno (primer gol, etc.) |

> En deportes de EE.UU. el nombre del evento es `"Visitante @ Local"` (`"ATL Falcons @ GB Packers"`)
> **y `event.competitorIds` sigue ese orden: `[visitante, local]`** (verificado en 100 % de eventos NFL,
> MLB, NBA y NHL de los fixtures), mientras que en fútbol es `[local, visitante]`. La cuota `typeId 1`
> **siempre es el local**. El motor deriva local/visitante del `competitorId` de la cuota `typeId 1`
> (respaldo: presencia de `" @ "` en el nombre), nunca del orden de `competitorIds`.

### Catálogo de mercados por deporte (`market.typeId`)

| Deporte (sportId / sportTypeId) | Ganador | Hándicap / spread | Total | Otros relevantes |
|---|---|---|---|---|
| Fútbol (66 / 1) | 1 (1X2 tiempo reg.) | 16 (asiático), 14 (1X2 hándicap) | 18 | 10 DC, 11 DNB, 29 BTTS, 19/20 total local/visita, 8 primer gol, 45 marcador exacto, 166 córners, 139 tarjetas · 1ª mitad: 60 1X2, 63 DC, 64 DNB, 66 hcp, 68 total, 75 BTTS · 2ª mitad: 83, 85, 86, 88, 90, 95 |
| Fútbol americano (75 / 20) | 219 (incl. prórroga) | 223 | 225 | 227/228 total local/visita · 1ª mitad 60/64/66/68 · cuartos 235 (1X2), 302 (DNB), 303 (hcp), 236 (total) — **mismo typeId para Q1/Q2/Q3, distinguir por nombre** |
| Baloncesto (67 / 12) | 219 | 223 | 225 | 227/228, 1ª mitad 66/68, cuartos 303/236 |
| Béisbol (76 / 13) | 251 (incl. extra innings) | 256 (run line) | 258 | 260/261 total local/visita |
| Hockey (70 / 16) | 406 (incl. OT y penaltis) | 410 | 412 | 1 (1X2 tiempo reg.), 11, 18, 10, 29, 414/415 · 1er periodo 443/460/446 |
| Tenis (68 / 4) | 186 | 187 (juegos), 188 (sets) | 189 (juegos) | 202 ganador 1er set, 204 total juegos 1er set |

Los listados (`GetEventsByChamp`/`GetUpcoming`/`GetLivenow`) incluyen por evento los mercados de
cabecera ("headers") de la liga: fútbol `1, 18, 10, 29, 11`; NFL/NBA `219, 223, 225`; MLB `251, 256, 258`.
**Con eso se resuelven la mayoría de tips (ganador, spread y total en la línea principal) sin pedir el detalle del evento.**

## Normalización de nombres (hallazgos de la búsqueda)

- `SearchEvents` es **substring sensible a acentos** y a la forma exacta:
  - Club América de Liga MX se llama **`"America"`** (sin acento); `"américa"` solo devuelve "América-MG".
  - `"atletico"` → "Atletico San Luis", "Atletico Morelia"; `"atlético"` → "Atlético de Madrid", "Atlético-MG".
  - `"club america"` → 0 resultados (sin tokenización).
- Máximo **10** resultados; para términos comunes se llenan con **e-sports/virtuales** (`"Manchester City (MADNESS) vs. Real Madrid (SPARTAN)"`, "H2H GG League", "Volta") → riesgo real de falso positivo.
- Deportes de EE.UU. con abreviaturas: `"NY Yankees"`, `"KC Chiefs"`, `"MIA Dolphins"`, `"TB Rays"`.
- Nombres con **tabuladores/espacios** sobrantes: `"GB Packers\t"`, `"Deportivo Alavés\t\t"`.
- Marcadores de equipo no principal: `(F)` femenil, `Sub-21`, `U21`, `Reserves`, `B`.
- Tenis dobles: `"Alcaraz C / Mensik J vs. Bublik, Alexander / Fritz, Taylor"`.

## Frecuencias de refresco del propio widget

| Recurso | Intervalo |
|---|---|
| `GetLivenow` | 5 s |
| `GetUpcoming` | 30 s |
| `GetEventDetails` (evento live abierto) | ~5.1 s |
| `GetLiveOverview` | 10 s |
| `GetOddsStates` (cupón, selección live) | 2.5 s |
| `GetOddsStates` (cupón, selección prematch) | 60 s |
