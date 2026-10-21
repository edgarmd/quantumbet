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
