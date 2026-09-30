# betbot — monitoreo 24/7 de Telegram + interpretación + ejecución de apuestas

Pipeline: **Telegram → OCR/visión → apuesta estructurada → validación/confianza → confirmación o
auto-ejecución (según límites de riesgo) → navegador → búsqueda → cupón → verificación → envío.**

## Qué es completamente funcional HOY

- Monitoreo 24/7 del canal de Telegram (texto, imágenes, álbumes, reconexión automática).
- Deduplicación de mensajes ya procesados.
- Interpretación con visión (Claude) + una segunda pasada de auditoría independiente que intenta
  refutar la primera interpretación (patrón de verificación adversarial) — nunca se asume un dato
  ambiguo, se marca como pendiente de confirmación.
- Confirmación por Telegram con botones ✅/❌, o auto-ejecución si la confianza es alta y hay
  presupuesto de riesgo disponible.
- Gestión de banca: staking plano (% fijo, con topes), stop-loss diario/semanal, kill switch
  (`/pausar`, `/reanudar`, `/estado`).
- Auditoría completa: cada apuesta y cada acción quedan en `data/betbot.sqlite3` y `logs/`.

## Qué falta para automatizar Playdoit/Draftea de verdad (fase 2 — lo hacemos juntos)

Ambos sitios tienen su buscador/mercados/cupón **detrás de login**, y Playdoit además bloquea
tráfico que no parece venir de México (403). No hay forma de inspeccionar esa interfaz sin una
sesión real — así que **no inventé selectores CSS**, porque adivinar clics con dinero real es
peligroso. El motor de automatización (`betbot/bookmakers/base.py`) ya está construido y es
genérico; solo falta llenar `data/selectors/playdoit.json` y `data/selectors/draftea.json` con los
selectores reales. Ver "Configurar una casa de apuestas nueva" más abajo — toma ~20-30 min por
sitio, y hay que hacerlo tú porque requiere tu sesión logueada y (para Playdoit) tu IP de México.

También falta un checador de resultados/liquidación (saber si una apuesta ganó o perdió requiere
leer el historial de apuestas de cada casa) — el conteo de pérdidas consecutivas depende de eso.
El stop-loss diario/semanal SÍ funciona sin esto, porque se recalcula contra el saldo real leído
en vivo antes de cada apuesta nueva.

## 1. Requisitos

- Python 3.12 (ya instalado en este proyecto vía Homebrew, entorno virtual en `.venv/`)
- Cuenta de Telegram propia (para Telethon, no un bot)
- API key de Anthropic (para interpretar imágenes/texto) — https://console.anthropic.com
- Cuentas reales en Playdoit y/o Draftea (para la fase 2)

## 2. Configuración inicial

```bash
cd /Users/user/new
source .venv/bin/activate
pip install -r requirements.txt
playwright install chromium   # navegador para la automatizacion
cp .env.example .env
```

Edita `.env` y completa:

- **`TG_API_ID` / `TG_API_HASH`**: crea una app en https://my.telegram.org → API development tools.
- **`TG_PHONE`**: tu número con lada (ej `+52...`).
- **`TG_CHANNELS`**: canales a monitorear, separados por coma. Usa el **ID numérico** (`-100…`):
  no caduca y no requiere link de invitación. `python scripts/list_channels.py [texto]` lista los
  canales de los que tu cuenta ya es miembro (archivados incluidos) e imprime la línea lista para
  pegar. Un link `t.me/+hash` caducado falla aunque sigas siendo miembro: **nunca salgas y vuelvas a
  unirte** para arreglarlo, usa el ID.
- **`TG_ADMIN_CHAT`**: déjalo en `me` para recibir confirmaciones/alertas en tus Mensajes Guardados.
- **`ANTHROPIC_API_KEY`**: tu API key de Anthropic.
- Revisa los valores de banca/riesgo (`STAKE_PCT_PER_BET`, `DAILY_STOP_LOSS_PCT`,
  `WEEKLY_STOP_LOSS_PCT`, `CONSECUTIVE_LOSS_PAUSE`, `MIN_CONFIDENCE_AUTO`) — son los topes que
  protegen tu banca, ajústalos a tu criterio pero no los quites.

## 3. Probar el MVP (sin tocar ninguna casa de apuestas)

Esto ya es 100% funcional con solo Telegram + Anthropic configurados:

```bash
source .venv/bin/activate
python -m betbot.orchestrator
```

La primera vez te pedirá el código de login de Telegram (llega por SMS/Telegram) en la terminal.
Deberías recibir un mensaje "🟢 betbot conectado..." en tus Mensajes Guardados.

Ahora publica (o reenvía) una apuesta de prueba en el canal monitoreado — texto o una captura de
pantalla. En unos segundos deberías ver en tus Mensajes Guardados la interpretación estructurada
con botones para confirmar/rechazar. Prueba con:

- Una apuesta simple clara → debería mostrarte confianza alta.
- Una imagen borrosa o con datos ambiguos → debería marcar "⚠️ Dudas" y pedir confirmación igual.
- Un parlay de 3 selecciones en una sola imagen → debería separar cada leg correctamente.

Si confirmas una apuesta y todavía no configuraste selectores de una casa (paso 4), verás un
mensaje de error claro ("Faltan selectores para 'playdoit'...") en vez de que el sistema falle en
silencio — eso es esperado en esta etapa.

Corre las pruebas unitarias en cualquier momento con:

```bash
python -m pytest tests/ -v
```

## 4. Configurar una casa de apuestas nueva (Playdoit / Draftea)

1. **Captura tu sesión** (una sola vez, o cuando expire):

   ```bash
   python scripts/login_capture.py --site playdoit
   ```

   Se abre un Chromium real. Inicia sesión normalmente. Presiona Enter en la terminal cuando ya
   estés dentro. Esto guarda `data/playdoit_storage_state.json` (cookies + storage), que el bot
   reutiliza sin volver a pedirte contraseña. **Corre esto desde tu red normal en México** —
   Playdoit bloquea tráfico que no parece de ahí.

2. **Descubre los selectores reales** con el grabador de Playwright, reutilizando esa sesión:

   ```bash
   playwright codegen --load-storage=data/playdoit_storage_state.json https://playdoit.mx
   ```

   Esto abre un navegador y una ventana de "Playwright Inspector" que va grabando el código
   Python de cada clic que haces. Navega manualmente: busca un partido, entra a un mercado
   (moneyline/hándicap/total), fíjate qué selector aparece grabado para cada botón, el campo de
   monto, y el botón final de confirmar.

3. **Llena el archivo de selectores**:

   ```bash
   cp data/selectors/playdoit.json.example data/selectors/playdoit.json
   ```

   Reemplaza cada valor por el selector real que viste en el paso anterior. No borres las llaves
   `{query}` / `{market}` / `{selection}` / `{line}` de los templates — el código las sustituye en
   tiempo de ejecución.

4. **Prueba en modo seguro** antes de automatizar en serio: con `STOP_BEFORE_FINAL_SUBMIT=true`
   (default en `.env.example`), el bot arma el cupón completo, toma screenshot, y se detiene
   ANTES de enviarlo. Revisa varios cupones armados así — cuando confíes en que los selectores
   están bien, cambia `STOP_BEFORE_FINAL_SUBMIT=false` para que el modo automático que pediste
   pueda enviar el cupón sin intervención.

5. Repite para Draftea con `--site draftea` (la URL base real de su sportsbook puede diferir de
   `www.draftea.mx` una vez logueado — ajústala en `betbot/bookmakers/__init__.py` si es el caso).

## 5. Correr 24/7

**Fase 1 — tu Mac siempre encendida** (launchd):

```bash
cp deploy/com.betbot.orchestrator.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.betbot.orchestrator.plist
```

Revisa logs en `logs/betbot.log` y `logs/launchd.err.log`. Para detenerlo:
`launchctl unload ~/Library/LaunchAgents/com.betbot.orchestrator.plist`.

**Fase 2 — VPS/servidor Linux** (cuando migres):

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

o con systemd nativo usando `deploy/betbot.service` (ver comentarios dentro del archivo).

## 6. Comandos de control (desde tus Mensajes Guardados)

- `/estado` — banca, PnL del día/semana, y si está pausado, por casa de apuestas.
- `/pausar [playdoit|draftea]` — kill switch: nada se ejecuta hasta reanudar.
- `/reanudar [playdoit|draftea]` — reanuda y resetea el contador de pérdidas consecutivas.

## 7. Principios de seguridad ya construidos (no desactivables por `.env`)

- El modo automático nunca ejecuta una apuesta con ambigüedad sin resolver o confianza por
  debajo de `MIN_CONFIDENCE_AUTO` — siempre pide confirmación humana en ese caso.
- Nunca se sustituye una selección por otra parecida: si lo que ofrece la casa no coincide
  (evento, mercado, línea, o el momio se movió más de `ODDS_DRIFT_TOLERANCE_PCT`), la apuesta se
  aborta y se notifica — no se "arregla sola".
- Sin staking tipo martingala: el % de banca por apuesta es fijo, con topes duros de stop-loss.
- Cualquier error en cualquier etapa detiene ESA apuesta (nunca continúa a la siguiente acción a
  ciegas) y queda registrado en `data/betbot.sqlite3` (`actions_log`) + notificado por Telegram.

## Estructura del proyecto

```
betbot/
  config.py          configuracion (.env)
  schemas.py          modelos de datos (apuesta estructurada, resultados)
  db.py               SQLite: mensajes procesados, apuestas, auditoria, banca
  odds.py             normalizacion de momios (americano/decimal/fraccional)
  telegram_listener.py monitoreo 24/7, agrupacion de albums, dedup
  interpreter.py      vision + extraccion estructurada + verificacion adversarial
  staking.py          gestion de banca, limites de riesgo, kill switch
  confirmation.py     botones de confirmacion + comandos de control
  bookmakers/
    base.py           motor generico de automatizacion (Playwright)
    __init__.py       registro de casas + fabrica de adaptadores
  orchestrator.py      conecta todo, punto de entrada (`python -m betbot.orchestrator`)
scripts/
  login_capture.py    login manual, guarda la sesion (storage_state)
  run_local.sh         corre el bot en primer plano para pruebas
data/selectors/*.json.example   plantillas de selectores por casa de apuestas
deploy/               Dockerfile, docker-compose, systemd, launchd
tests/                pruebas unitarias (odds, esquemas) — no requieren credenciales
```
