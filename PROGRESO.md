# Progreso · QuantumBet — Playdoit Automation Engine

Última actualización: 2026-09-29

Resumen de lo investigado, implementado y medido en este repositorio. El detalle está en
[`docs/00-indice.md`](docs/00-indice.md); el arranque y los comandos, en [`README.md`](README.md).

---

## Priorización (2026-09-29) — comparación con betbot y fusión de repos

Se comparó este repo con [`betbot`](https://github.com/edgarmd/betbot) (el proyecto de monitoreo de
Telegram + interpretación + banca, hasta ahora el "proyecto principal"). Conclusión: **quantumbet pasa
a ser el repo principal** y absorbe a betbot como subcarpeta `orchestrator/` (ver commit de fusión). Razones:

1. betbot tiene un pipeline completo y en producción (24/7, visión con Claude, confirmación/auto-ejecución,
   staking, stop-loss, kill switch) pero su **fase 2 estaba bloqueada**: automatizar Playdoit/Draftea
   requería capturar selectores CSS a mano con sesión real, algo que su propio equipo consideró
   irresponsable de adivinar ("un selector equivocado puede seleccionar la apuesta incorrecta sin que
   nadie lo note"). Sin eso, `betbot/bookmakers/base.py` nunca pudo ejecutar una apuesta real.
2. quantumbet **resuelve exactamente ese bloqueo para Playdoit**: en vez de manejar el DOM, habla con el
   SDK público de Altenar (`window.altenarWSDK`) que Playdoit embebe — sin selectores, sin clics, p50 95 ms.
   Es la pieza que le faltaba a betbot para su fase 2, tal como ya apuntaba `docs/diseno/05-integracion.md`.
3. quantumbet es el repo más activo (commit 2026-09-24 vs. 2026-08-19 de betbot) y el que tiene la
   investigación más profunda y los tests más completos (91 unit + 3 integración + 4 e2e).

**Limitación conocida que esta fusión NO resuelve todavía:** el motor de quantumbet limpia el cupón en
cada `prepare()` (`clear: true` en `PlaydoitEngine.addToBetslip`) — hoy solo soporta **apuestas simples**
(un `BetRequest` = una selección). betbot sí modela parlays (`BetType.PARLAY`/`DOUBLE`, varias `Leg` en
un mismo cupón). Hasta que el motor soporte agregar selecciones sin limpiar las anteriores, los parlays
siguen sin automatizarse (misma limitación de antes: selectores manuales, sin tocar). Draftea tampoco
está cubierto por el SDK de Altenar (no se ha investigado si usa el mismo proveedor) — sigue bloqueado.

### Prioridad 1 — Integración con el orquestador de Telegram (antes "pendiente", ahora en curso)

- [x] Repos fusionados: `orchestrator/` (ex-betbot) dentro de este repo.
- [ ] Adaptador `orchestrator/betbot/bookmakers/quantumbet_adapter.py`: traduce `Leg` → `BetRequest`,
  llama a `POST /v1/bets/prepare`, solo para `bet_type == SINGLE` y `bookmaker == "playdoit"`.
- [ ] Prueba en vivo end-to-end (Telegram real → interpretación → quantumbet → cupón `READY` en
  playdoit.mx) **sin enviar la apuesta** (respeta el principio de "confirmación final siempre humana").
- [ ] Decidir, con el usuario, cómo se resuelve el clic final para apuestas de alta confianza que hoy
  calificarían para `AUTO_EXECUTE=true` en betbot: quantumbet nunca lo hace por diseño, así que ese
  último paso necesita una decisión explícita (¿confirmación humana siempre para Playdoit? ¿extender el
  motor con un modo de confirmación bajo `QB_BLOCK_PLACEMENT=0`?). No se ha tocado ese seguro.

### Prioridad 2 — Extender el motor a multi-selección (parlays)

Sin esto, todo tip que sea parlay/doble sigue el camino viejo (bloqueado, selectores manuales). Es el
mayor hueco de cobertura real hoy, porque los tipsters de Telegram no siempre postean apuestas simples.

### Prioridad 3 — Draftea

Sigue bloqueado igual que antes de esta comparación: requiere sesión real + selectores manuales, y no
se ha investigado si su sportsbook corre sobre el mismo SDK de Altenar (si sí, se resolvería igual que
Playdoit; si no, sigue siendo el camino largo).

### Prioridad 4 — lo que ya estaba pendiente en este repo (ver detalle abajo)

Verificar con sesión iniciada, ampliar alias/catálogo de mercados — se mantienen, bajan de prioridad
frente a la integración real porque sin ella nada de esto llega a producción.

---

## Estado general

| Fase | Estado |
|---|---|
| 1. Reconocimiento de Playdoit (arquitectura, navegación, DOM, selectores) | ✅ Hecho |
| 2. Funcionamiento interno (API, IDs, WebSockets, polling) | ✅ Hecho |
| 3. Rendimiento (mediciones de UI vs. API/SDK) | ✅ Hecho |
| 4. Arquitectura del automatizador | ✅ Hecho |
| 5. Modelo normalizado de apuesta (`BetRequest` v1) | ✅ Hecho |
| 6. Estrategias de búsqueda (A–E comparadas, elegida E) | ✅ Hecho |
| 7. Robustez (errores tipados, validación por etapa) | ✅ Hecho |
| 8. Observabilidad (traza por apuesta, métricas, benchmark) | ✅ Hecho |
| 9. Repositorio organizado e integrable | ✅ Hecho |
| 10. Tests (unitarios, integración en vivo, e2e contra el sitio real) | ✅ Hecho |
| Verificación con sesión iniciada | ⏳ Pendiente (requiere que el usuario inicie sesión) |
| Integración con el proyecto principal (Telegram) | ⏳ Pendiente (en la otra máquina) |

---

## Hallazgos clave de la investigación

1. **El sportsbook de Playdoit es Altenar** (SDK "WSDK", integración `playdoit2`) embebido en el shell
   React de Playdoit. El SDK expone una API JS pública (`window.altenarWSDK`) para cargar selecciones y
   monto en el cupón **sin navegar ni hacer clicks**.
2. **Los datos son públicos**: eventos, mercados y cuotas salen de una API JSON anónima
   (`sb2frontend-altenar2.biahosted.com`) que responde en ~90–140 ms. El evento, el mercado y la cuota
   se resuelven fuera del navegador.
3. **Cloudflare bloquea Chromium headless y `curl`** en `www.playdoit.mx` (403 "Acceso bloqueado").
   El motor usa un navegador **con ventana** y un perfil persistente. No se evade ninguna protección.
4. El sportsbook vive en un **Shadow DOM abierto**, sin `data-testid`; las clases llevan el nombre del
   componente (`OddLabel-sc-…`), usable como prefijo estable.
5. Las cuotas se actualizan **por polling** (no hay WebSocket de cuotas).
6. La búsqueda del sitio es **sensible a acentos** ("America" ≠ "América"), devuelve máximo 10
   resultados y se llena de **e-sports homónimos** → el motor usa un índice propio normalizado.
7. En deportes de EE.UU. `competitorIds` va en orden **[visitante, local]** ("Away @ Home"); el local
   se deriva de la cuota con `typeId 1`.
8. El cupón tiene dos representaciones (barra colapsada vs. panel abierto), la primera apertura carga
   el panel de forma diferida (~900 ms) y **hay otros widgets con su propio botón de apuesta** en la
   página → toda lectura se acota al contenedor del cupón.

---

## Qué está implementado

### Motor (`src/`)

| Módulo | Qué hace |
|---|---|
| `model/` | `BetRequest` v1 validado con zod (+ JSON Schema para otros lenguajes) y `PrepareResult` |
| `altenar/` | Cliente HTTP de la API pública (timeouts, reintentos, keep-alive), tipos, enums, conversión de cuotas americano↔decimal |
| `catalog/` | Normalización de nombres (acentos, tabuladores, abreviaturas de ciudad, femenil/Sub-21/reservas), alias, **índice de eventos en memoria** refrescado en segundo plano |
| `resolver/` | Resolvedor de eventos (puntuación, desambiguación, fallback a búsqueda), catálogo de mercados por deporte × tipo × periodo, resolvedor de mercado/selección/línea |
| `browser/` | Sesión persistente con ventana, helper inyectado en la página, driver Playwright, **SafetyGuard** |
| `betslip/` | Construcción de selecciones para el SDK, validador del cupón contra el estado real |
| `engine/` | Orquestación con cola FIFO, política de precio, errores tipados, cancelación en timeout |
| `observability/` | Traza por apuesta con tiempos por etapa (red / espera / interacción / cómputo), logs JSONL, métricas |
| `service/` | Servicio HTTP local: `POST /v1/bets/prepare`, `GET /v1/health`, `POST /v1/betslip/clear`, `GET /v1/metrics`, `GET /v1/schema` |
| `cli/` | `login`, `serve`, `prepare-bet`, `report` |

### Flujo de una apuesta

```text
BetRequest ─► EventResolver (índice local, ~3 ms; fallback SearchEvents)
          ─► MarketResolver (catálogo → oddId; fallback GetEventDetails para líneas alternativas)
          ─► snapshot de precio fresco (~90 ms) ‖ añadir al cupón (toggleSelections, ~26 ms)
          ─► monto ─► abrir panel ─► validar cupón ─► READY   (nunca se pulsa "Realizar apuesta")
```

Escalera de fallbacks para añadir al cupón: `toggleSelections` (0 red) → `set({ oddIds })` (API
pública del SDK) → click por ARIA en la UI. Cada escalón se valida contra `localStorage` del SDK.

### Deportes y mercados soportados

| Deporte | Mercados |
|---|---|
| Fútbol | ganador, 1X2, doble oportunidad, empate no acción, total, hándicap asiático, ambos marcan, total por equipo — partido completo, 1ª y 2ª mitad |
| NFL / NBA | ganador, hándicap, total, total por equipo — partido, 1ª mitad, cuartos |
| MLB | ganador, run line, total, total por equipo |
| NHL | ganador (incl. OT), puck line, total, total por equipo, 1X2 tiempo regular, 1er periodo |
| Tenis | ganador, hándicap de juegos, total de juegos — partido y 1er set |

### Seguridad

- El código nunca interactúa con el botón de colocación (y un guard lo impide en el fallback UI).
- Por defecto la ventana del motor **aborta todo no-GET al host de apuestas** y las rutas de colocación;
  Service Workers bloqueados para que nada esquive la interceptación.
- Si una preparación falla después de tocar el cupón, **se vacía** (nunca queda una selección no verificada).
- El motor no gestiona credenciales; el usuario inicia sesión con `npm run login`.

---

## Resultados medidos (sitio real, 2026-09-24, sin sesión)

Benchmark `npm run bench` (apuestas reales de fútbol, página caliente):

| Modo | Éxito | p50 | p90 |
|---|---|---:|---:|
| Estándar (verifica precio → añade) | 20/20 | 169 ms | 190 ms |
| **Optimista** (añade ‖ verifica; READY tras verificar) — por defecto | 20/20 | **95 ms** | 148 ms |
| Camino por UI (referencia) | — | ~3 045 ms | — |

Otros:

| Caso | Resultado |
|---|---|
| Hándicap NCAAF vía `set({oddIds})` | READY en ~180–290 ms |
| Evento inexistente | `EVENT_NOT_FOUND` en ~180–350 ms |
| Frontera HTTP extremo a extremo | READY en 164 ms |
| Arranque (índice ~700 eventos + navegador + pre-calentado del cupón) | ~4–5 s, fuera del camino crítico |
| Peticiones de colocación emitidas en todas las pruebas | **0** |

---

## Tests

| Suite | Cantidad | Estado | Cómo correrla |
|---|---:|---|---|
| Unitarios (offline, fixtures reales capturados) | 91 | ✅ | `npm test` |
| Integración (API pública en vivo, solo lectura) | 3 | ✅ | `npm run test:integration` |
| E2E (navegador real contra Playdoit, sin sesión) | 4 | ✅ | `npm run test:e2e` |

Cubren: resolución de evento, mercado y selección; adición al cupón; validación del cupón; detección de
errores; cambios de cuota; sesión expirada; evento inexistente; mercado inexistente; además de desafío
de Cloudflare, suspensiones, fallbacks, timeouts con cancelación y vaciado del cupón tras fallo.

---

## Revisión de código

Una revisión independiente encontró 11 problemas (4 podían reportar READY con la selección equivocada:
p. ej. "Los Angeles Dodgers" resolvía a "LA Angels", o un timeout podía pisar el cupón de la apuesta
siguiente). **Todos corregidos**, cada uno con test de regresión.

---

## Pendiente / próximos pasos

Ver "Priorización (2026-09-29)" arriba para el orden actual. Resumen actualizado:

1. **Integrar con el orquestador de Telegram, ahora `orchestrator/` en este mismo repo** — en curso,
   ver Prioridad 1 arriba (ver [`docs/diseno/05-integracion.md`](docs/diseno/05-integracion.md)).
2. **Verificar con sesión iniciada** (no se hizo: el motor no introduce credenciales):
   `npm run login` → iniciar sesión manualmente → `npm run prepare-bet -- examples/bet-ligamx-moneyline.json --keep-open`.
   Revisar texto del botón final, saldo y aviso de cambio de cuota con una cuenta real. Esto se hace
   como parte de la prueba en vivo de la Prioridad 1.
3. **Extender el motor a multi-selección (parlays)** — ver Prioridad 2 arriba. Nuevo, y es el mayor
   hueco de cobertura real detectado en la fusión con betbot.
4. Ampliar el diccionario de alias con los nombres que usen los tipsters reales
   (`npm run report` lista los `EVENT_NOT_FOUND`).
5. Ampliar el catálogo de mercados si los tips usan otros (props de jugadores, córners, tarjetas…).
6. Para confirmar manualmente desde la ventana del motor, arrancar con `QB_BLOCK_PLACEMENT=0`
   (decisión explícita; por defecto está bloqueado). Sigue sin resolver qué hace la automatización de
   Telegram con apuestas de alta confianza que antes calificaban para auto-ejecución en betbot.

> Riesgo: las casas de apuestas suelen prohibir herramientas automatizadas en sus términos. El motor
> mantiene la confirmación humana, pero el riesgo para la cuenta existe.
