# Pendiente

Lista viva de lo que falta (no un resumen fechado — se actualiza en el lugar; lo visto en una sesión vieja puede ya estar
resuelto, confirma contra `git log` y el código). La usa `/continua` para saber en qué seguir.

## Abierto

- **Probar la colocación real en vivo (hazlo en el equipo que ya tiene `TG_BOT_TOKEN`/`TG_ADMIN_CHAT_ID`/Telegram
  configurados — en esta máquina faltaban, ver abajo):**
  1. `git pull` para traer el código de "Colocación real en Playdoit" (abajo).
  2. **`QB_ALLOW_PLACEMENT=1` no viaja con git** (`.env` está en `.gitignore` — es por máquina). Agrégala a mano en el
     `.env` de ese equipo si no está ya.
  3. Si el servicio ya corría ahí, reinícialo para que tome el código nuevo: `tools/service.sh restart` (o para si lo
     corres a mano: `Ctrl+C` y `npm start` otra vez).
  4. Sin esperar un mensaje real de canal, prueba con el pick que ya tenías estudiado:
     `qb telegram simulate --text "Santos Laguna vs Xolos Tijuana - Más de 8.5 córners"` — mete ese texto por el flujo
     real (clasifica, interpreta, decide, arma) como si lo hubiera mandado un canal; te llega la tarjeta normal a
     Telegram con botones. Pide `qb run` corriendo (no sirve con `qb serve`). Comando nuevo de hoy, ver abajo.
  5. En Telegram: elige **Playdoit** → monto **mínimo** → **✅ Apostar** → tu código 2FA. Revisa en Playdoit → *Mis
     apuestas* que haya quedado **una sola** apuesta, por ese monto.
  6. Si algo no cuadra, quita `QB_ALLOW_PLACEMENT` (o pon `0`) y reinicia: vuelve a como estaba, sin tocar código.

- **Auditoría doble de lectura de picks (64 picks reales):** tras la 4ª vuelta (commit `a9669f9`, 2026-10-22) van **60 de
  64** bien. Los 4 casos que faltan no quedaron documentados en el repo (el proceso son dos revisores leyendo picks reales
  a mano, no una lista en un archivo) — para seguir, se necesita que el usuario (o los revisores) diga cuáles de los 64
  siguen mal, o levantar una 5ª ronda con mensajes nuevos si esos 4 ya no se pueden recuperar.

## Hecho recientemente (dejar aquí hasta la próxima limpieza, por si hace falta repasar)

- **Colocación real en Playdoit** (2026-10-25): el bot ya puede dar el clic de «Apostar» en Playdoit cuando el usuario
  toca «✅ Apostar» en Telegram y escribe su código 2FA — un solo clic, con el cupón revalidado contra lo aprobado antes de
  clickear. Código: `src/betslip/driver.ts`, `src/browser/safety.ts`, `src/browser/page-helper.ts`,
  `src/browser/playwright-driver.ts`, `src/engine/engine.ts` (`placeHeld`), `src/app/system.ts`. Pruebas:
  `tests/unit/safety.test.ts`, `tests/unit/page-helper.test.ts`, `tests/unit/parlay-engine.test.ts`. Documentado en
  [apostar-con-el-bot.md](apostar-con-el-bot.md) y [colocacion-real-spec.md](colocacion-real-spec.md).

- **`qb telegram simulate --text "…" [--channel "Nombre"]`** (2026-10-25): mete un texto por el flujo REAL de un
  proceso `qb run` ya corriendo — mismo camino que un mensaje de canal de verdad (clasificar → interpretar → decidir →
  armar), tarjeta y botones reales en Telegram, 2FA real, clic real si `QB_ALLOW_PLACEMENT=1`. Se hizo porque Telegram es
  de solo lectura y no hay forma de "mandarse" un pick de prueba a un canal — esto lo mete directo en el proceso sin
  tocar Telegram para nada. El canal queda fijo en "Prueba manual (CLI)" (o el que pases con `--channel`) para no
  mezclarse con las estadísticas de los canales reales. Código: `src/service/http-server.ts` (`POST
  /v2/telegram/simulate`), `src/app/system.ts`, `src/cli/telegram.ts`.

## Encontrado el 2026-10-25 en esta máquina (no en el código — revisar si vuelve a pasar en otra)

Al intentar la primera prueba en vivo en esta máquina salieron dos cosas que no tienen que ver con el código de hoy:

- **Sesión de Telegram perdida** (`data/telegram.session` no existía): ya resuelta en esta sesión con
  `npx tsx src/cli/qb.ts telegram login`. El proceso que llevaba 9 días corriendo aquí era `qb serve` (motor + HTTP, sin
  Telegram) — nada había leído ningún canal en esta máquina desde el 16/oct.
- **`TG_BOT_TOKEN` y `TG_ADMIN_CHAT_ID` vacíos en el `.env` de esta máquina** — sin eso el bot solo imprime en el log, no
  manda nada a Telegram. **Sin resolver en esta máquina** (por eso la prueba se movió al otro equipo). Si vuelve a pasar:
  revisar si se vació por accidente al editar `.env` para otra cosa.
- Con la sesión nueva, **0 canales monitoreados** (`qb telegram chats` / `qb telegram enable <id>…` o sincronizar la
  carpeta "Principal ⭐" otra vez) — no se investigó más porque no hacía falta para `qb telegram simulate`, que no
  depende de canales reales. Si se vuelve a usar Telegram de verdad en esta máquina, revisar esto primero.
- Quedó un proceso `qb run` corriendo en esta máquina sin bot token (notificaciones solo por consola) — log en
  `logs/run-manual-*.log`. Revisar si sigue vivo antes de arrancar otro.

## Sin tocar por ahora (no es que falte, es que así se decidió dejarlo)

- Novibet, Betway, 1xBet e Ivibet: colocación final siempre manual (clic humano), por diseño — ver
  [casas-de-apuestas.md §5](casas-de-apuestas.md).
- Nunca se aceptan bonos de las casas (regla fija del usuario, ver `docs/casas-de-apuestas.md` §5.1).
