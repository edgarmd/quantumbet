# PENDIENTE — resumen de sesión (2026-11-05 → 2026-11-06)

> **Importante:** todo esto se hizo en la Mac personal (la que está corriendo `com.quantumbet.run` ahora
> mismo). Si sigues desde otro equipo, ese equipo tiene su propio checkout: haz `git pull` ahí para traer
> los cambios de código, pero **el servicio y el `.env` de esta Mac no se mueven solos** — lo que está
> arreglado aquí (navegador, Playdoit, Novibet activado) solo aplica a esta máquina hasta que repitas los
> pasos de abajo en la otra. Ver `docs/FUNCIONAMIENTO.md §3/§6` para lo que SÍ hay que repetir a mano en
> cada equipo (sesión de Telegram, `data/2fa.secret`, `TG_BOT_TOKEN`/`TG_ADMIN_CHAT_ID`, login de Playdoit).

## 1. Qué se pidió ayer (2026-11-05) y sigue abierto

1. **Decisión de la línea segura** → ✅ resuelta (ver §3).
2. **Auditoría doble (64 picks, 4 casos malos sin documentar)** → el usuario decidió **no** intentar
   recuperarlos; se levanta una **5ª ronda** con mensajes nuevos cuando haya un lote listo para que dos
   revisores lo lean en pareja. **No se ha empezado** — nadie ha avisado que haya mensajes nuevos listos.
3. **Análisis de canales, en texto simple y práctico**, enfocado SOLO en picks gratuitas (nunca de pago/VIP
   por nombre, pero sí restringido a los canales que de verdad están en la carpeta de Telegram
   "Principal ⭐"): partido, pick, cuota, resultado real (ganada/perdida) por canal, en CSV o el formato más
   legible, guardado en una carpeta o accesible por comando. → **Parcialmente hecho, ver §6** (es el
   "analizador de picks por canal" que pediste hoy que detallara).
4. **Corroborar con `quantumbet-lab`** (repo hermano, solo simulación, aislado por `guardia.py`): tiene su
   propia verificación de resultados post-partido (Flashscore + otra fuente) que podría servir para
   contrastar. **No se ha tocado** — solo se leyó su README por encima.
5. **Monitoreo todo el mes (hasta 2026-11-30), cada 6 horas, avisando por el bot de Telegram**, para vigilar
   salud + gasto de Gemini + detectar si algo se está haciendo mal. **Sigue sin lograrse**: el skill
   `schedule` falló 3 veces seguidas con un error transitorio del clasificador del lado del servidor; se
   probó `CronCreate` pero sus jobs son solo de esta sesión y los recurrentes caducan a los 7 días máximo —
   no sirve para "todo el mes". **Pendiente de retomar con otro mecanismo** (quizá un cron real de macOS, o
   reintentar el skill `schedule` en frío).
6. **Presupuesto gratis de Gemini**: con `QB_LLM_PROVIDER=gemini-gratis` el gasto del mes sigue en
   `~0.00 de 150 MXN` (tope de seguridad, no un costo real — el tier gratis de Gemini no cobra). No hay
   indicio de que se vaya a acabar el mes; esto se confirmaría solo con el monitoreo del punto 5.

## 2. Qué se encontró y arregló ayer (2026-11-05), antes de la sesión de hoy

- **Proceso de `launchd` viejo (2+ días) usando el proveedor de LLM equivocado**: el `.env` ya decía
  `QB_LLM_PROVIDER=gemini-gratis`, pero el proceso corriendo era de ANTES de ese cambio y seguía cayendo al
  proveedor `anthropic` con saldo en $0 — esto dejó **~17 horas** de intentos fallidos de verificación de
  resultados (`[verify] lookup failed: ... credit balance too low`), uno por hora, sin que nadie se diera
  cuenta porque `qb status` igual decía "intérprete algo", solo que el algo equivocado. **Arreglado con
  `tools/service.sh restart`.** Lección ya guardada en memoria: tras tocar `.env` o hacer `git pull`,
  SIEMPRE reiniciar el servicio — no recarga nada solo.
- **`QB_BLOCK_PLACEMENT` duplicado en `.env`** (`=0` y `=1`; ganaba `=1` por ser la última, pero quedaba
  confuso) → se borró la línea vieja, confirmado con el usuario antes de tocarlo.
- **Navegador "no listo"** (el usuario sospechaba que había cerrado la pestaña sin querer) → reinicio del
  servicio lo recuperó. Este mismo síntoma **volvió a pasar hoy**, ver §4.
- **Canal "WISE BETS OCTOBER SUPER VIP"**: el usuario creía que no estaba en la carpeta "Principal" de
  Telegram, pero la sincronización en vivo (fuente autoritativa) lo seguía reactivando porque TODAVÍA estaba
  ahí de verdad. El usuario lo sacó físicamente de la carpeta en Telegram → **confirmado que ya no se
  monitorea** (los canales pasaron de 21 a 20, log `[telegram] carpeta "Principal": +0 −1`).
- **Proceso de Chrome/Brave colgado** bloqueando `qb picks verificar --desde ... --limit 500` (perfil
  desechable `.profile-novibet-scout`, no el navegador personal del usuario ni el del motor) → identificado
  y cerrado (`kill -15`) tras confirmar con el usuario. La re-ejecución de esa verificación quedó corriendo
  en segundo plano **~10 horas sin avanzar ni un solo pick** — ver §6, bug nuevo encontrado hoy.

## 3. Resuelto hoy: la línea segura (vecina) en totales

- **Pregunta de ayer** ("¿ofrecemos también la vecina de arriba, 7.5, marcada como más arriesgada, cuando
  falta la línea entera 7.0?"): el usuario dijo que no — `pickSaferLine`/`saferBet`
  (`src/markets/safer-line.ts`, `src/app/decision.ts`) ya solo ofrecen vecinas con **igual o más margen**
  (nunca menos), sin opción arriesgada. No hizo falta tocar código, ya era así.
- **Matiz que salió hoy**: el usuario señaló que "más de 7 córners" y "más de 7.5" son la MISMA apuesta
  cuando la casa (p. ej. Betway: solo tiene 7.5/8.5/9.5, nunca 7.0) jamás ofrece la línea entera — ahí no hay
  ningún "empate en 7" que se esté sacrificando, así que no es una vecina más arriesgada, es la apuesta
  exacta. Confirmado con el usuario y **ya implementado**: `integerEquivalent()` en `src/markets/safer-line.ts`
  detecta cuando el total pedido es un número entero y la casa SOLO maneja medias líneas para ese mercado
  (nunca una entera) → en ese caso se juega directo en la media línea, **sin marcar «≈» ni pedir
  confirmación**. Si la casa sí tiene alguna línea entera en ese mercado, se mantiene el trato de siempre
  (vecina más arriesgada nunca se sustituye sola). Pruebas nuevas en `tests/unit/safer-line.test.ts`
  (4 casos: exacto sobre, exacto bajo, no-exacto si existe la entera, no aplica si ya pediste la media).

## 4. Bugs encontrados y arreglados hoy (2026-11-06)

1. **Playdoit perdía picks que sí existían por un HTTP 403 que nunca se reintentaba.**
   `AltenarClient.request()` (`src/altenar/client.ts`) daba por perdido cualquier HTTP 4xx de una sola vez,
   sin reintentar — pero un 403 de `widget/GetEventDetails` (el feed que usa Playdoit) es casi siempre un
   bloqueo o límite pasajero, no un "esto no existe". **Confirmado con datos reales**: 6 de los 10 picks
   marcados como error el día de hoy fueron exactamente este mismo error, en mercados que sí estaban
   publicados (el caso que reportó el usuario: Sevilla vs Alavés, más de 7 córners en Playdoit).
   **Arreglo**: ahora los códigos 403/408/429 se reintentan igual que un error de red (dos reintentos con
   espera, igual que ya hacía con timeouts); solo un 400/404 real se da por perdido de una vez. Prueba nueva:
   `tests/unit/altenar-client.test.ts`.
2. **La tarjeta de Telegram no ofrecía "volver a buscar" cuando una casa fallaba así.** Antes, el botón
   «🔄 Regenerar» solo aparecía cuando la tarjeta completa expiraba (30 min) o cuando NINGUNA casa tenía
   precio. Ahora también aparece en la tarjeta normal de comparación (la que ya tiene botones de casa) en
   cuanto alguna casa falla con algo que pinta pasajero (`BookPrice.retryable`, `src/app/compare.ts` +
   `src/app/decision.ts`), sin esperar a que expire nada.
3. **Navegador de Playdoit se puso "no listo" varias veces seguidas** (confirmado con `qb status` y los
   logs: `sportsbook did not mount; reloading once`, con un 403 del lado de la propia página de Playdoit —
   distinto del bug #1, que es del feed). El único reintento automático que existe hoy (recargar una vez) a
   veces no basta y hay que reiniciar el servicio a mano para que el bot vuelva a responder rápido a los
   taps. **No se tocó el código de esto** — quedó anotado en `docs/pendiente.md` para, si se repite muy
   seguido, meterle más reintentos en `src/browser/session.ts`.
4. **`qb picks verificar` se queda colgado reintentando contra Novibet, sin avanzar ni un pick, durante
   horas.** El lector de SofaScore (`src/verify/sofascore-reader.ts`) reutiliza `NovibetSession` solo como
   mecanismo genérico para abrir un navegador con un perfil desechable, pero esa clase intenta primero
   navegar a `novibet.mx` como parte de su arranque normal — y esa navegación lleva horas dando timeout
   (45 s) una y otra vez sin que el proceso se rinda ni avance al verificado real en SofaScore. Se **detuvo
   el proceso colgado** (llevaba ~10 horas sin verificar ni un pick), pero el bug de fondo (por qué esa
   navegación a Novibet nunca contesta, y por qué `qb picks verificar` no debería depender para nada de
   Novibet) **no se arregló todavía** — es la causa de que el CSV de canales siga con casi todo en
   "⏳ sin resultado". Ver §6.
5. Confirmado que `.env` tenía un comentario sobre la clave vieja de Anthropic ya desactivada
   (`# ANTHROPIC_API_KEY=...`) — sin tocar, solo para que quede claro que no es el proveedor activo.

Todo lo anterior: typecheck limpio (`npx tsc --noEmit`), 796 pruebas unitarias pasando, servicio reiniciado
y confirmado sano (`Motor: activo`, `Navegador: listo`, `20 canales`) antes de seguir.

## 5. Por qué no aparecía Novibet (y qué se hizo)

`QB_BOOKS` en `.env` tenía `playdoit,ivibet,onexbet,betway` — **Novibet nunca estuvo en la lista**, por eso
no salía como opción en ninguna tarjeta (lo que viste como "1xBet en vez de Playdoit" era Playdoit fallando
por el bug #1 de arriba, no un tema de configuración). Era, en efecto, solo cuestión de agregarlo al
`.env`, así que ya quedó:

```
QB_BOOKS=playdoit,ivibet,onexbet,betway,novibet
```

**Ojo con esto** (por diseño, ya documentado, no es nuevo): Novibet se activa abriendo **su propia ventana
de Brave, usando tu perfil personal normal** (no uno aislado como Playdoit) — la primera vez que llegue un
pick que lo necesite vas a ver una ventana nueva abrirse sola. Es el comportamiento esperado (Cloudflare
exige un perfil con historial real), no un error. El servicio ya se reinició con este cambio aplicado.

## 6. El "analizador de picks por canal" — qué existe, qué falta

Lo que pediste ayer (lista limpia y confirmada por canal, SOLO picks gratuitas, con partido/pick/cuota/
resultado, para decidir qué canal conviene seguir gratis) **ya tiene herramientas hechas, pero el dato
todavía no está confiable al 100%:**

- `qb canales --csv --desde AAAA-MM-DD` → genera `salidas/canales-<fecha>.csv` (resumen por canal: récord,
  racha, stake típico) y `salidas/picks-<fecha>.csv` (detalle: Fecha, Canal, Pick, Cuota, Resultado real, Lo
  que dijo el canal, id) — ya filtra por defecto a los canales de la carpeta "Principal" (`onlyEnabled`).
  Se copian solos al Escritorio.
- `qb picks verificar --desde AAAA-MM-DD --limit N` → llena el "Resultado real" de cada pick **gratis, sin
  IA**, leyendo SofaScore con un navegador desechable. Es la pieza que da la columna ganada/perdida.
- **El problema**: esta verificación lleva atascándose (perfil ocupado, y ahora el bug de Novibet del
  punto §4.4) y nunca ha llegado a terminar un lote completo — por eso el último CSV generado
  (`salidas/picks-2026-09-30.csv`) solo tenía 1 de 38 picks con resultado confirmado, el resto
  "⏳ sin resultado". **Eso es justo lo que pediste que estuviera "bien confirmado"** antes de usarlo para
  decidir qué canal es bueno en modo gratis — todavía no lo está.
- **Falta, en orden**: (a) arreglar por qué `qb picks verificar` se cuelga con Novibet (§4.4) — probablemente
  haciendo que el lector de SofaScore NO reutilice `NovibetSession` para nada relacionado con Novibet, solo
  el navegador en sí; (b) correr la verificación completa hasta el final; (c) regenerar
  `qb canales --csv --desde 2026-09-30` (o la fecha que convenga) ya con los resultados reales; (d) con eso
  sí arranca el análisis real de "cuántas gratuitas lleva ganando cada canal" que pediste.
- Lo de `quantumbet-lab` (punto 4 de ayer) sigue sin empezar — una vez que el CSV de arriba esté confiable,
  tocaría mandar 1-2 agentes a corroborar contra su verificación de Flashscore, respetando su
  `guardia.py` (nunca tocar nada de `quantumbet` desde ahí ni viceversa).

## 7. Commits de hoy

Código, pruebas y `docs/pendiente.md` de las secciones 3 y 4 se subieron a GitHub (rama `main`) en esta
sesión. El cambio de `.env` (Novibet) **no se sube** — `.env` está en `.gitignore` a propósito (tiene
claves reales); hay que repetir ese cambio a mano en cualquier otro equipo si también quieres Novibet ahí.

## 9. Auditoría doble del 2026-11-06 (65 alertas reenviadas, 2 revisores: coinciden en 64)

22 bien · 42 mal. Ya arreglado ese día: álbumes perdidos, aces → «ganador», «Shelton» ≈ «Sheldon» en tenis,
«Equipo — +1.5» bajo «+1.5 GOLES» = total del partido, «Gana/Emp» = doble oportunidad, listas de Las Benditas = una
combinada (`QB_PARLAY_LIST_CHANNELS`), registro «madre» colgado en «Interpretando…», reglas nuevas en el prompt
(llm:eval 28/30 → 29/30). Material: revisor-a.json / revisor-b.json (scratchpad de la sesión).

**Hecho el mismo día (segunda vuelta):**
1. ✅ «✂️ Elegir patas» en la tarjeta de todo parlay (también en «No está en…»): casillas ✅/⬜, «Cotizar N patas».
2. ✅ Quiniela vacía se descarta sin llamar a la IA (`emptyQuiniela`, OCR local). ⏳ Con marcadores: hoy la lee la IA
   (regla en el prompt: una sencilla a marcador exacto por fila). Falta el lector por reglas, a escribir con la primera
   captura real CON marcadores (para no adivinar el formato).
3. ✅ ł/ø/đ en nombres, ciudades en español (Cracovia, Praga, Belgrado…), alias SK Rapid / Estrella Roja / TNS / TOP Oss,
   bandera del renglón como país (prompt).
4. ✅ **Dos cupones en una publicación** (Rey Analista 51592: X2 sencilla + «Crear apuesta» de 3): `bet_group` por pata en el
   esquema de la IA + `splitExtraction` → una alerta por cupón. Pendiente de ver con la próxima publicación real.
5. ✅ Duplicados también en `/reenviar` y `/practicar` (por la hora original del mensaje).
6. ✅ «Mercado no soportado: …» en vez de «Deporte no soportado»; «Partido aplazado» si la captura dice APLAZADO.
7. ✅ Novibet cerraba la sesión por inactividad (login 10:24, apuesta 10:48, fuera a las 11:29): recarga cada 8 min mientras
   haya sesión y no se esté usando el cupón. Vigilar en el log `[login] Novibet` si aún se cae.
8. ✅ llm:eval: «2 o más remates a puerta de Ferran Torres» sale descartado, igual que «Mbappé 2+ tiros a puerta» desde la
   auditoría del 22/10 (tiros de un jugador no se arman en las casas). La etiqueta PICK de la muestra está desactualizada,
   no es un error del lector. 🎮/🏓 en el mensaje ya descartan siempre.
9. ✅ Verificado en vivo (reenvío de 12:00): Shelton → «Mercado no soportado» en los 7; Rey 51592 → 2 alertas; «✂️ Elegir
   patas» usado por el usuario (lista +1.5 de Las Benditas, 10 patas, Playdoit 3.84); sesión de Novibet viva con la recarga.

## 10. Auditoría del 2026-11-09 (79 alertas del 8–9 nov, 2 revisores + supervisor del servicio)

Revisores: A 66 bien / 12 mal / 1 dudoso · B 64 / 14 / 1 (coinciden en casi todo). Material e informes en el scratchpad de la sesión
(`auditoria-2026-11-09/`: revisor-a.json, revisor-b.json, supervisor-servicio.md).

**Hecho (commits 2616d89 y 93c27a4, servicio reiniciado):**
- Bot: el sondeo se abortaba en cadena (~110/h desde el 6-nov) → botones con hasta 1 min de retraso → toques dobles → tarjetas
  repetidas. Arreglado; el mismo botón dentro de 20 s ya no repite la acción; la foto original se reenvía una sola vez.
- «Conflict: terminated by other getUpdates request» desde el 9-nov 00:07: OTRO equipo usa el mismo bot (¿la otra Mac?). El bot ahora
  avisa por Telegram. Mientras sigan los dos, cada alerta sale doble.
- NBA «N+» de jugador: 0 de 22 encontrados en un mes (se miraban ids de la WNBA). Ahora busca «Más De N−0.5» en las escaleras de NBA.
- Cuota de la casa a >35 % de la de la captura → revisión. team_cards/team_corners como más/menos (la línea «segura» subía el over).
- Lado/línea/periodo: «Más/menos de 1,5 · Más 1,5», «2 opciones», «1° set». 1X2 → moneyline en deportes sin empate. «ACERTADO!» =
  resultado. Repetidos: 90 min y varios picks por canal. Falsas alarmas de la segunda lectura «Más de 4» ↔ 4.5, «N+» ↔ N−0.5.
- Navegadores: Novibet se cierra si falla al abrir (scout huérfano 31 h al 100 % CPU); cotizador cerrado tras 5 min sin uso;
  Cloudflare challenge permitido.

**Hecho después (commits 442ae96 y siguiente):**
- Baloncesto revisado con partidos reales de hoy (simulación, sin tocar el cupón): puntos/rebotes/asistencias/triples de jugador
  («20+» = Más De 19.5 en las escaleras NBA), combinados pts+reb / pts+ast / reb+ast / PRA, ganador, hándicap, total por equipo y
  cuartos: todo se encuentra. «Combinado de jugador» ya no se descarta; triples tampoco; «Equipo DET» → total del equipo.
- Filtro de fotos: el cupón de bet365 (Reutilizar selecciones, Crear apuesta, Imp:) y «N+ asistencias/rebotes» ya no se tiran sin
  leer. Eran los picks perdidos: Grimes 3+ ast, Trae Young 10+ ast, Flagg 10+ reb, Lady Doble Alcaraz+Villarreal, Dm7 VIP 3-0.
- Álbum con 2 cupones: cada alerta lleva SU cupón (cuota impresa 1.53 / 1.50) y el verificador solo ve ese.
- Hándicap asiático −N.5 sin línea → la misma apuesta en «Hándicap 1x2» (Leganés −1.5 = «Leganes (1:0)»).
- Capturas en vivo: se leen con el aviso «EN VIVO». TIMEOUT de Playdoit: un reintento automático.
- Playdoit: al cerrarse la sesión se registra el motivo («[login] Playdoit cerró la sesión: …»).

**Falta:**
1. ~~Texto-argumento «7 o más asistencias de Tatum» sale como «Tatum gana»~~ — **resuelto 2026-11-17** (rules.ts: «N o más / al
   menos N» → N+, y un nombre suelto ya no es «ganador» si el texto menciona una estadística; tests/unit/audit-2026-11-17.test.ts).
2. Novibet: mapear hándicap asiático y props de jugador NBA (hoy solo Playdoit los arma).
3. Índice de Playdoit tras reiniciar: `GetSportMenu` da 403 → solo las ligas configuradas (~740 eventos vs ~3 450); las demás salen
   por búsqueda (más lento, hasta 7 s). Reintentar el menú cuando la ventana ya pasó Cloudflare.
4. El estado en `bets` queda UNAVAILABLE aunque Novibet sí la tenía (la tarjeta sí ofrece Novibet): solo afecta a estadísticas.

## 11. Auditoría del 2026-11-17 (7 días casi ciego: 315 mensajes, 12 apostables, todos del 10-nov)

**Causas (verificadas) y arreglos (commit 60176a5 y siguientes):**
- La ventana de Playdoit murió el 10-nov 14:21 y nada la reabría → la API de Altenar desde Node da 403 de Cloudflare → índice
  congelado y «no encontré el partido». Ahora un supervisor la reabre (5→60 min entre intentos) y avisa por el bot.
- Mac en batería con la tapa cerrada desde el 13-nov y hibernada del 16 04:29 al 17 09:51 (1 % de batería). Ahora: un solo 💤
  al despertar; **la Mac debe estar conectada al cargador**.
- Gemini gratis 429/503: 34 picks perdidos. Ahora ritmo 12/min por clave, reintentos, respaldo, cola con un aviso y recuperación
  de atorados. Varias claves: `GEMINI_API_KEY_2…_5` en `.env` (rotan con cada 429).
- Novibet 403 desde el 17-nov 09:54 (ventana en el logo). Ahora: «sesión mantenida» solo si responde, diagnóstico `[novibet]
  bloqueo: …` con el tipo de rechazo, ventana nueva si sigue >30 min; lista cargada al arrancar y servida aunque esté vencida
  (recarga por detrás) para que un pick no espere 25–48 s.
- Lecturas: N+ props, hándicap con signo, tenis (gana un set, 2-0, juegos por set), SRL/Sub-21 en Novibet, picks sin partido.
- Tarjetas: cuotas a 2 decimales, sin inglés/técnico, causa real del fallo, ⚖️ en el hilo, aviso de /picks.
- Mantenimiento: cuotas de más de 30 días se borran solas cada día; caché del perfil de Novibet limpiada.

**Falta:**
1. Diagnóstico de Novibet tras el reinicio: si Cloudflare detecta la ventana automatizada, decidir uso manual o pausa (no se
   implementa nada para esquivar la detección).
2. Tenis en Novibet, props NBA en Novibet (pendiente §10.2), aces/dobles faltas de tenis (M–L).
3. Playdoit: una sola sesión por cuenta (entrar en el celular saca a la Mac).

## 8. Prompt para retomar desde otro equipo

```
Sigo el trabajo de QuantumBet desde otro equipo. Lee PENDIENTE.md en la raíz del repo (recién actualizado,
2026-11-06) para el contexto completo de lo que se hizo e investigó ayer y hoy: arreglo del reintento de
Playdoit (HTTP 403), el botón de "Regenerar" en la tarjeta de Telegram, la equivalencia de líneas enteras
vs. medias líneas en córners/totales, y el bug pendiente de que `qb picks verificar` se cuelga reintentando
contra Novibet sin avanzar. Haz `git pull` primero. Luego:
1. Revisa si este equipo ya tiene `.env` al día (QB_LLM_PROVIDER=gemini-gratis, GEMINI_API_KEY, y si quieres
   Novibet activo aquí también, agrega "novibet" a QB_BOOKS) y si hace falta reiniciar el servicio
   (`tools/service.sh restart`) después de cualquier cambio en `.env` o tras el `git pull`.
2. Sigue con lo pendiente de la sección 6 de PENDIENTE.md: arregla por qué `qb picks verificar` se cuelga
   con una navegación a Novibet que nunca contesta (ver `src/verify/sofascore-reader.ts` y
   `src/books/novibet/session.ts`), corre la verificación completa, y regenera
   `qb canales --csv --desde 2026-09-30` para tener el CSV de picks gratuitas por canal (partido, pick,
   cuota, ganada/perdida) ya confiable — es la base para decidir qué canales conviene seguir en modo
   gratis.
3. Si ese CSV ya queda confiable, sigue con lo de `quantumbet-lab` (corroborar con su verificación de
   Flashscore, respetando su guardia.py) y con montar el monitoreo de todo el mes cada 6 horas por Telegram
   (el skill `schedule` falló con error transitorio del clasificador las últimas veces; CronCreate no sirve
   porque caduca a los 7 días — hace falta otro mecanismo).
```
