# Funcionamiento: consideraciones para operarlo

Resumen práctico de cómo se opera QuantumBet día a día, después de la primera apuesta real colocada por el bot
(2026-10-26, Playdoit, Sevilla vs Osasuna — Osasuna más de 0.5 goles). Lo técnico de cada parte está en los otros
docs; aquí va lo que hay que saber para tenerlo prendido sin sorpresas.

## 1. Una sola compu a la vez

- El servicio (`tools/service.sh`) corre en **una sola** máquina. Si corre en la de casa y en la del trabajo a la vez:
  avisos dobles, dos procesos leyendo la misma cuenta de Telegram y dos navegadores con la misma cuenta de Playdoit.
- Recomendado: **la compu que se queda fija** (la de casa), conectada a la corriente, tapa abierta (o cerrada con
  monitor externo) y «Evitar reposo automático con el adaptador» activado. Detalle en [operacion-24-7.md](operacion-24-7.md).
- Para cambiar de compu: `tools/service.sh stop` en una, `git pull` + `tools/service.sh start` en la otra.

## 2. Lo que NO viaja con git (es por máquina)

Cada compu necesita lo suyo; `git pull` no lo trae:

| Qué | Dónde | Cómo se crea |
|---|---|---|
| Llaves y ajustes (`TG_BOT_TOKEN`, `TG_ADMIN_CHAT_ID`, `GEMINI_API_KEY`, `QB_ALLOW_PLACEMENT=1`…) | `.env` | a mano, copiando de `.env.example` |
| Sesión de Telegram (lectura de canales) | `data/telegram.session` | `qb telegram login` |
| Clave del 2FA para «Apostar» | `data/2fa.secret` | `qb 2fa setup` (muestra QR) |
| Sesión de Playdoit / Novibet | perfiles del navegador del bot | iniciar sesión en la ventana que abre el bot |
| Historial, apuestas, estadísticas | `data/quantumbet.sqlite3` | se llena solo |

`QB_BLOCK_PLACEMENT` debe aparecer **una sola vez** en `.env` (en la Mac de casa estaba dos veces, `=0 ` y `=1`;
ganaba `=1`). Bórrale la repetida.

## 3. 2FA (el código de 6 dígitos al tocar «✅ Apostar»)

- La clave vive en `data/2fa.secret` de **cada** compu. Desde el 2026-10-26 **ya no está en git** (antes sí estaba,
  en un repo privado; se sacó para que no viaje). Si usas el bot en dos compus, tendrás **una entrada por compu** en tu
  autenticador (ponles nombre distinto, p. ej. «QuantumBet casa» / «QuantumBet trabajo»).
- **Al hacer el primer `git pull` después de este cambio en la otra compu, git le borra su `data/2fa.secret`.** Para
  conservarlo, antes del pull: `cp data/2fa.secret data/2fa.secret.keep`, y después: `mv data/2fa.secret.keep
  data/2fa.secret` (ya está en `.gitignore`, no se vuelve a tocar). Si no lo hiciste: `qb 2fa setup` y escanea el QR.
- Comandos:
  - `qb 2fa code` — el código que espera el bot ahora mismo (compáralo con tu app si te lo rechaza).
  - `qb 2fa qr` — QR de la clave **actual**, sin cambiar nada (otro teléfono, app reinstalada).
  - `qb 2fa setup --force` — clave **nueva** con su QR; **invalida la anterior**. Después: `tools/service.sh restart`.
- «Código incorrecto o vencido» con un código recién generado = tu app tiene otra clave (no es el reloj): usa `qb 2fa qr`.

## 4. Apostar con el bot

- Solo **Playdoit** coloca desde el bot, y solo con `QB_ALLOW_PLACEMENT=1` en `.env` + tu «✅ Apostar» + tu 2FA (un clic
  por aprobación). Novibet, Betway, 1xBet e Ivibet: el bot arma el cupón, el clic final es tuyo.
- Antes de apostar, `qb status` debe decir **«Navegador: listo · sesión iniciada»**. Si dice «NO iniciada», entra a
  Playdoit en la ventana del bot; sin sesión el bot se niega a clickear.
- Para probar sin esperar un mensaje real: `qb telegram simulate --text "Equipo A vs Equipo B - mercado @cuota"`
  (necesita el servicio corriendo).
- Un pick que llega con el servicio apagado se marca «mensaje antiguo» y no se prepara solo: si lo quieres, mándalo con
  `qb telegram simulate`.
- Nunca se aceptan bonos de las casas.

## 5. Costos (tokens)

- **Leer picks usa tu llave de Gemini** (`GEMINI_API_KEY`, `QB_LLM_PROVIDER=gemini-gratis`), en el plan gratis.
  Octubre 2026: ~1,000 lecturas, ~2.5 M tokens, **0.00**. Tope de seguridad: 150 MXN/mes (`qb status` → «gasto del mes»).
  Solo cobraría si activas la facturación en ese proyecto de Google.
- **Claude (Anthropic) no se usa en el servicio** (no hay `ANTHROPIC_API_KEY`); los tokens de Claude son solo los de las
  sesiones de Claude Code.

## 6. Dejarlo 24/7

- Sí se puede: el servicio se reinicia solo si se cae y arranca al iniciar sesión en la Mac. Lo único que lo para es
  que la Mac duerma (tapa cerrada sin monitor) o se apague.
- Revisa de vez en cuando `qb status`: motor activo, Telegram conectado, **Playdoit con sesión iniciada** (las casas
  cierran sesión cada tanto).
- Después de `git pull`: `tools/service.sh restart` para que tome el código nuevo.

## 7. Seguir entrenando el lector de picks

- Sí conviene, sin hacer nada especial: los 👍/👎 y correcciones en las tarjetas se guardan (`data/feedback.jsonl`) y el
  intérprete los usa. `/practicar` y `/aprendizaje` en el bot para ver y practicar.
- Auditoría doble: 60 de 64 bien; los 4 restantes no quedaron anotados — ver [pendiente.md](pendiente.md).

## 8. Líneas que no coinciden (córners, goles)

- Si la línea exacta no está en una casa, el bot solo ofrece la vecina **igual o más segura** (marcada «≈»), nunca una
  más arriesgada. Ejemplo: «más de 7.0 córners» (con 7 exactos te regresan el dinero) **no** se cambia por «más de 7.5»
  ni por el «+7» de 3 opciones de Novibet (con 7 exactos pierdes). Si quieres que también ofrezca la más arriesgada
  marcada como tal, está como decisión pendiente en [pendiente.md](pendiente.md).
