# Telegram

Telegram es una **fuente de datos de solo lectura**. La regla absoluta: nada en QuantumBet puede sacar,
abandonar, borrar, modificar, enviar, reaccionar, marcar como leído ni cambiar membresías en la cuenta
del usuario. La preservación del acceso a los canales históricos tiene prioridad sobre cualquier función.

## 1. ¿API (GramJS) o la sesión abierta en el navegador?

| Criterio | GramJS (MTProto, lo integrado de betbot) | Telegram Web en el navegador |
|---|---|---|
| Mensajes nuevos | **push** por conexión persistente (sin sondeo) | hay que tener la pestaña abierta y observar el DOM |
| Historial | `GetHistory` con `min_id`: exactamente lo nuevo | scroll; frágil, lento |
| Efectos secundarios de leer | **ninguno** (no marca leído, no suma vistas) | abrir un canal marca leído y suma vistas |
| Riesgo de acciones accidentales | un único punto de salida con **allow-list** | automatizar clics en tu sesión real (el botón "Salir" está a un clic) |
| Imágenes | archivo original (`upload.GetFile`) | imagen reducida del DOM |
| 24/7 | proceso de fondo | depende del navegador |
| Coste inicial | crear UNA sesión propia (`qb telegram login`, código por Telegram) | ninguno |

**Decisión: GramJS blindado a solo-lectura.** Es más simple de operar, más rápido y, sobre todo, más
seguro: no hay interfaz que pueda pulsarse por error y toda llamada pasa por una lista blanca. La sesión
nueva aparece en *Ajustes → Dispositivos* como "QuantumBet (read-only)" y se puede cerrar ahí en
cualquier momento sin afectar chats ni membresías. La sesión del navegador **no se usa ni se toca**.

## 2. Auditoría de la implementación existente

**betbot (Telethon, Python)** — `telegram_listener.py`, `confirmation.py`:

| Operación | Llamada | Clase |
|---|---|---|
| Iniciar sesión | `client.start(phone)` | AUTH |
| Identidad | `get_me()` | READ |
| Resolver canal | `get_entity(canal)` (link de invitación → `CheckChatInvite`, no se une) | READ |
| Mensajes nuevos | `events.NewMessage(chats=…)` | READ |
| Descargar foto | `message.download_media()` | READ |
| Enviar confirmaciones/avisos/respuestas | `send_message`, `send_file`, `event.reply` (a "me" o al chat admin) | **WRITE** |
| Botones | `Button.inline` (no funciona desde cuenta de usuario) | WRITE |
| Leave / delete / edit / forward / mark read | — (no implementadas) | — |

No había ninguna operación destructiva, pero sí **escrituras** con la cuenta del usuario. Historial: no se
leía (solo mensajes nuevos); sesión en fichero `.session` de Telethon; canales por `TG_CHANNELS`.

**QuantumBet antes de este trabajo (GramJS)** — el port mantenía las mismas escrituras (`sendMessage` a
Mensajes Guardados cuando no había bot). **Eliminadas**: la cuenta de usuario ya no escribe nunca; los
avisos van solo por un bot (identidad separada) o a la consola.

**GramJS por dentro** (verificado en `node_modules/telegram`): todas las operaciones de alto nivel
(`sendMessage`, `deleteMessages`, `kickParticipant`/leave, `markAsRead`, `getDialogs`, `getMessages`…) pasan
por `client.invoke`. Por debajo solo viajan mensajes de protocolo (intercambio de claves, ping, init de
conexión, autorización entre DCs para descargar archivos) y `upload.GetFile`. `getEntity` con un link de
invitación usa `CheckChatInvite`: **si no eres miembro falla, jamás te une**.

## 3. Telegram Safety Boundary

`src/telegram/safety.ts` sustituye `client.invoke` por una **allow-list** (no una deny-list: lo que no se
previó, se rechaza). Una operación fuera de la lista lanza `TelegramSafetyViolation` **antes de llegar a
la red** y queda contada (`qb status` muestra "⛔ N escrituras bloqueadas").

| Permitido (READ) | |
|---|---|
| sesión | `help.GetConfig`, `help.GetNearestDc`, `help.GetCdnConfig`, `updates.GetState`, `updates.GetDifference`, `updates.GetChannelDifference` |
| entidades | `users.GetUsers`, `users.GetFullUser`, `contacts.ResolveUsername`, `messages.CheckChatInvite`, `channels.GetChannels`, `channels.GetFullChannel`, `messages.GetChats`, `messages.GetFullChat` |
| mensajes | `messages.GetDialogs`, `messages.GetPeerDialogs`, `messages.GetHistory`, `messages.GetMessages`, `channels.GetMessages`, `messages.Search`, `messages.GetReplies`, `messages.GetDiscussionMessage`, `channels.GetForumTopics` |
| archivos | `upload.GetFile`, `upload.GetCdnFile`, `upload.GetFileHashes`, `upload.GetCdnFileHashes`, `upload.ReuploadCdnFile`, `auth.ExportAuthorization` (descargas entre DCs) |
| **solo en `qb telegram login`** (AUTH) | `auth.SendCode`, `auth.ResendCode`, `auth.SignIn`, `auth.CheckPassword`, `account.GetPassword` |

Rechazadas siempre (ejemplos): `channels.LeaveChannel`, `channels.JoinChannel`, `messages.ImportChatInvite`,
`messages.DeleteChatUser`, `messages/channels.DeleteHistory`, `…DeleteMessages`, `messages.SendMessage`,
`SendMedia`, `ForwardMessages`, `EditMessage`, `messages/channels.ReadHistory` (marcar leído),
`messages.GetMessagesViews` (sumaría vistas), `SendReaction`, `channels.EditBanned`, `contacts.Block`,
`DeleteContacts`, `folders.EditPeerFolders`, `account.UpdateNotifySettings`, `account.UpdateStatus`,
`auth.LogOut`, `auth.ResetAuthorizations`.

Garantías comprobadas por tests (`tests/unit/tg-safety.test.ts`):
- 14 escrituras/destructivas representativas se rechazan sin enviarse; también los helpers de GramJS
  (`sendMessage`, `deleteMessages`, `markAsRead`, `kickParticipant`).
- La lista blanca no contiene ninguna escritura conocida y todos sus nombres existen en la API.
- **Revisión estática**: ningún archivo de `src/` llama APIs de escritura de Telegram.

`qb telegram safety` imprime la lista vigente. Además: los canales a monitorear se eligen con una marca
**local** (`qb telegram enable`), nunca uniéndose; el historial se lee a ≤ 1 petición/s con
`floodSleepThreshold` para respetar los límites de Telegram.

## 4. Arquitectura

```text
TELEGRAM (sesión propia, solo lectura)
  ├── Historical Reader   GetHistory(min_id = último procesado)   → incremental, nunca "todo el historial"
  └── Real-time Listener  updates empujados (NewMessage + EditedMessage)
          ↓  TgMessage (modelo interno; fixtures/mocks producen lo mismo)
   caché local SQLite (tg_messages: dedup, texto, clasificación, OCR, contexto) · álbumes agrupados
          ↓
   Message Classifier  (< 1 ms, todos los mensajes)
          ↓  solo si hace falta
   Imagen: descarga → hash (re-posts ignorados) → OCR local → triaje (boleto / captura de ganancias / nada)
          ↓
   Context Builder (ventana conversacional)
          ↓
   Intérprete (Claude visión + transcripción + OCR) → verificación de cuotas contra texto/OCR
          ↓
   Normalización de mercados → Bet {single|parlay} → motor Playdoit (evento, mercado, selección, cuotas)
          ↓
   Cupón preparado (nunca colocado)  ·  en práctica: STOP antes del cupón
```

Código: `src/telegram/{safety,model,source,classifier,context,patterns,pipeline,dry-run}.ts`,
`src/ocr/{vision,triage}.ts`, `src/store/telegram.ts`.

## 5. Clasificación de mensajes

Determinista, por **señales ponderadas** (nunca una palabra suelta): enfrentamiento ("A vs B", "@"),
vocabulario de mercado, cuota (`@1.85`, `cuota 1.85`, `-110`, `(−110)`), stake (`stake 3`, `2u`, `3/10`),
intro de pick ("vamos con", "pick del día", "parlay"), selección nombrada ("Monterrey ML @ 2.00"),
emoji de deporte; en contra: publicidad (VIP, precios, "únete", DM/WhatsApp, "garantizado", bonos de
casas, "resultados de la semana", testimonios, links) y resultados (✅/❌, "ganada", "cobramos", "green",
"nula", marcador final).

| Etiqueta | Qué hace el pipeline |
|---|---|
| `BET` | abre un contexto |
| `FRAGMENT` | se une al pick cercano (cuota, stake, intro) |
| `IMAGE` | triaje de la imagen decide |
| `RESULT` | frontera de contexto; nunca se interpreta |
| `PROMO` | se ignora; sus imágenes ni se descargan |
| `CHATTER` | se ignora |

Tabla de referencia: `tests/unit/tg-classifier.test.ts` (32 mensajes reales en estilo de tipster).

## 6. Ventana de contexto

"1 mensaje = 1 apuesta" no se asume. Por chat se guardan en memoria los últimos mensajes clasificados:

- un `BET` (o imagen que el triaje considera boleto) abre un contexto con los **fragmentos anteriores**
  dentro de 10 min, parando en un resultado, publicidad, otro pick o charla;
- si le falta la cuota, **espera hasta 4 s** fragmentos siguientes (se mide en hora del mensaje, así
  funciona igual en vivo y con historial); si está completo se emite al instante;
- una cuota o stake que llega después, dentro de 3 min, **actualiza el mismo pick** (misma apuesta,
  re-interpretada) en lugar de crear otra;
- el contexto se lee de la caché local: **nunca se vuelve a pedir historial** para construirlo.

## 7. Imágenes y OCR

Evaluado con capturas sintéticas realistas (`tests/fixtures/telegram/images`, generadas con
`tools/build-telegram-image-fixtures.ts`):

| Estrategia | Resultado |
|---|---|
| OCR directo con Vision de macOS (`tools/ocr/vision-ocr.swift`, proceso persistente) | **60–110 ms**, lee todas las cuotas (+100, −125, −180, +590) incluso borrosa y a baja resolución; nombres con errores menores ("Atias") |
| OCR con preprocesamiento / detección de regiones | innecesario con Vision en estas capturas; queda como mejora si aparecen imágenes peores |
| OCR especializado (Tesseract) | no instalado; más lento y peor en capturas de apps |
| Visión multimodal (Claude) | la mejor interpretación de estructura (piernas, mercados), pero segundos y coste |
| **Combinación elegida** | OCR local para **triaje y verificación**; visión del LLM solo para las imágenes que pasan el triaje |

Triaje (`src/ocr/triage.ts`): cuotas y palabras de mercado/boleto en el OCR, enfrentamientos, pie de
foto y contexto → `BET`; "ganancia total", "cobrado", "resultados de la semana", "+48 unidades" →
`PROOF` (publicidad, no se interpreta). La misma imagen publicada dos veces (hash) no se procesa dos veces.

**Verificación de cuotas**: cada cuota que devuelve el LLM debe aparecer en el texto de los mensajes o en
el OCR de la imagen; si no aparece, la apuesta va a revisión (posible lectura errónea o invención).

Sin macOS/Swift el triaje usa solo pie de foto y contexto y las imágenes dudosas van al LLM (que decide `is_bet`).

## 8. Estado incremental

| Qué | Dónde |
|---|---|
| Último mensaje procesado por chat | `tg_chats.last_message_id` |
| Mensajes ya leídos (dedup, texto, clasificación, OCR, contexto, apuesta) | `tg_messages` |
| Canales monitoreados (marca local) | `tg_chats.enabled` |
| Patrones de tipster | `tg_patterns` |

Al arrancar: `GetDialogs` (lista), y por cada canal monitoreado `GetHistory(min_id = último)` (máx. 100;
la primera vez solo los 20 más recientes como contexto). Lo recuperado tras una desconexión con más de
15 min de antigüedad se clasifica y guarda, pero **nunca se prepara automáticamente**. Después, solo
updates empujados.

## 9. Patrones de tipster

Cada pick interpretado registra la **firma estructural** de su mensaje (emojis, etiquetas "Cuota:" /
"Stake:", separadores, huecos de número/cuota, imagen) como patrón **detectado**. Solo los **validados**
(`qb telegram patterns approve <id>`) suben la confianza del clasificador para ese canal. Nada se aprende
en silencio.

## 10. Práctica / dry-run

```bash
qb telegram test --chat <id|@canal> --limit 50 --since 24h   # historial real, solo lectura
qb telegram test --fixtures tests/fixtures/telegram           # sin Telegram, sin LLM (interpretación grabada)
qb telegram test --chat X --slip                              # además arma el cupón real y lo vacía (nunca coloca)
qb telegram test --chat X --no-llm                            # solo clasificación y contexto (sin costo)
qb telegram test --chat X --save-fixtures data/tg-fixtures    # guarda los casos para tests
```

Salida por pick: MESSAGE → CLASSIFICATION → EXTRACTED BET → NORMALIZED BET → PLAYDOIT (evento, mercado,
selección, cuota actual vs tip) → RESULT → `REAL BET: NOT EXECUTED`, más tiempos por etapa y un resumen
por tipo (texto / imagen / single / parlay). La práctica usa una base de datos **en memoria**: no altera el
estado del listener ni el registro de apuestas. Los mensajes históricos de partidos ya jugados dan
`EVENT_NOT_FOUND` (Playdoit ya no los ofrece): es el resultado esperado.

**Hallazgo de la primera práctica contra el feed real:** "Packers vs Falcons" (NFL, ya jugado) se resolvía
como "Air Force Falcons @ Nevada Wolf Pack" (NCAAF) porque "Pack" se aceptaba como prefijo de "Packers".
Corregido en el comparador de nombres (un prefijo solo cuenta si es ≥ 5 letras y ≥ 70 % de la palabra) y
con más peso a una liga distinta de la del tip; test de regresión incluido.

## 11. Fixtures

`tests/fixtures/telegram/{tipster_a,tipster_b,tipster_c,parlays,advertisements,edge_cases,images}`: cada
archivo es una conversación (mensajes, fotos, interpretación grabada del LLM y lo esperado). El test
`tests/unit/tg-pipeline.test.ts` reproduce todas de punta a punta contra el motor, sin Telegram ni API.
Casos: formato con etiquetas, pick corto tras publicidad, intro + captura + stake, parlay en texto,
publicidad (VIP, bono, testimonio, captura de ganancias), apuesta partida en 4 mensajes, línea no
ofrecida, captura borrosa sin texto, solo resultados, re-post de la misma captura, varias sencillas en un
mensaje. `--save-fixtures` guarda casos reales en una carpeta local (no en el repo) para revisarlos.

## 12. Métricas

Por pick: `classify` (≈ 0.1 ms), `download`, `ocr` (≈ 100 ms), `context` (espera de fragmentos),
`extract` (LLM), `normalize` (≈ 1 ms), `resolveEvent`/`resolveMarket` (ms), `snapshot` (~90 ms),
`engine`, y `lag` (publicación → recepción). En vivo quedan en `actions_log` (`qb bet <id>`); en práctica,
en la tabla resumen. Medido con los fixtures contra el feed real: clasificación 0.1 ms, OCR 116 ms,
normalización < 2 ms, motor 110–170 ms. El único tramo de segundos es la extracción del LLM.

## 13. Limitaciones y alternativas de solo lectura

- **Canales a los que ya no perteneces**: no se pueden leer (Telegram no lo permite) y el sistema
  **nunca** intenta unirse. Alternativa: el historial que ya esté en la caché local.
- **Crear la sesión de QuantumBet requiere el código de login** (lo haces tú, una vez). No se reutiliza
  ni se extrae la sesión del navegador.
- **Historial muy largo**: no se descarga; solo lo necesario (incremental por `min_id`, por fecha en práctica).
- **Mensajes editados**: se escuchan (`EditedMessage`) y actualizan la caché; si el pick ya se emitió, el
  fragmento corregido lo actualiza dentro de la ventana de complemento.
- **Sin macOS**: no hay OCR local; el triaje usa pie de foto y contexto.

## 14. Primer uso seguro

```bash
# .env: TG_API_ID, TG_API_HASH (my.telegram.org), ANTHROPIC_API_KEY, TG_BOT_TOKEN + TG_ADMIN_CHAT_ID
qb telegram login                        # sesión propia, solo lectura
qb telegram safety                       # revisa la lista blanca
qb telegram chats [--buscar texto]       # lista tus chats (solo lectura, archivados incluidos)
qb telegram enable <id> [<id>…]          # marca local de los canales de tipsters (id -100…)
qb telegram test --chat <id> --no-llm    # ¿clasifica y agrupa bien? (sin costo)
qb telegram test --chat <id> --limit 30  # interpretación + resolución en Playdoit (sin cupón)
qb run                                   # en vivo
```

## 15. Añadir más canales (sin links de invitación)

**Problema.** El listener Python de betbot (`orchestrator/`) identificaba los canales por `@usuario` o por
**link de invitación**. `get_entity("t.me/+hash")` usa `messages.CheckChatInvite`: si el link caducó o se
revocó, falla **aunque la cuenta siga siendo miembro**. De ahí salió el consejo de "salir y volver a
unirse", que es justo lo que no se debe hacer: si el link ya no sirve, no hay forma de volver a entrar.

**Solución.** Un canal del que ya eres miembro se identifica por su **id numérico** (`-100…`), que no
caduca. `messages.GetDialogs` (solo lectura) devuelve todos los chats de la cuenta, archivados incluidos,
con el `access_hash` que la API necesita para leerlos. No hace falta ningún link.

```bash
qb telegram chats --buscar "picks vip"    # busca por nombre (con comillas si son varias palabras) (sin acentos ni mayúsculas); lee TODOS los diálogos
qb telegram enable -1001234567890 -1009876543210   # varios a la vez (marca local)
qb telegram chats                         # ● = monitoreados
qb telegram folders                       # tus carpetas de Telegram ("Principal", …)
qb telegram chats --carpeta Principal     # los canales/grupos de una carpeta
qb telegram enable --carpeta Principal    # activa todos los canales/grupos de esa carpeta (marca local)
```

**Seguir una carpeta automáticamente** (recomendado si cambias seguido los canales): `TG_FOLDER=Principal`
en `.env`. Al arrancar y cada `TG_FOLDER_SYNC_MS` (5 min) el sistema iguala los monitoreados a la carpeta:
activa los canales/grupos nuevos y desactiva los que sacaste (los de `TG_CHANNELS` nunca se quitan), y el bot
avisa "📁 Carpeta … actualizada". No hace falta reiniciar: la escucha filtra por un conjunto que se actualiza
en caliente. Un canal añadido en marcha empieza con los mensajes nuevos (no se lee su historial).

Las carpetas se leen con `messages.GetDialogFilters` (solo lectura, en la lista blanca); la pertenencia
se calcula localmente como lo hacen las apps (chats explícitos, reglas por tipo y exclusiones). Activar
una carpeta es una foto del momento: un canal que agregues después a la carpeta se activa repitiendo el
comando.

Con `qb run` en marcha, los canales nuevos se toman al reiniciar (la suscripción se arma al arrancar).
`TG_CHANNELS` en `.env` también acepta ids y se aplica al arrancar.

En `orchestrator/` (Python) es lo mismo: `python scripts/list_channels.py [texto]` lista los canales con su
id e imprime la línea `TG_CHANNELS=…` lista para pegar. El listener lee los diálogos antes de resolver los
canales, así que los ids funcionan sin link.

| Situación | ¿Se puede leer? |
|---|---|
| Eres miembro (link viejo o privado) | Sí, por id |
| Canal público del que saliste | Historial sí, por `@usuario` (no exige unirse); **en vivo no**: Telegram solo empuja mensajes de chats donde eres miembro y hoy no hay sondeo |
| Privado del que saliste, link caducado | No: hace falta un link nuevo del admin; unirse es decisión tuya, en la app |

