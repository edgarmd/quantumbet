# 1xBet México (modo borrador) — 2026-10-07

Integración de 1xBet como tercera casa, **solo borrador**: resuelve un pick a evento, mercado y selección con
su cuota actual y un enlace a la página del partido. **No inicia sesión, no coloca y no agrega nada a ningún
cupón**; la apuesta la hace el usuario en 1xBet (igual que la colocación manual de Playdoit). Ver también
[Varias casas](casas-de-apuestas.md) y [Seguridad](casas-de-apuestas.md#5-seguridad-por-casa-no-negociable).

## Corrección a la premisa inicial: sí hay página web

Se pidió resolverlo con el emulador de iOS "porque no tiene página web". En la práctica **`1xbet.com` redirige a
`https://1-x.mx` (versión de México) y sirve el sitio completo** desde esta máquina. Además:

- El Simulador de iOS **no puede instalar apps de la App Store** (son binarios de dispositivo), así que el
  emulador de iOS no era viable para la app real.
- No hizo falta ningún emulador ni captura de tráfico de la app: la web usa una API JSON pública y sin sesión,
  descubierta observando las peticiones de la propia página con Playwright (solo lectura, sin login).

## La API (`https://1-x.mx/service-api/main-line-feed/v3`)

| Endpoint | Para qué |
|---|---|
| `leftMenuSports` | menú de deportes/ligas (solo expande las ligas del deporte cuyas columnas se pasan en `selectedMs`) |
| `games1x2` | hasta **50** eventos por petición (sin paginación); `selectedMs` = `<columna>.<deporte>[.<liga>]`, columnas 1..10 |
| `gameEvents` | **todos** los mercados de un evento (`gameId` = `id` del listado) |
| `topChamps`, `topgames1x2`, `expressDay` | destacados (no usados) |

Reglas aprendidas (todas verificadas con datos reales):

1. **Los parámetros deben ir en orden alfabético** (`cfView, count, fcountry, gr, grMode, lng, ref, selectedMs`).
   El mismo query en otro orden responde `400 InvalidQueryParametersException`. `query()` los ordena.
2. `count` máximo 50; con más responde 400 y no hay parámetro de paginación conocido → se rastrea **liga por liga**.
3. Constantes del sitio para México: `fcountry=120`, `gr=669`, `ref=235`, `lng=mx`.
4. Ids de deporte: fútbol 1, básquet 3, tenis 4, béisbol 5 (hockey 2 existe pero no se soporta, ver abajo).
5. La URL de un partido se resuelve por id: `/mx/line/<deporte>/<ligaId>-<slug>/<id>-<slug>`.
6. **Hay que ser amable con el sitio.** Un primer intento con 6 peticiones en paralelo sobre ~355 ligas hizo que
   el sitio dejara de responder desde esta IP durante unos minutos (se recuperó solo). Ahora: concurrencia 3,
   150 ms de pausa por petición, rastreo completo cada 3 h y refrescos ligeros (solo ligas con partidos en las
   próximas 72 h) cada 20 min, más un filtro opcional de ligas.

## Mercados soportados (grupo + tipo del feed → catálogo del motor)

| Deporte | Mercados |
|---|---|
| Fútbol | 1X2 (G1 T1/T2/T3 → 1), doble oportunidad (G8 T4/T5/T6 → 10), ambos anotan (G19 T180/T181 → 29), total (G17 → 18), hándicap asiático (G2 → 16), total por equipo (G15/G62 → 19/20) |
| Básquet | ganador incl. prórroga (G101 T401/T402 → 219), total (225), hándicap (223), total por equipo (227/228) |
| Tenis | ganador (G1 → 186), total de juegos (189), hándicap de juegos (187) |
| Béisbol | ganador (G1 → 251), total (258), run line (256), total por equipo (260/261) |

Todo lo demás (jugadores, periodos, córners…) **no se ofrece** y se reporta como no disponible, nunca se adivina.
Hockey no se soporta a propósito: su ganador de 1xBet es de tiempo regular y mezclarlo con "incl. prórroga"
daría mercados equivocados.

La tabla se validó con matemática de cuotas: la doble oportunidad es exactamente el precio implícito del 1X2
(1.52 contra 1/(1/2.877+1/3.24)=1.524), "más de" sube con la línea, y T7/T8 (hándicap local/visitante) se
emparejan con líneas opuestas. **No se pudo leer el nombre de los mercados desde el feed ni desde el DOM**, así
que los nombres que muestra el borrador salen de esta tabla; el enlace al partido permite cotejarlos en la web.
Pendiente de validar contra la web: básquet (G101), tenis y béisbol.

## Código

- `src/books/onexbet/feed.ts` — cliente (solo GET), consulta ordenada, rastreo amable por ligas, enlace al partido.
- `src/books/onexbet/convert.ts` — convierte al formato que ya leen `EventResolver`/`MarketResolver` (mismo
  patrón que Ivibet): una sola lógica de emparejamiento para todas las casas.
- `src/books/onexbet/engine.ts` — `OneXBetEngine` (`BookEngine`): índice por deporte, `prepareBet(…, { dryRun: true })`;
  sin `dryRun` falla explícitamente ("modo borrador").
- Registro: `BookId` `'onexbet'`, `QB_BOOKS=playdoit,ivibet,onexbet` (entra en la comparación de cuotas de Telegram).
  **Todavía no es una opción del menú "¿Dónde la quieres?"** (`src/app/decision.ts` solo conoce Playdoit/Ivibet).
- `tools/onexbet-ticket.ts` — búsqueda de ticket en vivo.
- Tests: `tests/unit/onexbet.test.ts` (14) con fixtures reales recortados en `tests/fixtures/onexbet/`.

## Búsqueda de ticket en vivo

```
npx tsx tools/onexbet-ticket.ts --home Puebla --away Leon --market total --side over --line 2.5 --league "Liga MX"
npx tsx tools/onexbet-ticket.ts --home Puebla --away Leon --market btts --side yes --league "Liga MX"
npx tsx tools/onexbet-ticket.ts --sport basketball --home "Indiana Pacers" --away "Minnesota Timberwolves" --market moneyline --side home --league NBA
```

Sin `--league` indexa todo el deporte (fútbol: unos minutos la primera vez). Resultado de la prueba del
2026-10-07 (cuotas al momento de la prueba, coinciden con la API del sitio): Puebla–León más de 2.5 @ 1.86 (-116),
ambos anotan sí @ 1.66, Puebla o empate @ 1.52, Puebla -1.5 @ 5.55, León gana @ 2.36; Indiana Pacers ML @ 2.15;
Muchova ML @ 1.382.

## Pendiente

- Colocación/cupón real: no se implementa (borrador por decisión). Si algún día se quiere, hay que identificar
  el endpoint de cupón con sesión y bloquearlo en el motor como se hizo con Playdoit.
- Opción "1xBet" en el flujo de decisión de Telegram.
- Validar nombres de mercados de básquet/tenis/béisbol contra la web y agregar más mercados (periodos, jugadores).
- Cuenta/KYC, legalidad y términos de 1xBet México: decisión del usuario; el código no usa cuenta.
