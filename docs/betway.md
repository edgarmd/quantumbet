# Betway México (modo borrador) — 2026-10-08

Integración de Betway como cuarta casa, **solo borrador**: resuelve un pick a evento, mercado y selección con su cuota
actual, la referencia de la selección (`outcomeId`) y el enlace al partido. **No inicia sesión, no coloca y no toca el
cupón**: la apuesta la hace el usuario. Misma arquitectura que 1xBet (ver [onexbet.md](onexbet.md)); el plan completo
está en [archivo/plan/02-plan-1xbet-betway-draftea.md](archivo/plan/02-plan-1xbet-betway-draftea.md).

## Acceso (spike B0, resuelto)

- `fetch` de Node **sin navegador ni cookies** llega a la API con un `User-Agent` normal (Cloudflare la protege pero hoy no
  desafía peticiones normales). El 2026-10-01 un perfil limpio de Playwright sí se atoró en Cloudflare: **el estado cambia**,
  hay que volver a medirlo si algo falla. Plan B (no implementado): transporte con Playwright persistente o el perfil de Brave.
- No hace falta cuenta para leer. La colocación sigue sin identificarse ni implementarse aquí.

## API pública (`https://betway.mx/mx/api/sports/content/…`, POST JSON)

Cuerpo común: `{ BrandId:3, LanguageId:26, TerritoryId:143, TerritoryCode:"MX", ClientTypeId:2, JurisdictionId:7,
ClientIntegratorId:1, CorrelationId:<uuid> }` + campos propios.

| Endpoint | Uso |
|---|---|
| `getTopGroups` (`CategoryCName`, `GroupLimit:200`) | **todas** las ligas de un deporte con `FixturesCount` (48 de fútbol, 21 de tenis…) |
| `getGroup` (`GroupCName`, `CategoryCName`, `SubCategoryCName`) | partidos próximos de una liga (`EventSummaries` con hora, cualquier fecha) |
| `getEventsWithMultipleMarkets` (`EventMarketSets:[{EventIds≤15, IncludeAllMarkets:false, MarketCNames:["none"]}]`) | cabeceras ligeras (nombres, hora, `SportsRadarId`) |
| `getEventDetails` (`EventId`) | **un** partido con todos sus mercados y selecciones (~350 KB en fútbol) |
| `GET /mx/es-mx/sports/cat/<deporte>/calendar` | HTML cuyo payload lista los ids de **hoy y mañana** de todas las ligas (incluye las que `getTopGroups` no trae) |

- La página del calendario **no admite fecha** (probado `day=`, `date=`, `startDate=`): solo hoy y mañana. Por eso el índice
  combina calendario + `getGroup` de cada liga (que sí trae toda la ventana).
- `SportsRadarId` (numérico) es el mismo id que el `sr:match:<id>` de Ivibet: **clave para cruzar partidos entre casas**
  (aún no se usa en el emparejamiento; el resolver sigue cruzando por equipos y hora).
- Ninguna otra ruta se puede llamar: `HttpTransport` (lista blanca) rechaza antes de salir a la red cualquier otra, incluidas
  `…/betting/…/generatebets`, `placebets` y los de cuenta/login (`tests/unit/betway.test.ts`).

## Índice y refresco

Por deporte: `getTopGroups` → `getGroup` por liga → (+ calendario en rastreos completos) → cabeceras en lotes de 15. Se descartan
partidos en vivo, virtuales (eSports), "outright", de otra categoría y fuera de la ventana (72 h). Rastreo completo cada 3 h y
refrescos ligeros (solo ligas con partidos) cada 20 min; concurrencia 3 y pausa de 150 ms por petición.

## Mercados (los mismos del catálogo de Playdoit e Ivibet que Betway ofrece)

La tabla está en `src/books/betway/markets.ts` y se guía por `MarketCName` (con periodo y equipo dentro del slug), `Handicap` y
`TeamCName` de cada selección. Verificado en vivo el 2026-10-08.

| Deporte | Mercados |
|---|---|
| Fútbol | 1X2 · doble oportunidad · DNB · ambos anotan · total · hándicap de 3 vías · par/impar · córners · total por equipo · victoria sin recibir gol · marcador exacto · HT/FT · 1X2 + ambos anotan · ambos anotan + total; 1ª y 2ª mitad donde el catálogo los tiene |
| Básquet / NFL | ganador (incl. prórroga) · hándicap · total · total por equipo |
| Béisbol | ganador · run line · total · total por equipo |
| Tenis | ganador · hándicap de juegos · hándicap de sets · total de juegos · ganador de set 1–5 |

**No mapeados a propósito:** hándicap asiático de 2 vías en fútbol, total de tarjetas del partido y portería a cero (Betway no los
ofrece), mercados de jugadores (Ivibet tampoco los mapea), cuartos/mitades de básquet y NFL (slugs sin ver) y hockey (no había
eventos NHL para verificar sus slugs). Una selección sin equivalente se omite; nunca se adivina.

## Pruebas

- `tests/unit/betway.test.ts` (23) y `tests/unit/book-kit.test.ts` (4) con fixtures reales recortados en `tests/fixtures/betway/`.
- En vivo (cuotas del 2026-10-08): Puebla–Club León más de 2.5 @ 1.85, ambos anotan sí @ 1.667, 1ª mitad más de 0.5 @ 1.3, marcador
  exacto 1-0 @ 10, HT/FT local/empate @ 12, 1X2+ambos visitante y sí @ 4.75; WNBA Liberty ML @ 1.625; MLB Guardians ML @ 1.87;
  tenis Cobolli ML @ 1.45; NFL Cowboys -8.5 @ 1.909.
- Los tests encontraron dos huecos reales antes de salir: el slug de total por equipo de básquet usa 5 guiones tras el nombre del
  equipo y los hándicaps de tenis llevan línea decimal (`1-5`).

```
npx tsx tools/betway-ticket.ts --home Puebla --away "Club León" --market total --side over --line 2.5 --league "Liga MX"
npx tsx tools/betway-ticket.ts --sport basketball --home "New York Liberty" --away "Atlanta Dream" --league wnba --market handicap --side home --line -3.5
npx tsx tools/betway-ticket.ts --home Puebla --away "Club León" --league "Liga MX" --market ht_ft --value "home/draw"
```

## Código

`src/books/betway/{client,convert,engine,markets}.ts` sobre `src/books/kit/{http,base-engine}.ts`. Registro: `BookId 'betway'` y
`QB_BOOKS=playdoit,ivibet,onexbet,betway`. API consumida por otros módulos (no renombrar): `BetwayEngine.prepareBet(bet,
{ dryRun: true })` y `betwayInfoOf(result)` → `{ ref:{ eventId, marketId, outcomeId, marketCName, odds }, url }`.

## Coordinación con el cupón en navegador

Otra sesión de Claude agrega, en archivos propios (`src/books/betway/slip.ts`, `src/cli/apostar.ts`, `src/cli/ticket-text.ts`,
`bin/bet.mjs`), el cupón con Playwright (clic en `button[data-outcomeid]`, que llama a `…/betfactory/api/generatebets`, "solo arma").
**Regla del usuario:** no tocar el cupón de Betway hasta identificar y bloquear el endpoint de colocación; su guard debe permitir
solo `generatebets` y tener una prueba que niegue cualquier ruta de colocación.

## Pendiente

- Hockey (verificar slugs con un evento NHL), periodos de básquet/NFL, tarjetas si Betway las publica.
- Usar `SportsRadarId` como clave de cruce con Ivibet.
- Plan B de acceso (navegador) si Cloudflare vuelve a desafiar a Node.

## En el bot de Telegram (2026-10-08)

Betway es una opción del menú "¿Dónde la quieres?". Al elegirla y poner el monto el bot (1) arma el cupón en una ventana de navegador
de tu Mac con `BetwaySlip` (solo selecciones, nunca apuesta; `QB_BETWAY_SLIP=0` lo desactiva), (2) escribe el monto en el cupón y
(3) manda el **ticket borrador** con el enlace al partido. Si el navegador no puede armarlo, el ticket se envía igual con un aviso.
Las selecciones que el bot armó se quitan si cambias de casa o dejas pasar el pick.
