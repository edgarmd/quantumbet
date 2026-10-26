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

## Instalar (una vez)

```bash
npm ci && npx playwright install chromium
cp .env.example .env     # Telegram (TG_API_ID/HASH, bot, TG_ADMIN_CHAT_ID) y GEMINI_API_KEY (capa gratis)
npm link                 # comandos qb, bet y jornada en el PATH
qb telegram login        # sesión de Telegram de QuantumBet, solo lectura
qb login                 # sesión de Playdoit en la ventana del motor (tú, a mano)
npm start                # o 24/7: tools/service.sh install
```

Requisitos: Node.js ≥ 22.5, Brave o Chromium con ventana (Cloudflare bloquea el modo sin ventana en las casas).

## Pruebas

`npm test` (unitarias, sin red) · `npm run test:integration` (API en vivo, solo lectura) · `npm run llm:eval` (precisión de la IA).

> ⚠️ Las casas suelen prohibir herramientas automatizadas. QuantumBet no evade protecciones y deja siempre el clic final a la
> persona, pero el riesgo para la cuenta existe.
