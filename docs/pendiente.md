# Pendiente

Lista viva de lo que falta (no un resumen fechado — se actualiza en el lugar; lo visto en una sesión vieja puede ya estar
resuelto, confirma contra `git log` y el código). La usa `/continua` para saber en qué seguir.

## Abierto

- **Picks procesados justo al arrancar el servicio, antes de que cargue el índice de Novibet** (2026-10-26): el pick
  de Pro Analyst (Sepsi vs U Craiova, más de 7.0 córners) se evaluó a las 12:26:29 y el índice de Novibet terminó a las
  12:26:38 — Novibet ni se consultó de verdad. Idea: que la decisión espere (con tope) a que los índices de las otras
  casas estén listos, o re-cotice esa casa cuando termine de cargar.

- **Decisión del usuario pendiente — línea entera que falta (7.0) → ¿ofrecer la .5 de arriba (7.5) marcada «más
  arriesgada»?** Hoy `saferBet` (`src/app/decision.ts`) solo acepta vecinas con igual o más margen (6.5), nunca menos.
  Novibet también tiene «+7» en 3 opciones (`SOCCER_*_UNDER_OVER_3_WAY`, excluido a propósito en
  `src/books/novibet/markets.ts`): «Más de 7» de 3 vías ≡ más de 7.5 (pierde con exactamente 7). No tocar sin respuesta.

- **Auditoría doble de lectura de picks (64 picks reales):** tras la 4ª vuelta (commit `a9669f9`, 2026-10-22) van **60 de
  64** bien. Los 4 casos que faltan no quedaron documentados en el repo (el proceso son dos revisores leyendo picks reales
  a mano, no una lista en un archivo) — para seguir, se necesita que el usuario (o los revisores) diga cuáles de los 64
  siguen mal, o levantar una 5ª ronda con mensajes nuevos si esos 4 ya no se pueden recuperar.

## Siguiente (lo atiende el usuario después — no empezar sin que lo pida)

- **Gestión de banca:** reglas de monto por día/semana y por canal, topes de pérdida, y que la banca real de cada casa
  cuadre con lo registrado. Ya existe: `Banca playdoit` en `qb status` (día/semana %), tabla `bankroll_ledger`, montos
  del plan del día ([plan-del-dia.md](plan-del-dia.md)) y `stakeWhy` por pick. Falta definir con el usuario las reglas.
- **Análisis de canales:** qué canales convienen (récord real verificado vs. lo que reportan, ROI, rachas) para decidir
  a cuáles seguir/silenciar. Ya existe `qb canales [--csv]` (récord reportado, racha, verificado, stake típico).
- **Conteo por canal:** cuántos picks manda cada canal, cuántos llegan a tarjeta, cuántos se apuestan y cómo quedan
  (por día/semana/mes). Base: tablas `bets` (`source_channel`, `status`, `result`) y `tg_messages` (`classification`).

## Hecho recientemente (dejar aquí hasta la próxima limpieza, por si hace falta repasar)

- **Colocación real en Playdoit probada en vivo** (2026-10-26, Mac de casa/trabajo con el bot): `qb telegram simulate`
  con «Sevilla vs Osasuna — Osasuna más de 0.5 goles @1.66» → Playdoit → ✅ Apostar → 2FA → apuesta colocada bien.
  Por el camino: el 2FA fallaba porque la clave de la app no era la de `data/2fa.secret` (respaldo de la vieja en
  `data/2fa.secret.bak-2026-10-26`); `qb 2fa setup --force` no leía `--force` (se parseaba como opción y nunca llegaba)
  — arreglado en `src/cli/commands.ts` + `src/cli/args.ts`; ahora `setup` imprime el QR en la terminal y hay
  `qb 2fa qr` (QR de la clave actual sin cambiarla). Dependencia nueva: `qrcode-terminal`.
  `data/2fa.secret` salió de git (`.gitignore`): al hacer pull en la otra compu se le borra — ver
  [FUNCIONAMIENTO.md §3](FUNCIONAMIENTO.md) para conservarlo. Consideraciones de operación en [FUNCIONAMIENTO.md](FUNCIONAMIENTO.md).
  Ojo: en `.env` de esa máquina `QB_BLOCK_PLACEMENT` aparece dos veces (`=0 ` y `=1`; gana `=1`) — limpiar a mano.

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
