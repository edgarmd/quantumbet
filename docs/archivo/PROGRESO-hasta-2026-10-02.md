# Progreso · QuantumBet

Última actualización: 2026-10-01

## Ivibet en el motor (F1) + bot de confirmación remota por Telegram (Fase 2) — 2026-10-01 noche

**Estado del bot de Telegram: Fase 2 completa (comparar casas, elegir monto, vencer/regenerar,
revalidar precio y pausa) · Fase 3 (el clic real de colocación) NO activada — ver más abajo por qué.**

Plan completo en el archivo de plan aprobado esa noche; resumen de lo construido:

**Ivibet, F1 (`dryRun`, sin cupón real)** — `src/books/ivibet/*`, detalle técnico en
`docs/casas-de-apuestas.md` §1.3. Confirmado en vivo con la cuenta real (Alcaraz vs Michelsen): moneyline
y total resuelven exacto contra lo visto manualmente, cupón nunca tocado. Falta: handicap sin confirmar
en vivo (catálogo sí, outcome/specifiers no), lectura de saldo real, F3 (cupón real) — ver abajo.

**Bot de confirmación remota (Fase 2)** — `src/approve/*` + `src/markets/safer-line.ts` +
`src/store/tickets.ts` (migración #2) + cambios aditivos en `Notifier`/`BotApiNotifier`
(`send` devuelve `message_id`, `edit()`, `onText()`) + `/remoto on|off` en `Orchestrator`. Construye
exactamente lo que pediste la noche anterior:

- Título del tipster exacto en cada ticket (`leg.raw.*`, nunca solo la descripción canónica).
- Línea más segura (`src/markets/safer-line.ts`) cuando la línea exacta no está — nunca sustituye por una
  que dé menos margen, y lo avisa explícitamente en el ticket.
- Montos por botón 20/30/40/50/60/80 + "Otro monto" (texto libre).
- Vencimiento + botón "🔄 Regenerar" que vuelve a resolver fresco en cualquier momento después.
- Saldo real por casa mostrado siempre (o "no disponible aún", nunca el `BANKROLL_FALLBACK` de config).
- `/pausar` y la revalidación de precio (`pricePolicy`) cortan la ejecución antes del clic, siempre.
- Enchufado en `Orchestrator`/`system.ts`: con `/remoto on`, todo pick pasa por el ticket en vez de
  auto-preparar; con `/remoto off` (default), cero cambio de comportamiento.
- 404 tests pasan (`npm test` con Node ≥22 — ver nota abajo), incluida la integración real con
  `Orchestrator` (`tests/unit/orchestrator.test.ts`, describe "Orchestrator + /remoto").

**Deliberadamente NO hecho esta noche — Fase 3 (el clic real)**: ni Playdoit ni Ivibet tienen su endpoint
exacto de colocación identificado (`SafetyGuard` de Playdoit bloquea todo el host del gateway, nunca se
afinó a un endpoint específico; en Ivibet quedó pendiente). `BookExecutor.confirmPlacement()`
(`src/approve/adapter.ts`) lanza explícitamente "Fase 3 no activada" para cualquier casa — el ticket llega
hasta `EXECUTING`, lo intenta, y falla con ese mensaje + botón Regenerar, que es la misma ruta que seguiría
un rechazo real por cambio de cuota. Esto fue una decisión deliberada (no una limitación de tiempo):
identificar un endpoint de colocación con la cuenta real es trabajo que debería hacerse con el usuario
presente, no solo de madrugada. Pendiente explícito para la próxima sesión.

**Pendientes explícitos para seguir**:
1. Identificar el endpoint de colocación de Playdoit (más maduro, menor riesgo) y luego el de Ivibet, con
   el usuario presente — recién ahí se activa Fase 3 (`src/approve/executor.ts` del plan original, todavía
   no escrito: `permitExactPlacement`/`assertSafePlacementTarget` en `SafetyGuard`, `placeFinal` en
   `BetslipDriver`).
2. Lectura de saldo real: ni Playdoit ni Ivibet la tienen todavía (`BookQuote.balance` queda `undefined`
   a propósito, nunca inventado).
3. Confirmar en vivo el hándicap de Ivibet (outcomeId/specifiers) cuando algún partido lo ofrezca.
4. `combine.ts` (combinar una pierna de parlay con la de otro tipster cuando no resuelve en ninguna casa)
   no se construyó esta noche — es la única pieza del plan original que falta por completo.
5. Betway: sesión no confirmada (pendiente desde antes, misma sesión del 2026-10-01) — ni con la llamada
   de hidratación de sesión permitida la página mostró logueo; menor prioridad por no tener saldo todavía.
   Confirmar manualmente en Brave antes de reintentar.
6. **Nota de entorno**: este repo requiere Node ≥22 (`node:sqlite`). El `node`/`npx` por defecto en esta
   máquina resuelve a v20 (sin `node:sqlite`) — usar `nvm use 22` (hay v22.23.3 instalada) antes de
   `npm test`/`npm run serve`, o los tests de Store fallan con "No such built-in module: node:sqlite" (no
   es un bug de este trabajo, es el entorno).

## Canales por carpeta de Telegram + primera apuesta real preparada (2026-10-01)

- **Regla no negociable del usuario**: nunca aceptar bonos/promociones de ninguna casa, en ninguna
  circunstancia; siempre jugar con saldo en efectivo. Documentado en `docs/casas-de-apuestas.md` §5.1.
- **Canales = carpeta de Telegram "Principal ⭐"** (id=2, verificado con `messages.GetDialogFilters` vía
  la sesión de `orchestrator/`, solo lectura): 14 canales. `orchestrator/.env` `TG_CHANNELS` actualizado a
  exactamente esos 14 ids (antes tenía 5 enlaces de invitación viejos, sin relación con la carpeta). El
  sistema TS (`qb`) todavía no tiene sesión propia en esta máquina (`qb telegram login` pendiente, requiere
  código que solo el usuario puede leer) — hasta entonces, la lista de "Principal ⭐" vive solo en
  `TG_CHANNELS` del lado Python.
- **Hallazgo de seguridad en `orchestrator/.env` — resuelto**: tenía `AUTO_EXECUTE=true` con
  `MIN_CONFIDENCE_AUTO=0.9` (colocaría apuestas de alta confianza sin clic humano). El usuario confirmó
  apagarlo; ya quedó en `AUTO_EXECUTE=false`.
- **Ivibet y Betway: perfil real de Brave, no un perfil nuevo de Playwright** — un perfil Playwright en
  blanco dispara la verificación anti-bot de Cloudflare (se quedó atascado en Betway). El usuario ya tenía
  las 3 casas logueadas en su Brave real; la automatización ahora abre ese mismo perfil
  (`chromium.launchPersistentContext` + `executablePath` de Brave), lo que exige que el usuario cierre
  Brave del todo (Cmd+Q) mientras se usa. Detalle en `docs/casas-de-apuestas.md` §1.2.
  **Superado para las cuotas (2026-10-01, tarde):** Ivibet se lee por REST sin navegador (§1.4); el perfil
  de Brave solo hará falta para el cupón real (F3).
- **Ivibet: simple + parlay practicados con cuenta real, cero colocaciones** — con guardia de red
  deny-by-default (solo se permitió `coupon/add` tras identificarlo), se agregó un simple (Alcaraz ML
  @1.15) y un parlay de 3 piernas (cuota combinada 20.29, verificada contra el producto de cuotas); cupón
  vaciado y confirmado vacío al final. Detalle, incluyendo lo que quedó pendiente (el endpoint de
  colocación final no se llegó a capturar), en `docs/casas-de-apuestas.md` §1.1.
- **Betway: sesión no confirmada todavía** — incluso permitiendo la llamada de hidratación de sesión
  (`Account/v3/LoginFromCookie`, no mueve dinero), la página siguió mostrando "Iniciar sesión". Sin
  saldo y de menor prioridad hoy; antes de reintentar, confirmar manualmente en Brave que la sesión de
  Betway sigue activa.
- **Primera apuesta real preparada (práctica, no colocada)**: tip de "Rey Analista" (Alcaraz vs
  Michelsen, hándicap de juegos) leído en vivo de Telegram. El texto no traía la línea exacta — venía en
  la imagen adjunta (+5.5 @ 1.60, de otra casa); ese mensaje también traía un enlace de "bono x4" que se
  ignoró por completo. Playdoit solo ofrece +4.5 @ 1.90 para ese partido (línea distinta a la del
  tipster) — se preparó igual en el cupón real ($100, confirmado con sesión logueada, captura de pantalla
  verificada: "Apuesta total $100.00 / Ganancia Total $190.00"), pero el usuario la canceló él mismo
  porque la línea no era exactamente la misma que la del tip original. Cero clics de colocación por el
  sistema; el motor nunca tocó "Realizar apuesta". Hallazgo menor: el JSON que imprime `engine.prepare()`
  trajo un `betslip.totals` obsoleto ($20/$420) que no coincidía con la captura real de la página —
  revisar la lectura de `totals` en `src/engine/engine.ts`/`src/betslip` (posible condición de carrera
  justo después de fijar el stake).

## 2026-10-02 · Cupón de Ivibet, menú de apuestas, verificación de resultados, 2FA

- **Cupón automático de Ivibet** (prepara, no apuesta): login una vez en un perfil dedicado de Brave
  (`npx tsx tools/ivibet-session.ts`, `.profile-ivibet` fuera de git); `src/books/ivibet/slip.ts` mete la
  selección en el cupón REAL vía `POST /api/v2/coupon/add` desde la página logueada (el token no sale del
  navegador). Se ve en la app del celular. Guardia deny-by-default: solo `coupon/add`/`coupon/del`.
  Probado en vivo (agregar/leer/quitar).
- **Menú `apuestas`**: Apuestas del día (se pueden / ya no), Listado del mes, Historial completo. Formato:
  título · canal (encabezado) · cuota · resultado · estado (apostada por el bot / no), agrupado por canal.
  Emojis solo los del canal + ✅/❌.
- **Verificación de resultados** por web (Claude + web_search), en lote, cada hora y con `/verificar`:
  settlea las apuestas terminadas que el bot no apostó. Verificado en vivo.
- **Tarjeta de decisión**: montos 20–120 sin "sugerido", sin ids en los mensajes, botones Otro monto /
  Apostar, Regenerar al expirar, aviso si Playdoit no tiene sesión.
- **2FA para "Apostar"** (TOTP/Google Authenticator, `qb 2fa setup`) + seguro anti-doble-toque
  (idempotente: muchos taps o mala señal nunca colocan doble).

### Pendiente — colocación real de Playdoit (el único paso que gasta dinero)

El botón "Apostar" ya pide el 2FA y es idempotente, pero la colocación real está **inyectada y APAGADA**
(`DecisionDeps.placeBet` ausente): sin ella, Apostar verifica el 2FA y avisa que el clic final queda
pendiente. Falta, con el usuario presente y con un monto mínimo la primera vez: (1) identificar la
petición exacta de colocación de Playdoit y permitir SOLO esa (una vez) en `SafetyGuard`; (2) implementar
el clic único en `page-helper`/driver; (3) inyectar `placeBet` que llama a `bets.setPlaced`. Ivibet: su
colocación final queda igual, pendiente del mismo trabajo.

## 2026-10-01 (tarde) · 24/7, tarjeta de decisión, lectura periódica

- **Bug crítico corregido — la escucha en vivo no recibía mensajes de canales**: 4 picks reales de MODO
  TRATO (12:14–12:15) nunca llegaron por push con el proceso corriendo. Ahora además de push hay
  **lectura periódica** de cada canal cada 20 s (`GetHistory(min_id)`, solo lectura, deduplicada).
- **Servicio 24/7** (`tools/service.sh install`, LaunchAgent con KeepAlive): arranca al iniciar sesión, se
  reinicia solo (probado: `kill -9` → de vuelta en ~3 s), evita el reposo por inactividad (caffeinate).
  Pantalla bloqueada sí; tapa cerrada sin monitor no (ver `docs/operacion-24-7.md`). Vigilante: alerta por
  el bot si la lectura de Telegram o el navegador de Playdoit se quedan rotos y "sigue activo" diario 9:00.
- **Tarjeta de decisión por pick**: comparación + `📢 Canal` + Playdoit / Ivibet / Ambas / Dejar pasar →
  se libera lo no elegido → monto (sugerido, fijos u otro) → cupón re-preparado con monto y cuota fresca.
  Probado por el usuario (Playdoit, $10). El clic final sigue siendo humano.
- `📢 Canal:` en todos los avisos de apuestas; picks recuperados tras un apagado (< 3 h) llegan como
  `🕒 Pick atrasado` con botones (nunca se preparan solos).
- **Caída corregida**: una cuota cerrada (0) en el timeout de preparación tumbaba el proceso.
- Alias `Holanda` ↔ `Países Bajos` (pick real de MK BETS no encontrado).

### Pendiente: cupón automático de Ivibet (requiere al usuario presente)

Confirmado: agregar = `POST /api/v2/coupon/add` `{outcomeId, eventId, marketId, specifiers, outcomeType,
eventType:0, madeFrom:1}` (los ids ya los guarda `convert.ts` en `ivibetRefs`). El cupón vive en el
servidor (`/api/v4/coupon/get`), así que lo preparado se vería en la app del celular. El código del sitio
tiene `betSlip.getCoupon / addValue / addMany / removeValue({eventId,eventType}) / clearCoupon`, pero sus
rutas de quitar/vaciar/monto y la de **colocación** solo se cargan con sesión. Plan:
1. Perfil de navegador dedicado para Ivibet (no el Brave personal) y `qb login` de Ivibet: el usuario inicia
   sesión una vez (tiene captcha).
2. Con guardia de red **deny-by-default** (solo GET + las rutas de cupón confirmadas), capturar en vivo las
   rutas de quitar/vaciar/monto; la de colocación queda bloqueada siempre.
3. Conectar a la tarjeta: "Ivibet" agrega al cupón real con el monto; "Playdoit" lo quita.

## 2026-10-01 · Primera corrida real en esta computadora

- **Intérprete arreglado**: los 21 picks del día fallaban con 400 de la API (enum anulable mal declarado y
  19 parámetros con unión, límite 16). Corregido y verificado contra la API real.
- **Comparación Playdoit vs Ivibet en el flujo normal**: tras cada pick (preparado o "Revisar") llega un
  segundo mensaje "⚖️ Comparación de cuotas" con el momio de cada casa, qué partido/selección encontró
  cada una y cuál conviene. El cupón preparado sigue siendo el de Playdoit; en Ivibet se mete a mano (F3).
- **Ivibet por REST, sin navegador** (reemplaza la lectura por DOM con el Brave real, que falló 3/3 en
  vivo): API pública con eventos y cuotas, mismos ids Sportradar que Playdoit, mismos resolvedores.
  Fútbol, básquet, tenis, béisbol. ~1.5 s por pick. Validado contra Playdoit: 266 comparaciones, mediana
  2.4%, ningún lado invertido. Ya **no hace falta cerrar Brave**. Detalle: `docs/casas-de-apuestas.md` §1.4.
- **`TG_FOLDER=Principal`**: los canales monitoreados siguen la carpeta de Telegram (al arrancar y cada
  5 min, sin reiniciar). Comandos `qb telegram folders` y `--carpeta`.
- Herramientas: `npx tsx tools/debug/compare-live.ts` (comparación en vivo) y
  `npx tsx tools/debug/ivibet-validate.ts [n]` (validación cruzada de mercados contra Playdoit).

## Varias casas y más canales (2026-09-30)

- **Casas**: Ivibet (plataforma propia, mercados en estándar Sportradar UOF) y Betway (plataforma propia,
  Next.js, mercados por slug) investigadas en solo lectura; diseño y plan F0–F5 en
  [`docs/casas-de-apuestas.md`](docs/casas-de-apuestas.md). Pendiente: decidir cómo se enruta cada pick (§6).
- **Canales de Telegram**: se añaden por **id numérico**, sin links de invitación (`qb telegram chats
  --buscar X`, `qb telegram enable <id> <id>…`; en Python `scripts/list_channels.py`). Corregido: `qb`
  descartaba en silencio los ids negativos (`-100…`) como si fueran opciones. Ver `docs/telegram.md` §15.

### Sin probar con la cuenta real de Telegram (continuar en la computadora que tiene la sesión)

Lo de canales por id está probado con tests y con el CLI sin sesión, pero **no con la cuenta real**: en esta
máquina no hay sesión de Telegram. Límites conocidos:

- Privado del que saliste y cuyo link caducó: no se puede leer (hace falta un link nuevo del admin).
- Público del que saliste: se lee el historial por `@usuario`, pero **no llega en vivo** (Telegram solo
  empuja mensajes de chats donde eres miembro; no hay sondeo).

Pasos en la otra computadora (`git pull` primero):

- **Si corre `orchestrator/` (Python, sesión Telethon `betbot_session.session`):**
  1. Detener el bot (comparten el `.session`; dos procesos a la vez dan "database is locked").
  2. `cd orchestrator && python scripts/list_channels.py` (o `… list_channels.py texto` para filtrar):
     comprobar que aparecen los 5 canales actuales y los nuevos, con su id.
  3. Pegar los ids en `TG_CHANNELS` del `.env`, arrancar el bot y revisar en el log
     `monitoreando canal '…' (id=…)` por cada uno, sin errores de resolución.
- **Si se usa el sistema TS (`qb`):** la sesión Telethon no sirve para GramJS; `qb telegram login` crea una
  sesión propia (dispositivo "QuantumBet (read-only)"). Luego `qb telegram chats --buscar X`,
  `qb telegram enable <id> <id>…`, `qb telegram test --chat <id> --no-llm` y `qb run`.
- Anotar aquí el resultado: ¿aparecieron todos los canales? ¿alguno falló al resolver o no llegó en vivo?

### Pendiente: probar el cupón en Ivibet y Betway (sin colocar nunca)

Hasta hoy **no** se ha metido ninguna selección en el cupón de Ivibet ni de Betway: solo se observaron
páginas, listas de eventos y catálogo de mercados (ver `docs/casas-de-apuestas.md`). No hay código de
esas casas todavía. Riesgos por los que no se hizo sin preparar:

1. **Apuesta rápida / "un clic"**: si está activa, tocar una cuota coloca la apuesta. Se revisa antes del
   primer clic.
2. **Endpoint de colocación desconocido**: en Playdoit se identificó y bloqueó antes de tocar el cupón;
   en Ivibet y Betway falta.
3. **Cuentas reales**: Ivibet tiene sesión con saldo y su cupón vive en el servidor
   (`/api/v4/coupon/get`), así que agregar una selección cambia estado de la cuenta (aunque no apueste).

Plan por casa (primero Ivibet, que ya tiene sesión; Betway requiere que el usuario inicie sesión):

1. Abrir la casa en un navegador controlado (Playwright, perfil persistente propio) con un guardia de red
   que **aborta** cualquier POST/PUT al API de apuestas que no sea de los ya vistos al agregar/quitar
   selecciones, y que rechaza clics en el botón final (textos "Apostar", "Realizar apuesta", etc.).
2. Revisar (sin cambiar) los ajustes de apuesta rápida; si están activos, el usuario los apaga a mano.
3. **Buscar** un evento y agregar un **simple**: registrar la petición de agregar, la cuota, cómo se ve
   el cupón y qué indica "listo"; vaciar el cupón.
4. **Parlay** de 2–3 piernas de eventos distintos: cuota combinada contra el producto de cuotas, y qué
   pasa al mezclar dos selecciones del mismo evento; vaciar el cupón.
5. Con el botón final a la vista, **identificar la petición de colocación** por el código/bundle y la
   red (sin pulsar), y añadirla a la lista bloqueada de la casa.
6. Guardar todo como fixtures (`tests/fixtures/<casa>/`) y documentar en `docs/casas-de-apuestas.md`
   (tabla §1, fila "Cupón").

Criterio de éxito: simple y parlay READY en cada casa con **0** peticiones de colocación, cupón vaciado al
terminar. Con eso se puede empezar F0/F1 del plan (`docs/casas-de-apuestas.md` §7).

## Fusión con el trabajo del 2026-09-29 (`orchestrator/`)

El 2026-09-29 se subió a GitHub, desde otra sesión que no tenía los commits locales del 2026-09-24/25,
una fusión distinta: betbot en **Python** como `orchestrator/` + `quantumbet_adapter.py` (llama a
`POST /v1/bets/prepare`) + `scripts/backfill_replay.py`. Ambas líneas se unieron el 2026-09-30 con un
merge (sin reescribir historia ni borrar nada). Estado de sus prioridades frente al sistema TypeScript:

| Prioridad del 2026-09-29 | Estado en `src/` (TypeScript) |
|---|---|
| P1 Integración Telegram → motor | ✅ H6: orquestador TS en el mismo proceso (sin HTTP) |
| P2 Parlays (el motor limpiaba el cupón) | ✅ H1: motor N piernas + cupón retenido, e2e parlay 3 piernas READY |
| P3 Draftea | ⏳ sin investigar; se trata como una casa más (ver `docs/casas-de-apuestas.md`) |
| Backfill contra tips reales | ✅ equivalente: `qb telegram test --since 2d` |

`orchestrator/` se conserva tal cual porque puede estar corriendo en otra máquina; retirarlo es decisión
del usuario (ver "Pendiente").

## Estado

| Hito | Estado |
|---|---|
| Plan de integración betbot + motor Playdoit (análisis, decisiones D1–D7) | ✅ |
| H0 Fundaciones: SQLite (`node:sqlite`, WAL, migraciones), configuración unificada, CLI | ✅ |
| H1 Modelo `Bet` v2 (single/parlay) + motor N piernas + validación de parlays + cupón retenido | ✅ |
| H2 Catálogo de mercados fútbol/tenis/básquet (P0+P1) validado con fixtures y feed en vivo | ✅ |
| H3 Normalización por niveles + alias (unknown/suggested/validated/rejected) | ✅ |
| H4 Resolver de familias + selección exacta + reporte de disponibilidad + jugadores | ✅ |
| H5 Memoria de cuotas + eventos/equipos | ✅ |
| H6 Port de betbot: Telegram (GramJS), intérprete Claude, banca/riesgo, bot, orquestador | ✅ |
| H7 Explorador de fútbol con ranking transparente | ✅ |
| H8 Registro diario + CLI `qb` | ✅ |
| H9 Medición y optimización (bench de singles y parlays en el sitio real) | ✅ |
| H10 Integración en vivo, e2e de parlays, documentación, revisión independiente (14 hallazgos corregidos) | ✅ |
| Telegram solo-lectura: frontera de seguridad, clasificador, contexto, OCR local + triaje, estado incremental, patrones, práctica `qb telegram test`, 11 fixtures | ✅ |
| Lectura pasiva de los canales reales, análisis de historial/patrones/imágenes de los tipsters | ⏳ requiere `qb telegram login` del usuario |
| Verificación con sesión iniciada de Playdoit y con Anthropic reales | ⏳ requiere credenciales del usuario |
| Archivar `edgarmd/betbot` con README que apunte aquí | ⏳ requiere confirmación (acción en GitHub) |

## Resultados medidos (sitio real, 2026-09-25, sin sesión)

| Apuesta | Optimista p50 | p90 |
|---|---:|---:|
| Single | 86–105 ms | 104–128 ms |
| Parlay 3 | 147 ms | 228 ms |
| Parlay 5 | 105 ms | 128 ms |

E2E: parlay de 3 piernas READY en 132 ms con momio combinado verificado contra el panel; combinación del
mismo evento rechazada por la regla previa y por la red de seguridad contra el SDK real; 0 peticiones de colocación.

## Tests

| Suite | Cantidad |
|---|---:|
| Unitarios | 359 |
| Integración en vivo | 7 |
| E2E navegador real | 7 |

## Pendiente con credenciales

1. `qb login` e iniciar sesión en Playdoit; `qb prepare examples/… --keep-open` para revisar saldo, límites
   por combinada y el texto del botón final con cuenta real.
2. `qb telegram login`, bot de @BotFather (`TG_BOT_TOKEN`, `TG_ADMIN_CHAT_ID`), `ANTHROPIC_API_KEY`;
   reenviar a un canal de prueba un single, un parlay de 3 y una captura borrosa.
3. Revisar `qb aliases pending` tras los primeros días y aprobar las equivalencias correctas.
4. Decidir si se retira `orchestrator/` (Python, 2026-09-29): el sistema TS cubre sus funciones.
