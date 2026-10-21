# Plan del día: casas, carpeta y canales silenciados (2026-10-21)

Para no editar `.env` cada día: un archivo local `data/plan.json` (no se sube a git) que dice **en qué casas se apuesta**, **de qué
carpeta de Telegram se leen los canales** y **qué canales no deben mandar señales**. Se edita con `qb plan` o desde el bot.

## Comandos

| Terminal | Bot de Telegram | Qué hace |
|---|---|---|
| `qb plan` | `/plan` | Muestra el plan de hoy (y de dónde sale cada valor: día, plan general o `.env`) y los días que tienen algo especial |
| `qb plan casas playdoit,novibet` | `/casas playdoit,novibet` | Casas **solo para hoy** |
| `qb plan casas playdoit,novibet --siempre` | `/casas playdoit,novibet siempre` | Casas para **todos los días** |
| `qb plan casas novibet --dia mañana` (o `--dia 2026-10-25`) | `/casas novibet mañana` | Casas de **otro día** |
| `qb plan carpeta Tipsters` (`--siempre`, `--dia …`) | `/carpeta Tipsters` | Carpeta de Telegram de donde se leen los canales (por omisión `TG_FOLDER`) |
| `qb plan silenciar "Rey Analista"` | `/silenciar rey analista` | Ese canal deja de mandar señales **para siempre**: sus mensajes se guardan, pero no se clasifican, ni OCR, ni modelo, ni avisos |
| `qb plan silenciar "Rey Analista" --dia hoy` | `/silenciar rey analista hoy` | Igual, **solo hoy** |
| `qb plan activar "Rey Analista"` | `/activar rey analista` | Vuelve a mandar señales (lo quita de todos los días) |
| `qb plan limpiar [--dia …]` | — | Quita lo especial de ese día (vuelve al plan general) |

- El canal se busca por **id**, **@usuario** o **parte del nombre** (sin acentos ni emojis). Si coincide con varios, te los lista y
  pide precisar; no adivina.
- Silenciar es **local**: no sale de ningún canal ni toca nada en Telegram. Ahorra tokens: un canal silenciado no gasta OCR ni modelo.

## Prioridad

`día` > `plan general` > `.env` (`QB_BOOKS`, `TG_FOLDER`) > por omisión (`playdoit`). Los silenciados se suman: los de siempre + los del día.
Los días que ya pasaron se borran solos del archivo.

## Cuándo se aplica

| Qué | Cuándo |
|---|---|
| Silenciados | **Al instante** (el servicio relee el archivo cuando cambia) |
| Carpeta | En la siguiente sincronización de carpetas (cada `TG_FOLDER_SYNC_MS`, 5 min) |
| Casas | Al **arrancar** el servicio (se arman las ventanas y los índices de cada casa). Si el plan cambia de casas (lo editaste o empezó un día con otras), el bot avisa una vez: «reinicia el servicio para aplicarlas» → `tools/service.sh restart` |

## Hoy

Las casas principales quedaron **Playdoit y Novibet** para todos los días (`qb plan casas playdoit,novibet --siempre`); la carpeta sigue
siendo la de `.env` (`Principal`).

Código: `src/config/day-plan.ts` (archivo, prioridad, lector con caché) · `src/app/plan-commands.ts` (CLI y bot) · pruebas en
`tests/unit/day-plan.test.ts`.

## Montos por pick y récord por canal (2026-10-21)

| Terminal | Bot | Qué hace |
|---|---|---|
| `qb plan monto 20` | — | MXN por pick normal (alto = ×1.5) |
| `qb plan stakazo 150` | — | MXN fijos por stakazo |
| `qb canales` | `/canales` | Récord que **reporta** cada canal (con deporte y últimos 5), récord **verificado**, racha y stake típico |

**Nivel del pick** (`src/risk/channel-stakes.ts`): se compara el stake del tipster con la escala de **ese** canal (uno usa 1–10, otro
1–100, otro 500): ≤ su típico × 1.3 → normal · más → alto · ≥ 3 × su típico, o «stakazo / all in / stake máximo» → stakazo.

**El récord solo puede BAJAR el monto, nunca subirlo**: medido sobre 3,000 mensajes, casi todos los canales salen al 93–100 % porque
**solo publican lo que ganan** (`qb canales` marca «no publica fallos»). Baja a la mitad (un stakazo, al monto alto) si:
- el propio canal reconoce mala racha (2 fallos en sus últimos 3 resultados reportados), o
- el récord **verificado** por QuantumBet (≥ 5 picks resueltos) es flojo.

La tarjeta del pick dice el monto y por qué: «💵 $150 (stakazo · reporta 17/17 ✅ (no publica fallos))».
Las compuertas de riesgo (pausa, stop-loss diario/semanal, `MAX_STAKE_ABS`) siguen mandando.

## Trazabilidad de picks: ¿el canal infla su récord? (2026-10-21)

| Terminal | Bot | Qué hace |
|---|---|---|
| `qb picks [--desde 2026-10-08] [--canal universidad]` | `/picks` | Todos los picks: «✅ 16 oct · UNIVERSIDAD · Getafe vs Rayo — Doble oportunidad: 1X @1.78» (⏳ = sin resultado) |
| `qb picks verificar [--desde …]` | botón «🔎 Verificar resultados» | Busca cada partido terminado en **SofaScore** (gratis, sin IA) y lo califica con el marcador real |
| `qb picks marcar <id> ganada\|perdida\|nula` | `/resultado <id> ganada` | A mano, para lo que no se califica solo |
| `qb picks --csv` → `qb picks importar logs/picks-<fecha>.csv` | — | En lote: llenas la columna «resultado» y lo cargas |

- Se califica solo: ganador/1X2, doble oportunidad, empate no acción, totales de goles (partido, equipo, 1.er tiempo), ambos anotan,
  hándicap, córners totales (fútbol) y ganador/hándicap/totales en básquet. **Nunca inventa**: jugadores, remates, faltas,
  tarjetas, combinados raros o asiáticos de cuarto quedan ⏳ para marcarlos a mano.
- El servicio verifica solo cada madrugada (4 a. m., `QB_VERIFY_HOUR`) y avisa por el bot cuántos calificó.
- `qb canales` compara **reportado** contra **verificado** y marca **⚠️ infla** si lo publicado supera por ≥ 20 puntos lo real
  (con ≥ 5 resueltos). Primera corrida (89 picks del 8 al 21 de oct.): 33 ✅ · 14 ❌ · 41 ⏳; «Dm7 GRATUITO» reporta 97 % y
  verificado va 6/12 (50 %) ⚠️ infla; «SISTEMA DE FÚTBOL» verificado 10/12 (83 %).
- Usa el perfil propio del scout (`.profile-novibet-scout`) sin ventana: si `jornada` está corriendo en ese momento, espera a que
  termine.
