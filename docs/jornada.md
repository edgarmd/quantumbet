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
2. **Probar el menú interactivo en vivo** (`fkg-scout run` sin flags) — ver §3.
3. **Probar `refrescar-cuotas` en vivo** contra un `.json` real ya generado.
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
