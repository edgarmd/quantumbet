# Progreso · QuantumBet — Playdoit Automation Engine

Última actualización: 2026-09-24

Resumen de lo investigado, implementado y medido en este repositorio. El detalle está en
[`docs/00-indice.md`](docs/00-indice.md); el arranque y los comandos, en [`README.md`](README.md).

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

1. **Verificar con sesión iniciada** (no se hizo: el motor no introduce credenciales):
   `npm run login` → iniciar sesión manualmente → `npm run prepare-bet -- examples/bet-ligamx-moneyline.json --keep-open`.
   Revisar texto del botón final, saldo y aviso de cambio de cuota con una cuenta real.
2. **Integrar con el proyecto principal** (otra máquina): mapear la salida del parser de Telegram al
   `BetRequest` y llamar a `POST /v1/bets/prepare` (ver [`docs/diseno/05-integracion.md`](docs/diseno/05-integracion.md)).
3. Ampliar el diccionario de alias con los nombres que usen los tipsters reales
   (`npm run report` lista los `EVENT_NOT_FOUND`).
4. Ampliar el catálogo de mercados si los tips usan otros (props de jugadores, córners, tarjetas…).
5. Para confirmar manualmente desde la ventana del motor, arrancar con `QB_BLOCK_PLACEMENT=0`
   (decisión explícita; por defecto está bloqueado).

> Riesgo: las casas de apuestas suelen prohibir herramientas automatizadas en sus términos. El motor
> mantiene la confirmación humana, pero el riesgo para la cuenta existe.
