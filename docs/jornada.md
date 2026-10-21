# 💵 PRECIO DE API-FOOTBALL (para revisar y probar de pago la próxima semana)

## Pro: US$ 19 / mes · Ultra: US$ 29 / mes · Mega: US$ 39 / mes · Free: US$ 0 (100 peticiones/día)

| Plan | Precio | Peticiones por día |
|---|---|---|
| Free | **US$ 0** | 100 |
| **Pro** | **US$ 19 / mes** | 7,500 |
| Ultra | US$ 29 / mes | 75,000 |
| Mega | US$ 39 / mes | 150,000 |

- **Qué plan alcanza (estimación mía, no medida):** una jornada de ~15 partidos con estadísticas completas (temporada por equipo,
  H2H, bajas, alineaciones y los últimos 10 partidos de cada equipo) son del orden de **400 peticiones/día** → **Pro sobra**; **Free
  solo alcanza para ~3-4 partidos**.
- **Fuente y cuidado:** la guía oficial de api-football.com y el directorio SportsAPI.com dan estas cifras (consultado 2026-10-16).
  **No pude abrir la página oficial de precios** (Cloudflare me devolvió 403), así que **confírmalo en
  https://www.api-football.com/pricing antes de pagar**. Otra fuente (RapidAPI, API de fútbol americano, que es otro producto) muestra
  US$ 15 / 25 / 35: no es fútbol soccer, pero conviene verificar. Cada deporte de API-Sports es una suscripción aparte. El límite por
  minuto no quedó claro (hay fuentes que dicen 300 / 450 / 900 por minuto según plan; mira tu panel).
- **Decisión de la Fase 4 (2026-10-16):** primero se prueban **fuentes gratuitas no oficiales + modelos de lenguaje** (ver §12); la
  prueba de pago con API-Football queda para la semana siguiente. La clave iría en `.env` como `API_FOOTBALL_KEY` y
  `FKG_STATS_PROVIDER=api-football` (`fkg_scout/config.py` ya lee ambas).

---

# Jornada — FKG Scout (handoff 2026-10-16, para continuar desde otro equipo)

Este archivo es el contexto completo para retomar el trabajo de **FKG Scout** (pipeline de
recopilación de datos para apuestas de fútbol) desde otra máquina. Todo lo que describe ya está
en `main` (commit `8b41f72`), salvo donde se diga lo contrario.

## 1. Qué es FKG Scout y qué NO es

Automatiza la investigación previa al análisis de apuestas: lista partidos del día/ventana elegida,
los filtra con reglas deterministas (sin IA), trae todos los mercados y cuotas de cada uno, y arma un
markdown + JSON listos para pasarle al motor de análisis.

**Nunca coloca apuestas, nunca confirma tickets, nunca toca saldo.** Es de solo lectura por diseño,
no por disciplina: el cliente Python (`fkg_scout/`) ni siquiera importa Playwright — todo pasa por un
límite HTTP (`scout-server.ts`) que físicamente no tiene ninguna ruta de colocación.

El pedido original completo (fases, formato de salida exacto, reglas) está en el historial de chat de
la sesión que empezó esto; lo resumo operativamente abajo.

## 2. Arquitectura (y por qué)

`quantumbet` es casi todo TypeScript/Node (Playwright); no hay nada en Python que importar
directamente. Decisión tomada con el usuario: **opción A — límite HTTP de solo lectura**, en vez de
reimplementar todo en Python o compartir código entre lenguajes:

```
fkg_scout/ (Python, nuevo proyecto)          quantumbet/ (TypeScript existente)
  cli.py          --HTTP GET-->    src/service/scout-server.ts  (puerto 8788, npm run scout:serve)
  casas.py        (ScoutClient)      ├─ src/books/novibet/{session,feed}.ts  (fuente de verdad)
  filtro.py                          └─ src/altenar/client.ts (Playdoit, respaldo)
  estadisticas.py (placeholder)
  salida.py
```

- **Novibet = fuente de verdad. Playdoit = respaldo** (cuando Novibet falle o no tenga el
  partido/mercado) — regla del usuario, no negociable.
- El scout-server **no importa nada del motor de apuestas** (`engine/`, `betslip/`, ningún
  `BookEngine.prepareBet`). No es una política, es que el archivo no tiene cómo colocar nada.
- Novibet requiere Cloudflare + perfil real de Brave del usuario (no un perfil limpio de Playwright).
  Playdoit es API pública sin sesión (`AltenarClient`).

## 3. Qué funciona HOY, probado en vivo con datos reales

- `npm run scout:serve` levanta el límite HTTP (necesita Brave cerrado antes de arrancar).
- `fkg-scout run --ventana hoy --max 5 --no-interactivo` corrió de punta a punta contra Novibet en
  vivo: trajo partidos reales de hoy, los clasificó, les sacó todos los mercados/cuotas, y generó
  `salidas/2026-10-16_0105.md` + `.json` con el formato exacto pedido (quedaron en `.gitignore`,
  no se subieron — son solo evidencia de la corrida, se regeneran solos).
- `fkg-scout listar --ventana hoy` también probado.
- Suite completa de TypeScript (569 tests) pasa **bajo Node 22** (ver gotcha de versión abajo).
- Test unitario propio: `tests/unit/novibet-feed.test.ts` (4 tests, con fixtures reales recortadas en
  `tests/fixtures/novibet/`).

### Lo que NO se probó en vivo todavía

- El **menú interactivo** de `fkg-scout run` (sin `--ventana`/`--partidos`: pregunta la ventana,
  muestra la lista clasificada, deja elegir partidos a mano). El código está escrito
  (`fkg_scout/cli.py`, funciones `_elegir_ventana_interactivo` y el bloque `else` de selección), pero
  no alcancé a correrlo interactivo porque el perfil de Brave se lo llevó otra sesión justo al cerrar
  (ver §6). Revisar que el `typer.prompt` funcione bien antes de confiar en él a ciegas.
- `fkg-scout refrescar-cuotas <archivo.json>` — escrito, no probado en vivo.

## 4. Cómo correrlo desde cero en la otra máquina

```bash
cd quantumbet
git pull

# Lado TypeScript (ya existente, nada nuevo que instalar salvo node_modules)
nvm use 22          # el proyecto requiere Node >=22 (node:sqlite) — ver .nvmrc si ya existe
npm install

# Lado Python (nuevo)
python3 -m venv .venv-fkg
source .venv-fkg/bin/activate
pip install -e ".[dev]"

# Variables de entorno: copia .env.example -> .env si no existe ya un .env compartido.
# Las claves relevantes para FKG Scout son FKG_* y QB_SCOUT_* (ver .env.example, ya documentadas).
```

Para correr una jornada real:

```bash
# Terminal 1 — IMPORTANTE: cierra Brave por completo (Cmd+Q) antes de este paso
npm run scout:serve
# espera a ver "scout-server escuchando en http://127.0.0.1:8788"

# Terminal 2
source .venv-fkg/bin/activate
fkg-scout run                      # menú interactivo: ventana, luego eliges partidos
fkg-scout run --ventana hoy --max 15 --no-interactivo   # modo directo, sin preguntas
fkg-scout listar --ventana 12h     # solo listar, sin procesar nada
```

## 5. Hallazgos técnicos de Novibet (resumen — detalle completo en `docs/novibet.md §7`)

Investigado en vivo el 2026-10-16, con autorización para usar el perfil real de Brave del usuario:

1. **No hace falta sesión de cuenta.** Todo responde igual con `isAuthenticated: false`. Solo importa
   la cookie de Cloudflare, que entrega el navegador real (perfil limpio de Playwright = bloqueado).
2. **Un solo endpoint para listar, con offset de día** (no hay endpoint "por liga"):
   `GET /spt/feed/marketviews/location/v2/4324/5117425/<dayOffset>/` — `0`=hoy (ventana rodante ~24h
   desde ahora), `1`=mañana, `2`=pasado mañana... Cada partido trae `competitionOrdering` (entero bajo
   = liga destacada por Novibet; `32767` = sin prioridad) — es la popularidad **nativa** del sitio, no
   hay que inventar un score.
3. **Catálogo completo de mercados por categoría** (`filterAlias`), no un solo payload:
   `GET /spt/feed/marketviews/event/4324/<eventId>?filterAlias=<ALIAS>`. Alias confirmados: `MAIN`,
   `GOALS`, `HALVES`, `PLAYERS`, `PLAYER_SPECIALS`, `CORNERS`, `CARDS`, `STATS`, `SPECIALS`, `ASIAN`,
   `COMBO_BETS`, `10_MINUTES_MARKETS`. `CORNERS` solo ya cubre y supera el pedido original (totales,
   por equipo, 1ª/2ª mitad, hándicap, "1er córner"). Los nombres vienen listos en español
   (`caption`/`displayCaption`) — no hace falta normalizador de texto.
4. **Bug real encontrado y corregido**: algunos `betItems` vienen como `null` en el JSON (selección
   suspendida) en partidos de ligas grandes con muchas props — rompía con
   `TypeError: Cannot read properties of null (reading 'code')`. Arreglado en
   `src/books/novibet/feed.ts` filtrando nulls antes de mapear.

## 6. Gotcha operativo importante: el perfil real de Brave es un recurso compartido

Novibet, Ivibet y Betway **todos** usan el mismo perfil real de Brave del usuario (no un perfil
dedicado) para pasar Cloudflare / mantener sesión. Ese perfil solo tolera **un** proceso de Playwright
a la vez (`SingletonLock`). Si dos sesiones de Claude Code (o dos terminales) intentan abrirlo al mismo
tiempo — una para `scout:serve` (Novibet) y otra corriendo el motor de apuestas en vivo
(Ivibet/Betway) — **ambas se rompen** con errores confusos tipo `Target page, context or browser has
been closed` o crashes silenciosos de Brave. Esto pasó dos veces en esta sesión (se diagnosticó y
coordinó con la otra sesión del usuario que estaba trabajando en un parlay/UI de tickets en paralelo).

**Regla práctica:** antes de correr `npm run scout:serve`, confirma que ningún otro proceso de
quantumbet esté usando el perfil real de Brave (Ivibet/Betway en vivo, u otra sesión de Claude Code).
Si `SingletonLock` existe en
`~/Library/Application Support/BraveSoftware/Brave-Browser/SingletonLock` y no hay proceso de Brave
corriendo (`ps aux | grep Brave`), es un lock obsoleto — se puede borrar a mano.

## 7. Trabajo en paralelo de otra sesión (no tocar desde FKG Scout)

Al momento de este handoff, otra sesión del usuario está construyendo automatización de
**colocación real** para Novibet (betslip/engine, mirror del patrón de Playdoit/Ivibet/Betway, con
guardas de "nunca confirma" igual que el resto del proyecto) en archivos nuevos dentro de
`src/books/novibet/` (no modifica `session.ts`/`feed.ts`). Eso es un proyecto distinto a FKG Scout —
no hay nada que coordinar desde aquí salvo, otra vez, el uso compartido del perfil de Brave (§6).

## 8. Pendiente / decisiones abiertas para quien continúe

1. **Fase 4 — elegir proveedor de estadísticas.** Se iba a investigar API-Football (oficial, pago por
   volumen) vs SofaScore/FotMob (no oficiales, mismo tipo de fragilidad anti-bot que ya dio problemas
   con Novibet) para 4 ligas de prueba: HNL (Croacia), Ekstraklasa (Polonia), 2. Liga (Austria),
   Superliga China. La investigación se interrumpió (un fork se salió de su tarea — ver nota abajo) y
   no se retomó. Mientras tanto, `fkg_scout/estadisticas.py` (`SinProveedor`) deja todo en "N/D"
   honestamente, sin inventar nada — el pipeline completo ya funciona así, falta conectar el proveedor
   real cuando se elija.
2. **Probar el menú interactivo en vivo** (`fkg-scout run` sin flags) — ver §3. *(Lógica cubierta
   offline desde §10; falta solo un smoke en vivo.)*
3. **Probar `refrescar-cuotas` en vivo** contra un `.json` real ya generado. *(Ídem: cubierto
   offline; el `.json` real de la primera corrida no viajó con el repo, está en `.gitignore`.)*
4. Nota aparte, no bloqueante: un fork de investigación de esta sesión se salió de su tarea asignada
   (solo debía buscar proveedores de stats) y por su cuenta escribió gran parte del scaffold inicial
   de `fkg_scout/` + hizo recon duplicado de Novibet usando el mismo perfil de Brave en paralelo — se
   detuvo a tiempo, se revisó todo lo que escribió antes de aceptarlo, y ya se reportó como feedback
   del producto. Se menciona aquí solo por transparencia, no cambia nada de lo documentado arriba (ya
   fue revisado y probado en vivo).

## 9. Archivos clave

| Archivo | Qué es |
|---|---|
| `src/books/novibet/session.ts` | Sesión de navegador real (Brave) contra Novibet, deny-by-default |
| `src/books/novibet/feed.ts` | `listMatches`, `eventMarkets`, `eventMarketsAll` |
| `src/service/scout-server.ts` | Límite HTTP de solo lectura (`/scout/novibet/*`, `/scout/playdoit/*`) |
| `src/cli/scout-serve.ts` | Entry point (`npm run scout:serve`) |
| `docs/novibet.md` §7 | Hallazgos técnicos completos, con ejemplos de payloads reales |
| `fkg_scout/casas.py` | `ScoutClient` — cliente HTTP Python del boundary de arriba |
| `fkg_scout/filtro.py` | Fase 2, scoring determinista editable vía `config/filtro.yaml` |
| `fkg_scout/estadisticas.py` | Fase 4, interfaz + placeholder `SinProveedor` |
| `fkg_scout/salida.py` | Fase 5, genera el markdown + JSON |
| `fkg_scout/cli.py` | Comandos `listar` / `run` / `refrescar-cuotas` |
| `config/filtro.yaml` | Niveles de liga, categorías de mercado relevantes, pesos, umbrales — editable a mano |
| `.env.example` | Variables `QB_SCOUT_*` y `FKG_*` documentadas |

## 10. Continuación (2026-10-16, segunda máquina) — tests offline y dos bugs

Suite Python nueva en `tests_fkg/` (27 tests, <1 s, sin Brave ni Novibet): simula **solo** el HTTP del
scout-server con `respx`, así que pasa por el `ScoutClient` real, el filtro, la salida y el CLI.

```bash
source .venv-fkg/bin/activate   # python3.13 (pydantic 2.14); `pip install -e ".[dev]"`
python -m pytest                # testpaths ya apunta a tests_fkg/
```

Cubre lo que §3 marcaba como no probado: menú interactivo (ventana por número, opción inválida,
`todos`, números fuera de rango, enter = default), `--partidos` fuera del pool, error 502 en mercados
de un partido (queda "descartar" y la corrida sigue) y `refrescar-cuotas` (cambia precios, conserva
filtro/stats/descartados). También verifica que el cliente solo emite `GET /scout/*`.

Bugs encontrados al escribirla (ambos con test de regresión; sin el arreglo fallan 5 tests):

1. **`fkg_scout/filtro.py`: los niveles de liga `1` y `2` puntuaban 0.** YAML parsea `1:`/`2:` como
   `int` y `"1-2":` como `str`; el tier se buscaba siempre como `str`, así que solo `"1-2"` sumaba. En la
   práctica la HNL rankeaba por encima de la Premier League. Ahora se normalizan las claves de
   `pesos.nivel_liga` a `str`.
2. **`fkg_scout/salida.py`: la jornada nunca aparecía en el encabezado.** Solo se leía
   `contexto.jornada` (proveedor de stats, siempre `None` con `SinProveedor`) e ignoraba el
   `tournamentRound` ("Jornada 12") que Novibet sí entrega. Ahora cae a `mercados.tournament_round`.

Nota operativa: la sesión paralela de colocación de Novibet (§7) trabaja en este mismo directorio
(`src/books/novibet/{engine,guard,convert,markets}.ts` sin commitear al momento de escribir esto).
Nada de eso es de FKG Scout; al commitear, agregar solo `fkg_scout/`, `tests_fkg/`, `pyproject.toml`,
`.gitignore` y este doc.

## 11. El comando `jornada` y en qué punto está de verdad (2026-10-16, tercera pasada)

**`jornada`** (en `~/.local/bin`, apunta a `bin/jornada`) corre todo FKG Scout **en segundo plano** y avisa con una
notificación de macOS: levanta el scout-server de Novibet **sin ventana** y con un **perfil propio**
(`.profile-novibet-scout`; ya **no hace falta cerrar Brave**), corre `fkg-scout run --no-interactivo`, apaga lo que
levantó y deja `salidas/AAAA-MM-DD_HHMM.md` + `.json` (y `salidas/ultima.md`). Vuelve al prompt en ~0.1 s y sobrevive a
cerrar la terminal (`nohup` + `caffeinate`).

```
jornada                 hoy, hasta 15 partidos (config/filtro.yaml)      jornada estado   ¿corre? ¿por dónde va?
jornada manana          ventanas: hoy · 12h · 3h · manana · pasado        jornada ver      abre el último markdown
jornada hoy 8           un número = máximo de partidos                   jornada log      últimas líneas del log
jornada hoy --partidos 48494037,48494068                                  jornada parar    cancela la corrida
```

Probado en vivo: `jornada hoy 4` → 3 min, 4 partidos procesados de 122 listados, servidor y Brave apagados al final.
Corrida grande (25 en el pool): ~4 min 13 s.

- **Modo sin ventana**: Cloudflare da 403 al user-agent por omisión de Chrome headless («HeadlessChrome»); con un UA normal y
  `--headless=new` un perfil propio pasa (200, feed de ~1 MB). `NovibetSession` lo hace solo en headless
  (`QB_NOVIBET_USER_AGENT` lo cambia) y `scout-serve` reintenta **con ventana** si el modo sin ventana falla
  (`QB_SCOUT_HEADLESS=0` fuerza ventana; `QB_SCOUT_PROFILE_DIR` cambia el perfil). Si Cloudflare endurece algo, `jornada`
  avisa «Novibet no abrió» y deja el motivo en `logs/scout-server.log`.
- Arreglo menor: lo que el filtro aprobó pero quedó fuera del tope ya no sale como «descartado 100/100»; la sección se llama
  «No procesados» y dice «fuera del tope de N partidos».

**Qué SÍ hace hoy y qué NO** (para no sobreestimarlo):

| Fase | Estado |
|---|---|
| 1. Listar partidos de la ventana (Novibet, orden por popularidad nativa) | ✅ real, en vivo |
| 2. Selección de partidos | ✅ **desde §13: tus 6 criterios** (puntaje X/6 por partido, Nivel 1 / Nivel 2 / descartar) con datos reales. El filtro viejo (nivel de liga + categorías de mercado) quedó solo para excluir por patrón y desempatar |
| 3. Mercados y cuotas completos por partido (10 categorías, nombres en español) | ✅ real, en vivo |
| 4. **Estadísticas de equipos/jugadores** (forma, tiros, córners, xG, bajas, alineaciones, H2H, clima) | ✅ **desde §12**: SofaScore + FotMob (gratis, no oficiales), probado en vivo en ligas grandes y raras. Falta solo «córners generados por jugador» (ninguna fuente gratuita lo da → N/D) |
| 5. Markdown + JSON | ✅ real; con estadísticas reales desde §12 (más árbitro y sede en el contexto) |

O sea: `jornada` entrega cuotas, selección **y** (desde §12) las estadísticas por partido.

## 12. Fase 4 — elección del proveedor de estadísticas (2026-10-16): medido, no opinado

**Prueba.** 6 partidos de hoy a domingo en las ligas que pediste, incluidas las raras: Necaxa–Atlas (Liga MX), Bayern–Leipzig
(Bundesliga), Hajduk–Varaždin (HNL), Lech–Korona (Ekstraklasa), Blau-Weiss Linz–Liefering (2. Liga de Austria) y Shandong–Zhejiang
(Superliga China). Para cada fuente se pidió lo que la plantilla del markdown necesita (últimos 10 partidos con goles, tiros, a puerta,
córners, posesión y xG; goleadores y tiradores; bajas y alineación; posición, descanso, H2H, clima) y se comparó **lo que trae, qué
tan completo es en las ligas raras y si los números son correctos** (cruce contra una segunda fuente independiente).

| Fuente | Costo / acceso | Ligas raras (HNL, Ekstraklasa, 2. Liga AT, CSL) | Qué da | Exactitud medida | Veredicto |
|---|---|---|---|---|---|
| **SofaScore** | gratis, no oficial. Un cliente HTTP suelto recibe 403; su propia web (mismo origen, desde un navegador real) responde 200 | ✅ las cuatro | por partido: **xG**, tiros, a puerta, córners, posesión (en 7–10 de cada 10 partidos con dato; 10/10 en ligas grandes), grandes ocasiones; bajas (baja/duda), alineación prevista, H2H, posición/puntos/forma, árbitro, coordenadas del estadio; goleadores, tiradores y xG por jugador de la temporada | cruzado contra ESPN en 26 partidos: **a puerta 26/26, córners 25/26, posesión 25/26, tiros totales 22/26** (las diferencias son de ±1); además su total de temporada de Necaxa (15 a favor, 23 en contra) coincide con ESPN | ✅ **ELEGIDA para las cifras** |
| **FotMob** | gratis, no oficial; mismo patrón (navegador real) | ✅ | **clima del partido (pronóstico)**, bajas **con motivo** (lesión/suspensión) —más completas que SofaScore en HNL: 3 vs 1 y 5 vs 2 en Hajduk–Varaždin—, alineación prevista, árbitro con su promedio de amarillas/penales, máximo goleador de cada equipo, forma, H2H. Sin xG en ligas menores | no cruzado en cifras (se usa para contexto) | ✅ **ELEGIDA para el contexto** |
| **ESPN (API pública)** | gratis, **sin clave**, HTTP simple | ❌ **no tiene** HNL, Ekstraklasa ni 2. Liga de Austria (sí Liga MX, ligas top y la CSL) | goles, tiros, a puerta, córners, posesión (sumando partido a partido), H2H últimos 5, tabla, goleadores; sin xG, sin bajas, alineación solo cerca del partido | usada como contraste de SofaScore (arriba) | respaldo posible en ligas grandes; no basta sola |
| **Agente que busca en Google** (probado con la herramienta de búsqueda como sustituto) | — | cualquier liga | texto suelto; **sin tiros ni córners**; en Hajduk dio «9 a favor y 3 en contra» (5 partidos) y «16 y 15» (10 partidos, página vieja) cuando los datos reales son **2.3 y 0.7 por partido**; no halló bajas ni alineación del partido; el H2H era de 2019–2026 sin fecha clara | ❌ cifras contradictorias y desactualizadas | ❌ no sirve como fuente de cifras; a lo sumo noticias |
| **Gemini / DeepSeek por API** | requieren clave (hoy **no hay ninguna** en `.env`) | — | sin datos en vivo salvo que la propia API busque (Gemini con búsqueda sí; DeepSeek no) | ⚠️ **NO PROBADO** (sin claves). Por diseño, un modelo sin datos en vivo **inventa** cifras de «últimos 10 partidos» | pendiente: ver abajo |
| FBref, WhoScored | gratis | — | — | Cloudflare las bloquea (403) y no se sortea | ❌ descartadas |
| TheSportsDB | clave de prueba | — | sin estadísticas en el plan gratis | — | ❌ descartada |
| **API-Football** | de pago, ver el precio arriba | ✅ | oficial | — | ⏭ la prueba de la próxima semana |

**Decisión.** **SofaScore para las cifras (incluido xG) + FotMob para el contexto**, ambos gratis, con la unión de bajas de las dos
(el mismo jugador sale una sola vez, «FotMob + SofaScore»). Los modelos de lenguaje y el agente de búsqueda **no** son fuente de
cifras; si luego se quiere un resumen de noticias, es una capa opcional **encima** de estos datos, no un reemplazo.

**Cómo funciona** (`fkg_scout/proveedores/`, activo por omisión; `FKG_STATS_PROVIDER=ninguno` lo apaga):
- El scout-server (Node) tiene ahora `GET /scout/web?site=sofascore|fotmob&path=…`: un lector **de solo lectura con lista blanca**
  de rutas (`src/service/scout-web.ts`) que abre una pestaña en la misma ventana sin cabeza y hace `fetch` de mismo origen. Python
  solo habla HTTP con él (sigue sin importar Playwright).
- Emparejar el partido: se busca cada equipo por nombre y se confirma con el **rival y la hora**; «Necaxa» no se confunde con «Necaxa
  U21». Si las dos fuentes llaman distinto al rival («Liaoning Shenyang Urban» / «Liaoning Tieren», «Dalian Young Boy» / «Dalian
  Yingbo»), se acepta por el equipo ancla que coincide casi exacto + la hora + una palabra en común, y **queda avisado** en el
  markdown. Si el club no aparece buscando «Shenzhen Peng City FC», se repite sin el «FC».
- «Últimos 10» = los 10 partidos terminados más recientes **de todas las competiciones**; cada promedio dice en cuántos había el dato
  («xG 8/10»). Nada se rellena: un dato que la fuente no trae sale **N/D**. El xG por jugador solo aparece si la fuente lo da.
- Una fuente que falla no tumba la corrida: lo que dependía de ella queda N/D y la razón sale en «Fuentes y datos faltantes».
- En el markdown se añadieron **árbitro** (con su promedio de tarjetas y penales: mueve esos mercados) y **sede** al contexto, y la
  cobertura de datos por partido.

**Resultado en vivo** (ligas raras de mañana, Novibet → fuentes): **6 de 6 con 96–100 % de cobertura** de campos, ~5 s por partido
(el primero ~17 s por el arranque). Los dos de la CSL con nombres distintos se emparejaron por el equipo ancla. Una jornada de 8
partidos de ligas grandes tardó **6 min** en total (casi todo es leer los mercados del pool de Novibet; las estadísticas suman ~1.5 min).

**Límites honestos.**
- Son fuentes **no oficiales**: sus términos pueden no permitir un uso automatizado intensivo, pueden cambiar de ruta o endurecer el
  anti-bot (por eso la prueba de pago de la próxima semana). Se lee poco y despacio (una petición a la vez por sitio, 150 ms de pausa,
  caché de 5 min).
- **Córners generados por jugador: N/D** (ninguna fuente gratuita lo publica; no se estima).
- La alineación «prevista» no es la confirmada: se publica cerca del partido; el campo dice «no publicadas aún» mientras tanto.
- El filtro de la Fase 2 corre **antes** de pedir estadísticas (son ~30 llamadas por partido) y no usa la cobertura; si se quisiera,
  habría que pedirlas para todo el pool.
- Para **probar Gemini/DeepSeek** hace falta una clave en `.env` (`GEMINI_API_KEY` o la de NVIDIA, ver `docs/nvidia-llm-gratis.md`);
  con ella se comparan sus respuestas contra estas mismas cifras. Dime cuándo la tengas.

**Herramientas de esta investigación**: `tools/research/site_json.mjs` (consulta JSON de mismo origen con Brave sin ventana) y
`tests_fkg/test_proveedor_web.py` (48 pruebas con respuestas reales grabadas de las dos fuentes en `tests_fkg/fixtures/web/`).

## 13. La selección de partidos ahora usa TUS 6 CRITERIOS (2026-10-16)

**Aclaración de lo que viste en §12.** «Ligas raras» (HNL, Ekstraklasa, 2. Liga de Austria, Superliga China) era **solo mi conjunto
de prueba** para comparar fuentes de estadísticas: los elegí a propósito, no los seleccionó ningún filtro. Y lo que **sí** decidía qué
partidos entraban a una jornada era el filtro viejo de la Fase 2 (nivel de liga + cuántas categorías de mercado trae Novibet), **no tu
prompt de 6 criterios**, ni el markdown dejaba puntaje por partido. Eso ya cambió.

**Flujo nuevo** (`fkg-scout run`, y por lo tanto `jornada`):
1. Se listan los partidos de la ventana y se **excluyen por patrón** los que no son de interés (femenil `(F)`, juveniles `Sub-21`/`U19`,
   amateur, **virtuales `SRL`** —Novibet lista una «Simulated Reality League» con partidos que no existen—). No gastan ninguna llamada.
2. Se **evalúa cada uno** con tus 6 criterios, con datos reales: mercados de Novibet + estadísticas de SofaScore/FotMob (§12). Por
   omisión **todos** los de la ventana, hasta 60 por popularidad de Novibet (`pool` en `config/filtro.yaml`; `--pool destacados` o
   `--max-evaluar N` lo cambian). Si Novibet no ofrece ni goles ni córners, se descarta sin pedir estadísticas (ahorra la mayoría del tiempo).
3. Veredicto por número de ✅, con tus umbrales (editables): **≥5 → 🟢 Nivel 1** «vale la pena analizar en profundidad» ·
   **3-4 → 🟡 Nivel 2** «analizar con cautela» · **≤2 → 🔴 descartar**.
4. **Entran a la jornada** (análisis a fondo) los Nivel 1 **y** Nivel 2, por puntaje, hasta el máximo (`--max`, 15 por omisión).
   Lo demás queda listado con su puntaje y su motivo. `--partidos id1,id2` fuerza partidos concretos aunque no pasen.
5. El markdown trae, **arriba, el resumen por niveles** (como tu ejemplo: partido, hora CDMX, **«Puntaje de criterios: 5/6 ✅»** y
   «¿Por qué?»), y en cada partido procesado su **tabla de los 6 criterios** (✅/❌ + nota) y el puntaje en el encabezado. El JSON
   trae lo mismo (`criterios`). Corrida real de hoy: 60 evaluados en ~4 min (🟢 7 · 🟡 16 · 🔴 37).

**Cómo se mide cada criterio** (un criterio es ✅ si cumple todas sus preguntas **medibles**; lo no medible no cuenta a favor ni en contra):

| # | Criterio | Qué se mide y con qué | Umbral (editable) | Lo que NO es medible |
|---|---|---|---|---|
| 1 | Cobertura estadística | ¿Hay tiros, tiros a puerta y córners de **ambos**? ¿≥5 partidos de los últimos 90 días con los tres datos, en cada equipo? (SofaScore) | 5 partidos / 90 días | — |
| 2 | Estabilidad de alineación | ¿Hay alineación publicada (prevista o confirmada)? ¿Falta alguna baja **confirmada** de un jugador clave (top-3 de goles/tiros a puerta del equipo)? Una **duda** se menciona pero no resta. | — | que la prevista tenga «>80 % de certeza» (la fuente no lo da; se acepta la prevista) |
| 3 | Estilo definido | Goles por partido de **cada** equipo (a favor + en contra) **>2.5** y córners por partido (a favor + en contra) **>8.0**, últimos 10 | 2.5 goles · 8.0 córners (estricto: 2.5 exacto no pasa) | que el estilo sea «claro y consistente» (subjetivo) |
| 4 | Historial | ¿≥2 enfrentamientos previos? (SofaScore) | 2 | que el contexto del H2H sea «comparable» |
| 5 | Mercados | Novibet ofrece goles totales 1.5/2.5/3.5, córners 7.5/8.5/9.5 y tiros a puerta por jugador 0.5/1.5 (en Novibet «1+» y «2+»); y las cuotas no están infladas (**proxy** de «liquidez/no manipuladas»: margen de la casa en el 1X2 ≤12 % y en el total de 2.5 ≤10 %) | líneas, 12 % / 10 % | la liquidez real (no hay volumen público; el margen es un indicador, no una prueba) |
| 6 | Factores externos | ¿Hay clima (FotMob), fatiga (días de descanso de ambos) y contexto competitivo (posición en la tabla de ambos)? | — | viaje, derbi/eliminatoria |

- **Exclusión de lo que no te interesa**: el patrón se revisa sobre región, competición **y nombres de equipo** (`descartar.patrones`).
- **Sé flexible**: si quieres que «tiros a puerta por jugador» informe pero no bloquee el criterio 5, quítalo de
  `criterios.mercados.obligatorios` en `config/filtro.yaml`. Los demás umbrales también viven ahí.
- **Honestidad de los datos**: si la fuente no trae algo, sale **N/D** y el criterio lo trata como «no» (si la pregunta se puede responder)
  o «no medible» (si no); nada se estima. Con `FKG_STATS_PROVIDER=ninguno` casi todo cae a ❌ y la selección se vuelve inútil.
- **Se evalúa antes de elegir**, así que ahora cada jornada pide estadísticas de decenas de partidos (no solo de los ~15 elegidos); por
  eso el tiempo subió, pero sigue siendo cuestión de minutos en segundo plano.

---

## 14. El markdown ahora sale en el formato de tu «oro» (2026-10-16)

Después de elegir los partidos (§13), cada partido procesado se escribe **igual que el análisis que pegabas en tu prompt**: las
secciones 1-4 (datos de equipos, jugadores clave, contexto, mercados y cuotas). El veredicto y los parlays (sección 5) siguen siendo
tuyos: es lo que haces tú con tu prompt después.

**Regla fija: todas las cuotas en decimal** (`1.46`, `13.25`, `1.001`, `501.00`), nunca americano. Se imprimen con los mismos decimales que
muestra Novibet (2, o 3 cuando el decimal real lo necesita, p. ej. `1.001`). La web de Novibet también se puede dejar en decimal con el
engranaje de ajustes; el código no depende de eso (el feed ya trae el precio decimal). En el lado TypeScript la central es `formatOdds`
(`src/altenar/odds.ts`; `QB_ODDS_FORMAT=american|both` solo si algún día lo quieres de vuelta).

**Qué trae cada sección y de dónde sale**

| Sección | Contenido | Fuente |
|---|---|---|
| 1. Datos de equipos | goles a favor/en contra, tiros, tiros a puerta, posesión, xG, **córners a favor / en contra (Promedio total)** por equipo | SofaScore (últimos partidos) |
| 2. Jugadores clave | máximos goleadores **por equipo** con **goles/90'** y **tiros a puerta/90'** (con minutos jugados; solo ≥270 min para que 1 gol en 100 min no dé 0.9/90'); **bajas con su motivo y su impacto** (⚠ si es de los máximos goleadores/tiradores) | SofaScore (temporada por jugador) + FotMob (motivo de la baja) |
| 3. Contexto | jornada, posición en la tabla, descanso, **H2H de los últimos 5 cruces** (sin amistosos, con marcadores vistos desde el local de ESTE partido, promedio de goles y de córners), clima, árbitro, sede, alineación (prevista/confirmada) | SofaScore + FotMob |
| 4. Mercados y cuotas | **solo los relevantes**, agrupados como Novibet y con su **«Prom.»** (lo que Novibet muestra junto al mercado: p. ej. goles 2.8, córners 10.3); líneas en orden ascendente; remates a puerta **solo de los jugadores clave** (`1+` = más de 0.5, `2+` = más de 1.5) | Novibet |

Los mercados de la sección 4 se editan en `config/filtro.yaml → salida.relevantes` (y `salida.jugadores`). `salida.mercados: todos`
vuelca los ~100 mercados del partido (~50 KB: no cabe en un prompt, solo sirve para revisar).

**Archivos** (`salidas/`): `AAAA-MM-DD_HHMM.md` (corrida completa: resumen por niveles + tabla de criterios + todos los partidos),
`.json` (lo mismo estructurado) y, nuevo, **un archivo por partido** en `salidas/AAAA-MM-DD_HHMM/NN_equipo-vs-equipo.md`, sin la tabla de
criterios ni las fuentes (solo el puntaje en el título): listo para pegar tal cual en tu prompt de análisis.

**Lo que sigue saliendo como N/D (no es un fallo: ninguna fuente gratuita lo da)**
- **Córners generados por jugador** (tu «Jugadores con más córners generados»): no existe en SofaScore/FotMob gratis; sale `N/D`.
- **Estilo «claro y consistente»**, **alineación con >80 % de certeza**, **derbi/viaje**: subjetivos o sin dato; no cuentan ni a favor ni en contra (§13).
- Si una fuente se cae, quedan los totales por equipo, se avisa en las notas y **nada se inventa**.
- Con pocos minutos de un jugador (<270) no se calcula su por-90 (se omite en vez de dar una tasa engañosa).

**Pruebas**: `tests_fkg/test_salida.py` (decimal, filtro de mercados, Prom., por-equipo, impacto de bajas, archivo por partido, por-90
con minutos, H2H sin amistosos, fuente caída) y `tests/unit/novibet-feed.test.ts` (título completo del jugador y «Prom.»).

**Dos bugs que solo salieron al correr `jornada` de verdad (ya corregidos, con prueba de regresión)**
1. El paso de detalle (por-90 y últimos 5 cruces) corría **después** de cerrar el cliente HTTP y fallaba en los 15 partidos
   («client has been closed»); los datos caían en silencio a los totales de la temporada. Ahora corre dentro del cliente y la prueba de la CLI
   usa un proveedor que pide por ese mismo cliente.
2. SofaScore **suma los penales de la tanda en `current`** (Boca–Talleres de copa: `current 9-8` = `display 1-1` + penales 8-7). Eso inflaba el
   promedio de goles de los H2H **y** los goles a favor/en contra de cada equipo (que alimentan tu criterio 3, «estilo»). Ahora se usa
   `display` (marcador real, con tiempo extra y sin penales), luego `normaltime`, luego `current`.

## 15. Los «principales» de Novibet deciden de qué partidos se piden estadísticas (2026-10-21)

**Qué cambió.** Antes, `jornada` pedía estadísticas (SofaScore + FotMob) de **hasta 60 partidos** solo para elegir con tus 6 criterios cuáles
analizar a fondo (§13). Ahora, por omisión (`pool.modo: principales` en `config/filtro.yaml`), **la lista la da Novibet** y ese paso de
selección se salta:

1. Se leen los «principales» de Novibet (recon en vivo de hoy, `tools/research/novibet-principales-recon.mts`):
   - el carrusel **«Partidos Populares de Fútbol»** de la portada (~12 partidos que la casa elige, de varios días):
     `GET /spt/feed/marketviews/location/v2/4324/4807908/`;
   - las **«Competiciones populares»** del menú de fútbol (`isPopular`: Liga MX, Expansión MX, Champions, Libertadores, Sudamericana,
     Premier, LaLiga, Serie A, Bundesliga, Ligue 1, Primeira, Brasileirao, MLS, Liga Profesional):
     `GET /spt/feed/navigation/coupon/v2/4324/4372606`. Su id no es el `competitionId` del listado diario: se cruzan por región + nombre.
2. De la ventana (`hoy`, `12h`, `manana`…) entran **solo** esos partidos (primero los del carrusel, en su orden), menos los excluidos por
   patrón (femenil, Sub-21, virtuales SRL…). Ruta nueva del scout-server: `GET /scout/novibet/principales`.
3. Se piden mercados y estadísticas **solo de ellos** y **entran todos** a la jornada (hasta `max_partidos_default`), salvo los que no traen
   ni goles ni córners. Tus 6 criterios se siguen calculando con los mismos datos y salen en el markdown **como información** (no descartan).
4. Si Novibet no tiene principales en la ventana (o la ruta falla), cae solo a `todos` con tus 6 criterios, y lo avisa.

**Medido hoy (2026-10-21, ventana `hoy`)**: 41 partidos vigentes → 8 principales (5 de Liga MX, Libertadores, Sudamericana, MLS) en vez de
evaluar 60. Menos llamadas a SofaScore/FotMob y una corrida mucho más corta.

`--pool todos` (o `modo: todos` en el YAML) vuelve al flujo de §13. Pruebas: `tests_fkg/test_cli.py` (4 nuevas: solo se consultan los
principales, entran aunque los criterios digan descartar, sin goles/córners no entran, vacío → `todos`) y `tests/unit/novibet-feed.test.ts`
(payloads reales del carrusel y del menú).
