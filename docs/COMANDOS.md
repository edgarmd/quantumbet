# Comandos · QuantumBet

Todos los comandos, por sección. Se escriben en la carpeta del proyecto (`qb`, `bet` y `jornada` funcionan desde cualquier
carpeta tras `npm link`; sin eso: `npm run qb -- <args>` o `npx tsx src/cli/qb.ts <args>`). `qb --help` imprime la lista corta.

**Consultas vs. acciones:** las consultas (`qb bets`, `qb picks`, `qb odds`…) leen SQLite directo y no necesitan el servicio
encendido. Las acciones (`qb next`, `bet`, la UI de tickets…) usan el HTTP local del servicio vivo o, si no hay, arrancan el
motor en el propio comando.

Índice: [1. Encender y apagar](#1-encender-y-apagar) · [2. Primera vez](#2-primera-vez-sesiones-y-2fa) ·
[3. Plan del día](#3-plan-del-día) · [4. Bot de Telegram](#4-bot-de-telegram-chat) ·
[5. Apuestas manuales](#5-apuestas-manuales-playdoit-novibet-ivibet-betway) · [6. Registro y picks](#6-registro-picks-y-estadísticas) ·
[7. Canales de Telegram](#7-canales-de-telegram-cuenta-de-solo-lectura) · [8. Mercados y cuotas](#8-mercados-cuotas-y-alias) ·
[9. Jornada y fútbol](#9-análisis-de-partidos-jornada-y-explorador-de-fútbol) · [10. IA](#10-ia-medir-y-entrenar) ·
[11. Pruebas y diagnóstico](#11-pruebas-rendimiento-y-diagnóstico) · [12. `.env`](#12-interruptores-del-env)

---

## 1. Encender y apagar

| Quieres… | Comando |
|---|---|
| **Prender el servidor completo** (Telegram + IA + motor + HTTP en http://127.0.0.1:8787) | `npm start` (= `qb run`) · apagar: `Ctrl+C` |
| Sin Telegram o sin navegador | `qb run --no-telegram` · `qb run --no-browser` |
| Solo motor + HTTP (sin Telegram) | `qb serve` (= `npm run serve`) |
| Dejarlo 24/7 como servicio de macOS (arranca solo con la Mac) | `tools/service.sh install` |
| Ver si está vivo | `qb status` · `tools/service.sh status` |
| Reiniciar (p. ej. tras `git pull`) · parar · volver a prender | `tools/service.sh restart` · `stop` · `start` |
| Quitar el servicio 24/7 | `tools/service.sh uninstall` |
| Ver qué está haciendo | `tools/service.sh logs` (o `logs/qb-run-sesion.log`) |
| Freno de emergencia (deja de preparar apuestas) | `qb pause` · `qb resume` (en el bot: `/pausar` · `/reanudar`) |

> No corras `npm start` a mano con el servicio 24/7 encendido: comparten la sesión de Telegram y el perfil de Playdoit.
> Más en [operacion-24-7.md](operacion-24-7.md).

---

## 2. Primera vez: sesiones y 2FA

| Quieres… | Comando |
|---|---|
| Instalar | `npm ci && npx playwright install chromium` · `cp .env.example .env` · `npm link` |
| Sesión de Telegram de QuantumBet (solo lectura) | `qb telegram login` |
| Sesión de Playdoit en la ventana del motor (inicias tú, a mano) | `qb login` (= `npm run login`) |
| Estado del 2FA para «Apostar» | `qb 2fa` |
| **Crear el 2FA** (clave + QR para Google Authenticator) | `qb 2fa setup` |
| Reemplazar la clave (invalida la anterior) | `qb 2fa setup --force` |
| **Ver el QR otra vez** (otro teléfono / reinstalaste el autenticador; no cambia la clave) | `qb 2fa qr` |
| Código actual (para comparar con tu app) | `qb 2fa code` |

La clave vive en `data/2fa.secret` (por máquina, fuera de git). Tras `setup` reinicia el servicio. Detalle:
[apostar-con-el-bot.md](apostar-con-el-bot.md).

---

## 3. Plan del día

Casas, carpeta de Telegram, canales silenciados y montos (`data/plan.json`). Sin `--siempre` = solo hoy; `--dia mañana|AAAA-MM-DD`
para otro día.

| Terminal | Bot | Qué hace |
|---|---|---|
| `qb plan` | `/plan` | Ver el plan de hoy |
| `qb plan casas playdoit,novibet [--siempre]` | `/casas playdoit,novibet [siempre]` | En qué casas buscar |
| `qb plan carpeta Principal [--siempre]` | `/carpeta Principal [siempre]` | De qué carpeta de Telegram leer canales |
| `qb plan silenciar "Rey Analista" [--dia hoy]` | `/silenciar rey analista [hoy]` | Ese canal deja de avisar (para siempre, o solo hoy) |
| `qb plan activar "Rey Analista"` | `/activar rey analista` | Vuelve a avisar |
| `qb plan limpiar [--dia …]` | — | Borra lo de ese día |
| `qb plan monto 20` · `qb plan stakazo 150` | — | Monto normal (alto = ×1.5) y monto de stakazo |

Más en [plan-del-dia.md](plan-del-dia.md).

---

## 4. Bot de Telegram (chat)

Con el servidor prendido (`npm start` o el servicio 24/7). `/ayuda` (o `/start`) muestra esta lista en el chat.

### Comandos

| Comando | Qué hace |
|---|---|
| `apuestas` (tal cual, o `/menu`) | Menú: apuestas del día, del mes o todo el historial |
| `/hoy` · `/hoy ids` | Registro del día (últimas 20; `ids` muestra los id) |
| `/estado` | Salud del sistema, banca, PnL día/semana, modo remoto |
| `/fallidas` | Las no disponibles y errores (últimas 10) |
| `/verificar` | Busca resultados de las apuestas terminadas |
| `/picks` | Lista de picks con resultado + botón **🔎 Verificar resultados** (SofaScore) |
| `/resultado <id> ganada\|perdida\|nula` | Marcar un resultado a mano |
| `/canales` | Récord de cada canal y el monto que le toca |
| `/siguiente` | Liberar el cupón de Playdoit (pasar a la siguiente) |
| `/preparar <id>` · `/descartar <id>` | Preparar o tirar una apuesta en revisión |
| `/pausar` · `/reanudar` | Freno de emergencia |
| `/plan` · `/casas` · `/carpeta` · `/silenciar` · `/activar` | Plan del día (ver [§3](#3-plan-del-día)) |
| `/remoto on\|off` | Confirmar todo desde Telegram cuando no estás frente a la Mac |
| `/practicar 5` · `/practicar <id>` | Repite los últimos n picks de hoy (máx. 15) o ese pick, para calificarlos (no cuentan en estadísticas) |
| `/aprendizaje` | Cuántas alertas calificaste y qué correcciones ya usa |

### Botones de las alertas

- **Casa** → **monto** → el bot arma el cupón en esa casa → tú das «Apostar».
- Con `QB_ALLOW_PLACEMENT=1` en Playdoit: **✅ Apostar** → escribes tu código 2FA → el bot da el clic (validando que el cupón
  sea exactamente el que aprobaste). Las demás casas siempre son manuales.
- **👍 Bien leído** / **👎 Mal leído** → con 👎 escribes cómo era (tienes 10 min); se usa desde el siguiente pick.
- En revisión (🟡): **Preparar · Playdoit + Novibet** o **Descartar**. Otros: ✅ Preparar · ❌ Descartar · ⏭ Liberar cupón ·
  🔁 Reintentar · 🔇 silenciar canal.

### Mandar un pick de prueba por el flujo real

`qb telegram simulate --text "América gana" [--channel "Nombre"]` mete ese texto en el flujo de `qb run` como si lo mandara un
canal (tarjeta, botones, 2FA y clic reales si `QB_ALLOW_PLACEMENT=1`). Queda como canal «Prueba manual (CLI)» y no mezcla
estadísticas. Necesita el servidor prendido.

---

## 5. Apuestas manuales (Playdoit, Novibet, Ivibet, Betway)

| Quieres… | Comando |
|---|---|
| **Pegar tu lista y meterla en Novibet, Playdoit o las dos** (una por línea o la tabla de un tipster; si un equipo es ambiguo te deja elegir el partido; mismo partido = Bet Builder / «Crear apuesta») | `npm run novibet:ui` → http://127.0.0.1:8790 (para Playdoit, con el servidor prendido) |
| Otro puerto o perfil | `npm run novibet:ui -- --port=8791 --profile=.profile-novibet` |
| Página web para armar tickets (Playdoit, Ivibet, Betway) | con el servidor prendido: http://127.0.0.1:8787 |
| Menú en la terminal: sencilla o parlay | `bet` (= `qb apostar`) |
| Sin preguntas | `qb apostar parlay "Atlas +0.5" "América gana" --monto 50 --casa playdoit` |
| **Buscar y armar en Novibet desde la terminal** (Novibet solo se usa si se pide por nombre) | `qb apostar parlay "Necaxa gana" "Pumas más de 0.5 goles" --casa novibet` |
| Solo cotizar en Novibet (no toca el cupón) | `npx tsx tools/novibet_cotizar.mts parlay "Necaxa gana" "Pumas más de 0.5 goles" --monto 10` |
| Solo mirar cuotas en todas las casas | `qb apostar parlay "…" "…" --casa ver` |
| Que la IA lea un texto de tipster y lo prepare | `qb prepare --text "Monterrey ML +100"` (`--dry` = solo leer) |
| Preparar desde un JSON | `qb prepare examples/bet-soccer-total.json` (o `npm run prepare-bet -- <archivo.json> [--keep-open]`) |
| Liberar el cupón de Playdoit | `qb next` (bot: `/siguiente`) |

`--casa`: `playdoit`, `ivibet`, `betway`, `novibet` (varias con coma), `todas` (= Playdoit + Ivibet + Betway) o `ver`.
`--sport soccer|basketball|…` si no es fútbol. **Nunca confirma ni gasta**: el clic final de «Apostar» es tuyo.

### Cómo escribir las selecciones (`bet` / `qb apostar`)

```text
$ bet
QuantumBet · armar una apuesta
  1) Apuesta sencilla
  2) Parlay (combinada)
  0) Salir
Opción: 2
Escribe cada selección y Enter… Línea vacía para terminar:
  - Fluminense vs Palmeiras más de 0.5 goles
  - Atlas +0.5
  -
Monto en MXN (Enter = sin monto): 100
```

- **Sin modelo de lenguaje** (sin costo): el equipo es lo que va antes de la primera palabra de mercado
  (`más/menos/over/under/gana/total/goles/córners/+1.5`…). Con un solo equipo se busca su partido más próximo; con `A vs B` el
  partido es explícito. Código: `src/cli/ticket-text.ts`.
- `Palmeiras menos de 3.5 goles` = goles *del equipo*; `Palmeiras vs Flamengo más de 2.5 goles` = total del partido.
- También entiende `Fluminense rango 1-3 goles` / `entre 1 y 3 goles`, `over 0.5 y under 3.5 goles` y la misma apuesta dicha
  dos veces con `o bien` (se comprueba que coincidan).
- Errores de tipeo en equipos: propone los que sí juegan pronto y lo confirmado se recuerda como alias. Si el equipo tiene varios
  partidos próximos, pregunta cuál (Enter = el más próximo).
- Lo que el catálogo no tiene no se sustituye: córners/tarjetas *por equipo* no existen; escribe
  `Palmeiras vs <rival> más de 9.5 córners`.
- Mismo partido en un parlay: en `bet` solo Novibet lo junta (Bet Builder); en las demás casas avisa y no arma nada a medias.
  (La UI de Novibet y las alertas del bot sí usan «Crear apuesta» en Playdoit.)
- Tras la comparación pregunta `Enter = todas · p · i · b · n`. Deja la terminal abierta mientras confirmas; `Enter` vacía los
  cupones y sale, `Ctrl+C` sale.
- Con el servidor prendido, `bet` usa su ventana de Playdoit (no abre otra). Si el servidor es de una versión anterior:
  `tools/service.sh restart`. `QB_DEBUG=1` muestra el detalle de un error.

Más: [novibet.md](novibet.md) · [casas-de-apuestas.md](casas-de-apuestas.md) · [parlays.md](parlays.md).

---

## 6. Registro, picks y estadísticas

| Quieres… | Comando |
|---|---|
| Apuestas de hoy / de un día | `qb bets` · `qb bets 2026-10-22` · `qb bets ayer` (`--ids` muestra los id) |
| Detalle de una (piernas, cuotas, alternativas, tiempos) | `qb bet <id>` |
| Las que fallaron, en revisión o no estaban | `qb failed [fecha]` |
| Todos los picks con ✅ ❌ ↩️ ⏳ | `qb picks` (`--desde 2026-10-01`, `--canal "Dm7"`, `--csv`) |
| Calificar los terminados con SofaScore (gratis) | `qb picks verificar --desde 2026-10-01` (`--limit 60`) |
| Marcar uno a mano | `qb picks marcar <id> ganada\|perdida\|nula` (bot: `/resultado …`) |
| Importar resultados desde CSV | `qb picks importar picks.csv` |
| Releer picks viejos con la IA | `qb picks releer --desde 2026-10-01` |
| Récord por canal, racha y stake típico | `qb canales` · `qb canales --csv [--desde D]` (→ `salidas/canales-<mes>.csv`) |

---

## 7. Canales de Telegram (cuenta de solo lectura)

| Quieres… | Comando |
|---|---|
| Listar chats (archivados incluidos) | `qb telegram chats [--buscar X] [--carpeta X]` |
| Ver carpetas | `qb telegram folders` |
| Monitorear / dejar de monitorear (marca local, por id) | `qb telegram enable <id>…` · `qb telegram enable --carpeta X` · `qb telegram disable <id>…` |
| Práctica con historial (nunca coloca) | `qb telegram test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--slip] [--no-llm] [--no-resolve] [--save-fixtures DIR]` |
| Pick de prueba por el flujo real | `qb telegram simulate --text "…" [--channel "Nombre"]` |
| Formatos de tipster | `qb telegram patterns` · `approve <id>` · `reject <id>` |
| Lista blanca de operaciones de Telegram | `qb telegram safety` |

Más en [telegram.md](telegram.md).

---

## 8. Mercados, cuotas y alias

| Quieres… | Comando |
|---|---|
| Cómo entiende una frase | `qb normalize "Flamengo más de 2.5 tiros al arco" --sport soccer [--home A --away B] [--market "…"]` |
| Mercados que soporta (con typeIds) | `qb markets [soccer\|tennis\|basketball…]` |
| Historial de cuotas de un partido | `qb odds "Flamengo"` · `qb odds <eventId>` |
| Equivalencias sugeridas / todas | `qb aliases pending` · `qb aliases list` |
| Aprobar / rechazar | `qb aliases approve <id> [--target '{…}']` · `qb aliases reject <id>` |
| Agregar una | `qb aliases add "Línea de gol" --scope market --sport soccer --target '{"kind":"total"}'` |

---

## 9. Análisis de partidos (Jornada) y explorador de fútbol

| Quieres… | Comando |
|---|---|
| Correr la jornada de hoy en segundo plano (avisa al terminar) | `jornada` |
| Otra ventana / máximo de partidos | `jornada manana` (hoy · 12h · 3h · manana · pasado) · `jornada hoy 8` |
| Partidos concretos | `jornada hoy --partidos 48494037,48494068` |
| ¿Cómo va? · abrir el resultado · log · cancelar | `jornada estado` · `jornada ver` (`--ruta`) · `jornada log` · `jornada parar` |
| FKG Scout directo | `fkg-scout run` (menú) · `fkg-scout run --ventana hoy --max 15 --no-interactivo` · `fkg-scout listar --ventana 12h` · `fkg-scout refrescar-cuotas salidas/<archivo>.json` |
| Servidor de solo lectura para FKG Scout | `npm run scout:serve` (puerto 8788) |
| Explorador de fútbol de Playdoit | `qb football events [--date D] [--days 2] [--league X] [--top 40] [--all] [--explain] [--live] [--json\|--csv]` |
| Exportar eventos + cuotas | `qb football export --date D [--days 1] [--csv]` |

Resultados en `salidas/` (`salidas/ultima.md` = la última). Más en [jornada.md](jornada.md) y [football-events.md](football-events.md).

---

## 10. IA: medir y entrenar

| Quieres… | Comando |
|---|---|
| Precisión de la IA con ejemplos etiquetados | `npm run llm:eval` |
| Filtro gratis / de pago / ruido | `npm run llm:clasificador` |
| Repasar interpretaciones guardadas con las reglas actuales (sin modelo) | `npx tsx tools/llm/repasar.ts [--desde 2026-10-21] [--avisa]` |
| Entrenar desde el bot | 👍/👎 en cada alerta · `/practicar n` · `/aprendizaje` |

Las correcciones van a `data/feedback.jsonl`. Más en [ia-gratis.md](ia-gratis.md).

---

## 11. Pruebas, rendimiento y diagnóstico

| Quieres… | Comando |
|---|---|
| Pruebas unitarias (sin red) · en modo watch | `npm test` · `npm run test:watch` |
| Integración (API en vivo, solo lectura) · e2e | `npm run test:integration` · `npm run test:e2e` |
| Tipos · compilar | `npm run typecheck` · `npm run build` |
| Latencias y errores | `qb report [--days 7]` (= `npm run report`) |
| Benchmark contra el sitio real (sin sesión, colocación bloqueada) | `qb bench [n] [--parlay 3]` (= `npm run bench`) |
| Refrescar fixtures | `npm run fixtures:refresh` · `npm run fixtures:markets` |
| Abrir Ivibet en su perfil (login a mano, captura las llamadas del cupón) | `npx tsx tools/ivibet-session.ts` |
| Buscar un ticket en Betway / 1xBet (solo lectura) | `npx tsx tools/betway-ticket.ts --home Puebla --away Leon --market total --side over --line 2.5` (igual con `tools/onexbet-ticket.ts`) |
| Diagnósticos varios | `tools/debug/*.ts` (`npx tsx tools/debug/<archivo>.ts`) |
| Ver el error completo de cualquier comando | `QB_DEBUG=1 qb …` |

---

## 12. Interruptores del `.env`

| Variable | Qué hace |
|---|---|
| `QB_BLOCK_PLACEMENT=1` | Bloqueo de red: nada puede colocar una apuesta (por defecto) |
| `QB_ALLOW_PLACEMENT=1` | Deja que el bot dé el clic de «Apostar» **solo en Playdoit**, tras tu botón + 2FA (apagado por defecto) |
| `GEMINI_API_KEY` | IA gratis para leer picks |
| `QB_CAFFEINATE=0` | No evitar que la Mac se duerma |
| `QB_SCOUT_HEADLESS=0` | La jornada con ventana visible |

Lista completa y comentada en `.env.example`.
