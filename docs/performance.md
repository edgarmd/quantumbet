# Rendimiento

Métrica objetivo: **menor latencia posible + cero selecciones incorrectas.** Ninguna optimización salta
una validación: el cupón solo queda READY después de comprobar el estado real.

## Medido contra el sitio real (2026-09-25, sin sesión, colocación bloqueada)

`qb bench 10` y `qb bench 10 --parlay N`, página caliente, índice de ~630 eventos:

| Apuesta | Estándar p50 | Optimista p50 | Optimista p90 |
|---|---:|---:|---:|
| Single (ganador / total principal) | 169–191 ms | **86–105 ms** | 104–128 ms |
| Parlay 3 piernas | 229 ms | **147 ms** | 228 ms |
| Parlay 5 piernas | 187 ms | **105 ms** | 128 ms |

E2E (`npm run test:e2e`): parlay de 3 piernas READY en 132 ms; el panel muestra el momio combinado
(+1750) igual al producto calculado (18.5).

Desglose típico de un single optimista: resolución de evento 3 ms (índice en memoria), mercado <1 ms,
snapshot de precio ~85 ms (red, en paralelo con el cupón), `toggleSelections` ~28 ms, monto ~11 ms,
lectura/validación ~2 ms.

## Qué se optimizó y por qué

| Decisión | Efecto |
|---|---|
| **Un snapshot para todas las piernas** (`GetEventsByOdds` con N ids) | un parlay de 5 cuesta lo mismo en red que un single |
| **Resolución concurrente y fuera de la cola del cupón** | las piernas se resuelven a la vez; una apuesta que espera al cupón ya llega resuelta |
| **`toggleSelections([...])` en una sola llamada** | sin viajes por pierna al navegador |
| **Modo optimista** (añadir desde el índice ‖ snapshot fresco) | la red y el cupón se solapan; READY solo tras verificar |
| **Caché de detalles de evento** (3 s prematch / 1 s live) + deduplicación en vuelo | el detalle (~1 MB) no se pide dos veces por la misma apuesta |
| **Preflight con salud cacheada** | 0 ms en el camino crítico |
| **Verificación del LLM en paralelo** con el motor | se ahorra una llamada entera al modelo en el camino Telegram → READY |
| **Imágenes de Telegram en memoria**, copia a disco en segundo plano | sin E/S de disco antes del LLM |
| **Álbumes por debounce** (500 ms tras la última parte, tope 2.5 s) en vez de espera fija de 2.5 s | hasta 2 s menos por álbum |
| **Prompt caching** del sistema del intérprete | menos latencia y costo por tip |
| **Escrituras SQLite por lotes** (`setImmediate`) y memoria de cuotas encolada | 0 ms en el camino crítico |
| **Totales del panel de parlay**: espera acotada a 250 ms (p50 0 ms) | se lee el momio combinado sin espera fija |

## Descartado (medido o evaluado)

- **Resolver por la UI** (buscar, navegar, click): ~3 s por selección. Solo queda como respaldo para singles.
- **Esperas fijas**: todas las esperas son condiciones con tope (`waitUntil`), nunca `sleep`.
- **Una segunda llamada al LLM en serie**: se mantiene disponible (`QB_VERIFY_MODE=sequential`), pero por
  defecto va en paralelo.

## Cuellos de botella que quedan

1. **La extracción del LLM** domina el tiempo Telegram → READY (segundos). Palanca: `QB_LLM_EFFORT`
   (`medium` por defecto) y el modelo (`ANTHROPIC_MODEL`); medir antes de cambiarlos.
2. **El snapshot de precio (~85 ms)** es red pura; ya va en paralelo con el cupón.
3. Piernas con **líneas alternativas o props** necesitan el detalle del evento (~140 ms, en paralelo entre piernas).

## Cómo medir

```bash
qb bench 10                 # singles
qb bench 10 --parlay 3      # parlays
qb report --days 7          # p50/p90 por etapa y por tipo de apuesta, desde logs/bets-*.jsonl
qb bet <id>                 # tiempos por etapa de una apuesta, incluido extracción/verificación del LLM
```
