# 06 · Rendimiento: mediciones y conclusiones

Mediciones desde esta máquina (México, red doméstica), Node 22 `fetch` con keep-alive, Chromium con
ventana. Scripts reproducibles en `tools/research/` (`bench.mjs`, `flow2.mjs`, `ui_path.mjs`, `turbo.mjs`).

## Latencia de la API pública (n = 15, keep-alive)

| Endpoint | p50 | p90 | min | max | Tamaño |
|---|---:|---:|---:|---:|---:|
| SearchEvents | 145 ms | 285 ms | 129 | 342 | 4.7 KB |
| GetEventsByChamp (1 liga) | 91 ms | 109 ms | 81 | 150 | 25 KB |
| GetUpcoming (10) | 94 ms | 119 ms | 80 | 174 | 28 KB |
| GetEventDetails (completo) | 137 ms | 210 ms | 126 | 220 | 1.1 MB |
| GetEventsByOdds (1) | 94 ms | 101 ms | 79 | 116 | 1.2 KB |
| GetOddsStates (1) | 93 ms | 103 ms | 86 | 105 | 0.2 KB |
| GetSportMenu | 56 ms | 59 ms | 51 | 117 | 103 KB |
| GetLivenow (50) | 96 ms | 112 ms | 81 | 187 | 78 KB |

Primera petición en frío (DNS + TLS): +150–450 ms → **mantener conexiones calientes** (keep-alive y un
ping periódico) es parte del diseño.

## Camino UI vs. camino API/SDK

| Camino | Pasos | Tiempo medido |
|---|---|---:|
| **A. UI pura** (home caliente) | escribir búsqueda (debounce 500 ms) → resultado → navegar a evento → esperar render → click cuota → cupón | **~3 045 ms** |
| UI con deep-link al evento (sin búsqueda) | hash → render mercados (~850 ms) → click cuota | ~900–1 000 ms |
| **API + `set({oddIds})`** | SearchEvents (145) + listado liga (91) + `set` (31–222) | ~270–460 ms |
| **Índice local + `set({oddIds})`** | resolución local (<5) + `set` (31–222) | ~40–230 ms |
| **Índice local + snapshot `GetEventsByOdds` + `toggleSelections`** | resolución local (<5) + snapshot fresco (94) + toggle (5) | **~100–110 ms** |
| Índice local (datos < 3 s) + `toggleSelections` | resolución local + toggle | **~10 ms** |

**Mejora: 7× a 300× frente a la UI**, según la frescura de datos exigida.

## Dónde se va el tiempo en la UI (y por qué evitarla)

| Fuente de espera | Coste | ¿Evitable? |
|---|---:|---|
| Carga en frío de la página | 3–4 s | Sí: página persistente caliente |
| Debounce del buscador | 500 ms | Sí: `SearchEvents` directo o índice local |
| Render del evento (1.1 MB de mercados, skeletons) | ~850 ms | Sí: no navegar; resolver por API |
| Selección de línea por slider/tabs | variable, frágil | Sí: la línea es un `oddId` distinto |
| Actionability de Playwright (scroll, estabilidad) | 100–900 ms por click | Sí: `evaluate` directo al SDK |
| Polling de cuotas del widget | 2.5–60 s | No aplica: leemos directo |

## Presupuesto de latencia objetivo (página caliente, sesión válida)

```text
APUESTA RECIBIDA (bet normalizada)                       t = 0
  validar esquema                                          < 1 ms
  EVENT RESOLVER (índice local en memoria)                 1–5 ms      [fallback SearchEvents ~150 ms]
  MARKET/SELECTION RESOLVER (mercados del índice)          < 1 ms      [fallback GetEventDetails ~140 ms]
  SNAPSHOT FRESCO (GetEventsByOdds)  ‖  VACIAR CUPÓN        ~95 ms      (en paralelo)
  VALIDAR precio/estado/línea vs. tip                       < 1 ms
  AÑADIR (toggleSelections)                                 ~5 ms       [fallback set({oddIds}) ~40–220 ms]
  MONTO (set betSlipStake)                                  < 5 ms
  EXPANDIR CUPÓN (element.click)                            ~10–50 ms
  VALIDAR CUPÓN (localStorage + DOM)                        5–20 ms
APUESTA LISTA                                             ≈ 120–180 ms típico (mercado principal)
                                                          ≈ 260–330 ms (mercado no principal)
```

## Optimizaciones de entorno recomendadas

1. **Página persistente** en `https://www.playdoit.mx/` con el SDK cargado (nunca recargar en el camino crítico).
2. **Perfil persistente** (`launchPersistentContext`) → sesión, caché HTTP (bundles del SDK con max-age
   1 h, config 60 s) y `localStorage` sobreviven reinicios.
3. **Índice de eventos en memoria** refrescado en segundo plano (ligas configuradas cada 60 s; en vivo cada 5–10 s),
   con peticiones en paralelo (≈100–200 ms por liga).
4. **Conexiones calientes**: keep-alive en Node + ping periódico a la API.
5. **`resumeActivity()` periódico** para que el SDK no se pause por inactividad (2 700 s).
6. **Bloqueo opcional de terceros** en el contexto de automatización (GTM, Optimove, Frosmo, Branch,
   Fanplayr, Freshchat, Sentry): reduce CPU y ruido. No afecta al sportsbook. Configurable.
7. **Un solo `page.evaluate` por fase** (añadir + monto + validación en el mismo round-trip CDP).
8. **Cachear `oddId` resueltos** por (evento, mercado, línea, lado) mientras el evento esté abierto.
9. **Paralelización segura**: resolución y lecturas de API pueden ir en paralelo; las mutaciones del cupón
   deben serializarse (una apuesta a la vez por cupón → cola FIFO).

## Riesgos de rendimiento identificados

- `GetEventDetails` pesa ~1.1 MB: solo pedirlo cuando el mercado no esté en el índice.
- Búsqueda con términos comunes devuelve e-sports; filtrar por deporte antes de puntuar.
- `GetEventsByChamp` solo respeta la primera liga: N ligas = N peticiones (paralelas).
- Primera petición tras inactividad paga TLS (+150–450 ms).
- Cloudflare podría endurecer reglas con mucho tráfico automatizado: mantener el refresco del índice en
  frecuencias similares a las del propio widget (≥ 5 s live, ≥ 30–60 s prematch).

## Resultados medidos del motor implementado (sitio real)

Benchmark `npm run bench -- 10` (2026-09-24, sin sesión, colocación bloqueada, página caliente, índice
de 7 ligas; 20 preparaciones por modo alternando ganador y total en 5 eventos reales de fútbol):

| Modo | READY | p50 | p90 | min | máx |
|---|---:|---:|---:|---:|---:|
| Estándar (snapshot → añadir) | 20/20 | 169 ms | 190 ms | 140 ms | 200 ms |
| **Optimista** (añadir ‖ snapshot; READY tras verificar) — **por defecto** | 20/20 | **95 ms** | 148 ms | 80 ms | 181 ms |

Desglose por etapa (p50, ambos modos): `resolveEvent` 3 ms · `resolveMarket` <1 ms · `snapshot` 91 ms ·
`betslip.add.toggle` 26 ms · `betslip.stake` 9 ms · `betslip.read` 3–4 ms · round-trip CDP 6–15 ms ·
`betslip.validate` <1 ms.

Otras mediciones e2e (`npm run test:e2e`):

| Caso | Resultado |
|---|---|
| Hándicap NCAAF por `set({oddIds})` (sin vía rápida) | READY en ~190–290 ms (add 120–140 ms) |
| Evento inexistente (índice + búsqueda fallback) | `EVENT_NOT_FOUND` en ~180–350 ms |
| Arranque: índice (7 ligas, ~700 eventos) | 0.75–1.6 s (en paralelo con el navegador) |
| Arranque: navegador hasta sportsbook listo | 1.6–1.9 s (+12 s y recarga si el shell no monta) |
| Pre-calentamiento del cupón | ~1.1 s (una vez; ahorra ~900 ms a la primera apuesta) |
| Frontera HTTP (`POST /v1/bets/prepare`) | READY en 164 ms extremo a extremo |

Comparado con el camino UI (~3 045 ms), el motor es **~18× (estándar) a ~32× (optimista) más rápido**.
El coste restante está dominado por una única llamada de red (snapshot de precio, ~90 ms), que es la
garantía de frescura; eliminarla exigiría confiar en datos del índice de hasta 60 s de antigüedad.
