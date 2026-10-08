# CLI (`qb`)

Una sola entrada, sin frameworks. **Las consultas leen SQLite directamente** (no hace falta el proceso
vivo; WAL permite leer mientras `qb run` escribe). **Las acciones** usan el HTTP local del proceso vivo o,
si no hay ninguno, arrancan el motor en el propio comando.

```bash
npm link            # instala `qb` y `quantumbet` en el PATH (o usa `npm run qb -- <args>`)
qb --help
```

## Sistema

| Comando | Qué hace |
|---|---|
| `qb run` | Proceso 24/7: Telegram + intérprete + motor + HTTP (`--no-telegram`, `--no-browser`) |
| `qb serve` | Motor + HTTP, sin Telegram |
| `qb status` | Motor, navegador, sesión de Playdoit, cupón retenido, Telegram, banca, resumen del día |
| `qb login` | Abre el perfil del navegador para que inicies sesión en Playdoit |
| `qb telegram login` | Crea la sesión propia de QuantumBet en Telegram (solo lectura; ver [telegram](telegram.md)) |
| `qb telegram chats [--buscar X] [--carpeta X]` · `folders` · `enable <id>…` · `enable --carpeta X` · `disable <id>…` | Lista tus chats (todos, archivados incluidos) y elige los monitoreados por id (marca local) |
| `qb telegram test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--slip] [--no-llm] [--save-fixtures DIR]` | Práctica con historial: MESSAGE → CLASSIFICATION → BET → PLAYDOIT, sin colocar |
| `qb telegram patterns [approve\|reject <id>]` · `qb telegram safety` | Formatos de tipster · lista blanca de operaciones |

## Apuestas

### `bet` / `qb apostar` — escribir una apuesta a mano

```text
$ bet                                  (equivale a `qb apostar`; `npm link` instala el comando `bet`)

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

También sin preguntas: `qb apostar parlay "Palmeiras más de 0.5 goles" "Atlas +0.5" --monto 100 --casa todas`.
`--casa playdoit|ivibet|betway` (o varias separadas por coma) limita dónde buscar/armar; `--casa ver` solo mira.

- **Sin modelo de lenguaje** (sin costo ni API key): el equipo es lo que va antes de la primera palabra de mercado
  (`más/menos/over/under/gana/total/goles/córners/+1.5`…) y toda la línea pasa por el normalizador de siempre
  (`src/markets`). Con un solo equipo se busca su partido más próximo; con `A vs B` el partido es explícito.
  El código está en `src/cli/ticket-text.ts`.
- **Formas de escribir que entiende** (todo determinista, sin modelo): `Fluminense rango 1-3 goles` / `entre 1 y 3 goles`
  (= más de 0.5 y menos de 3.5 del equipo) · `Fluminense over 0.5 y under 3.5 goles` · la misma apuesta dicha dos veces con
  `o bien` (se comprueba que coincidan; si no, se rechaza). Una línea puede traer varias piernas; se muestra de qué línea salió cada una.
  Errores de tipeo en equipos (`aranaense`): propone los equipos que sí juegan pronto y pregunta; lo confirmado se recuerda como alias.
  Si el equipo tiene varios partidos próximos (Fluminense: hoy y el 14), pregunta cuál (Enter = el más próximo).
  Si en el monto pegas otra selección en vez de un número, la agrega y sigue (ya no se rompe).
- **Qué se entiende**: `Palmeiras menos de 3.5 goles` = total de goles *del equipo*; `Palmeiras vs Flamengo más de 2.5 goles`
  = total del partido. Lo que se entendió se imprime antes de buscar nada.
- **Lo que el catálogo no tiene no se sustituye**: córners/tarjetas *por equipo* no existen (solo del partido), así que
  `Palmeiras más de 4.5 córners` se rechaza con la razón; escribe `Palmeiras vs <rival> más de 9.5 córners`.
- **Busca en las tres casas (solo lectura)** — una tras otra, sin ráfagas — y muestra partido, fecha, mercado, cuota y pago con
  el monto, y cuál conviene. El partido se resuelve una vez en Playdoit y a Ivibet y Betway se les pide ESE partido (equipos + hora).
- **Cupón**: tras ver la comparación pregunta `Enter = todas · p · i · b · n`.
  - *Playdoit*: queda en la ventana del motor.
  - *Betway*: se abre una ventana del navegador con perfil propio (`.profile-betway`), se hace clic en las cuotas
    (`button[data-outcomeid]`) y se escribe el monto (en "Individual" o en "Múltiples" según el tipo). Sin sesión, el cupón
    muestra "Conéctate para hacer tu apuesta": inicia sesión ahí tú, una vez. Guarda de red deny-by-default
    (`betwayRequestBlocked`, con pruebas): solo puede salir `generatebets`; cualquier otro POST de `/betting/` o ruta de
    colocar/confirmar/retirar se aborta mientras se arma, y se levanta después para que TU clic final funcione.
  - *Ivibet*: queda en tu cupón real, visible en la app.
  - Deja la terminal abierta mientras confirmas; `Enter` vacía los cupones y sale, `Ctrl+C` sale.
  - **Nunca confirma ni gasta**: el clic final de "Apostar" es tuyo.
- **Mismo partido en un parlay**: ninguna casa lo combina; se avisa y no se arma nada a medias
  (haz sencillas, o combina partidos distintos).
- **Convive con el servicio 24/7** (`qb run`/`qb serve`): como comparten la ventana de Playdoit, `bet` no abre otra; usa el HTTP
  local del servicio (`POST /v2/bets/prepare?dryRun=1` para la vista previa, `GET /v2/events` para los partidos próximos,
  `POST /v2/bets/prepare` para el cupón y `POST /v1/betslip/clear` para vaciarlo). El cupón queda en la ventana del servicio
  (`qb next` lo libera). Si el servicio es de una versión anterior (sin esas rutas) se sigue sin Playdoit y se avisa:
  `tools/service.sh restart` lo actualiza. `QB_DEBUG=1` muestra el detalle de un error.

## Mercados, cuotas, alias

| Comando | Qué hace |
|---|---|
| `qb normalize "<texto>" --sport soccer [--home A --away B] [--market "…"]` | Cómo entiende el sistema una frase |
| `qb markets [deporte]` | Catálogo soportado con typeIds |
| `qb odds <evento\|eventId>` | Memoria de cuotas del evento |
| `qb aliases [pending\|list]` | Alias sugeridos/desconocidos o todos |
| `qb aliases approve <id> [--target '{…}']` · `reject <id>` · `add "<frase>" --scope market --sport soccer --target '{"kind":"total"}'` | Gestión |

## Fútbol

`qb football events [--date D] [--days 2] [--league X] [--top 40] [--all] [--explain] [--live] [--json|--csv]`
y `qb football export --date D [--days 1] [--csv]`. Ver [`football-events.md`](football-events.md).

## Riesgo y rendimiento

`qb pause` / `qb resume` (kill switch) · `qb report [--days 7]` (latencias por tipo) ·
`qb bench [n] [--parlay 3]` (contra el sitio real, sin sesión, colocación bloqueada).

## Telegram (bot de administración)

`/hoy` · `/estado` · `/fallidas` · `/siguiente` · `/preparar <id>` · `/descartar <id>` · `/pausar` ·
`/reanudar` · `/ayuda`. Las tarjetas traen botones: ✅ Preparar · ❌ Descartar · ⏭ Liberar cupón · 🔁 Reintentar.
Sin bot los avisos solo salen por consola: la cuenta de usuario de Telegram nunca envía mensajes.

**Por qué terminal y no una web:** todo lo que se consulta cabe en texto, la CLI no necesita servidor ni
build, y responde en milisegundos sobre la misma base de datos.
