# 04 · Observabilidad

## Traza por apuesta

Cada `prepare()` crea un `Trace` que registra etapas con reloj de alta resolución (`performance.now()`)
y las clasifica por tipo de tiempo:

| Categoría | Qué incluye |
|---|---|
| `network` | llamadas a la API de Altenar desde Node |
| `wait` | esperas de condición en la página (cupón actualizado, render) |
| `interaction` | `page.evaluate` que muta el cupón, clicks |
| `compute` | validación, resolución en memoria |

Salida en consola — **extracto real** (e2e contra playdoit.mx, 2026-09-24, modo estándar, sin sesión):

```text
[09:42:12.704] ▶ bet e2e-ml (soccer · moneyline · home · $10)
[09:42:12.704]   preflight                        0.1 ms
[09:42:12.711]   resolveEvent                     7.3 ms   [index] Beitar Haifa vs. FC Kababir (17797138) score=1.10
[09:42:12.712]   resolveMarket                    0.2 ms   [index] Resultado Final (Tiempo Regular) → Beitar Haifa odd=4544052164
[09:42:12.837]   snapshot                         125 ms   price 1.1429 (-699) status 0
[09:42:12.838]   priceCheck                       0.1 ms   current 1.143 (-699) (no tip price)
[09:42:12.877]   betslip.add.toggle                35 ms   [toggle]
[09:42:12.877]   betslip.stake                    0.4 ms
[09:42:12.877]   betslip.expand                   0.3 ms
[09:42:12.877]   betslip.read                     0.4 ms
[09:42:12.877]   betslip.roundtrip                3.3 ms
[09:42:12.879]   betslip.validate                 2.2 ms   OK
[09:42:12.880] ✔ READY e2e-ml total=177.6 ms (network 125.1 · wait 3.7 · interaction 35.2 · compute 11.5) e2e=178 ms fallbacks=0
[09:42:12.880] WARN   ⚠ NOT_LOGGED_IN: Playdoit session not active (betslip can be prepared, not placed)
```

Un fallo se ve así (etapa, código, mensaje y tiempos hasta el fallo):

```text
[09:36:27.668]   ✖ resolveEvent                     383 ms   no event matches Equipo Inexistente FC / Otro Club Ficticio (soccer)
[09:36:27.668] ✖ FAILED e2e-nf [EVENT_NOT_FOUND @ resolveEvent] no event matches … · total=383.8 ms (network 383.3 · wait 0 · interaction 0 · compute 0.1) fallbacks=0
```

`betslip.roundtrip` es el coste del round-trip CDP (Node ↔ página) no atribuible a pasos dentro de la página.
`e2e` = tiempo desde `receivedAt` (cuando el origen recibió el tip) hasta READY.

## Persistencia

- `logs/bets-YYYY-MM-DD.jsonl`: un registro por apuesta con `PrepareResult` completo (incluye etapas,
  desglose, reintentos, fallbacks, error).
- `logs/engine-YYYY-MM-DD.log`: eventos del motor (arranque, salud, refrescos del índice con duración y
  nº de eventos, recargas, desafíos).
- Capturas en `logs/screens/` cuando falla una etapa del navegador.

## Métricas

`npm run report [-- --days 7]` calcula sobre los JSONL:

- total (p50/p90/p99/max), por etapa, por método de cupón (`toggle`/`set_odd_ids`/`ui`), por fuente
  (`index`/`search`/`details`);
- tasa de éxito, errores por código, reintentos y fallbacks;
- latencia extremo a extremo si el origen envía `receivedAt`.

Esto permite optimizar con datos reales (p. ej. si `search` aparece a menudo → añadir ligas al índice;
si `set_odd_ids` sustituye a `toggle` → revisar cambios del SDK).
