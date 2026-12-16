# QuantumBet

Lee tus canales de tipsters en Telegram, entiende cada pick (texto o captura) con una IA gratis, lo busca en **Playdoit** y
**Novibet** (y opcionalmente Ivibet, Betway y 1xBet), te avisa por un bot con la mejor cuota y **arma el cupón** en la casa que
elijas. **Por defecto nunca coloca**: el clic de «Apostar» siempre es tuyo; con `QB_ALLOW_PLACEMENT=1` (apagado salvo que lo
prendas) esa excepción es solo Playdoit, y sigue siendo tu botón + tu 2FA los que lo disparan
([detalle](docs/apostar-con-el-bot.md)). Además lleva el registro de cada pick con su resultado, el récord
de cada canal y una corrida de análisis de partidos (Jornada).

```text
Telegram (solo lectura) → filtro (gratis / de pago / ruido) → IA lee el pick → mercados normalizados
   → Playdoit + Novibet: partido · mercado · línea (o la vecina más fácil de ganar) · «Crear apuesta» si es del mismo partido
   → aviso en el bot (pick original + tarjeta + 👍/👎) → tú eliges casa y monto → cupón armado → tú apuestas
```

**➡️ Cómo usarlo: [docs/GUIA.md](docs/GUIA.md)** (breve) · **todos los comandos: [docs/COMANDOS.md](docs/COMANDOS.md)** · detalle técnico: [`docs/00-indice.md`](docs/00-indice.md).

## Cuentas que necesitas antes de instalar

Todas son gratis y son tuyas (el proyecto no trae ninguna credencial — cada quien pone las suyas en su propio `.env`,
que nunca se sube a git):

1. **Telegram** — tu cuenta normal (para leer los canales) y, además, un **bot** propio creado con
   [@BotFather](https://t.me/BotFather) (para que te avise con botones). Ver [docs/telegram.md](docs/telegram.md).
2. **Clave de la IA que lee los picks**, gratis: una API key de Gemini en [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
   (crea un proyecto con facturación en prepago — se detiene solo al llegar a $0, nunca te cobra) — ver
   [docs/ia-gratis.md](docs/ia-gratis.md) por si prefieres NVIDIA en vez de Gemini.
3. **Cuenta en [Playdoit](https://www.playdoit.mx/)** — la casa donde el proyecto arma y, si tú lo activas, coloca el cupón.
   Si no tienes una, créala ahí primero (con tu propio dinero y bajo tu propio criterio de riesgo).
4. **Cuenta en [Novibet](https://www.novibet.mx/)** (opcional pero recomendada) — segunda casa para comparar cuotas.
   Si no tienes una, créala igual que la anterior.
5. (Opcionales, si las agregas al plan) cuenta en Ivibet, Betway o 1xBet.

> ⚠️ Apostar conlleva riesgo real de dinero. Este proyecto no recomienda apostar ni garantiza ganancias: solo lee,
> compara cuotas y arma el cupón. La decisión y el dinero son siempre tuyos.

## Instalar (una vez, en cada Mac donde lo vayas a correr)

```bash
npm ci && npx playwright install chromium
cp .env.example .env     # ver abajo qué variables llenar a mano
npm link                 # comandos qb, bet y jornada en el PATH
qb telegram login        # tu sesión de Telegram, solo lectura (código que te manda Telegram)
qb login                 # tu sesión de Playdoit, en la ventana que abre el motor (inicias sesión tú a mano)
npm start                # probarlo en primer plano; para dejarlo encendido solo: tools/service.sh install
```

Requisitos: Node.js ≥ 22.5, **Brave** instalado (o Chromium/Chrome, con ventana — Cloudflare bloquea el modo sin
ventana en las casas de apuestas).

### Qué llenar a mano en `.env` (nunca viaja con git, es de cada máquina)

`.env.example` trae el detalle de cada variable; lo mínimo para arrancar:

| Variable | De dónde sale |
|---|---|
| `TG_API_ID` / `TG_API_HASH` | [my.telegram.org](https://my.telegram.org) → *API development tools*, con tu cuenta |
| `TG_BOT_TOKEN` | Te lo da [@BotFather](https://t.me/BotFather) al crear tu bot |
| `TG_ADMIN_CHAT_ID` | Mándale `/start` a tu bot recién creado; te responde con tu chat id |
| `GEMINI_API_KEY` | Tu API key gratis de AI Studio (punto 2 de arriba) |
| `TG_FOLDER` (opcional) | El nombre de la carpeta de Telegram con los canales que quieres monitorear |

Después de `qb login` (Playdoit) y de la primera vez que uses «Apostar» con 2FA, el proyecto también crea por su
cuenta, solo en esa máquina y sin que los subas a git: la sesión del navegador (`.profile/`), la sesión de Telegram
(`data/*.session`) y, si activas `QB_ALLOW_PLACEMENT=1`, tu clave 2FA (`data/2fa.secret`) — cada equipo tiene la suya,
ver [docs/apostar-con-el-bot.md](docs/apostar-con-el-bot.md).

## Dejarlo 24/7, y en más de una Mac

`tools/service.sh install` lo deja corriendo solo (detalle y limitaciones — tapa cerrada, Mac apagada, permisos de
macOS — en [docs/operacion-24-7.md](docs/operacion-24-7.md)). El proyecto está pensado para que **solo una máquina
mande a la vez**: si lo enciendes en una segunda Mac (su propio checkout, su propio `.env`), la primera se apaga
sola en menos de un minuto, sin pisarse ni duplicar avisos. `tools/remoto.sh` deja controlar (encender/apagar/ver
logs) la Mac que sí lo tiene corriendo desde la otra, por SSH — configuración paso a paso en esa misma guía.

## Pruebas

`npm test` (unitarias, sin red) · `npm run test:integration` (API en vivo, solo lectura) · `npm run llm:eval` (precisión de la IA).

> ⚠️ Las casas suelen prohibir herramientas automatizadas. QuantumBet no evade protecciones y deja siempre el clic final a la
> persona, pero el riesgo para la cuenta existe.
