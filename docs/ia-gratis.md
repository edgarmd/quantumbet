# IA gratis para leer los picks + filtro de picks de pago (2026-10-21)

Retoma lo que quedó a medias en [nvidia-llm-gratis.md](nvidia-llm-gratis.md) y [archivo/gemini-pago-y-pasos.md](archivo/gemini-pago-y-pasos.md): el
intérprete puede correr con una IA **gratis**, y el bot ya **no avisa** los picks de pago ni los incompletos.

## 1. Qué cambió (y cuánto ahorra)

Cada mensaje de un canal pasa por dos capas:

1. **Clasificador gratis** (`src/telegram/classifier.ts`, < 1 ms, sin IA). Ahora reconoce los ganchos de **pago** (plazas/cupos, «modo
   trato», amaño/pactado/«info 100 %», megapack/retos, stakazos de pago, grupos VIP/premium, precios, enlaces de cobro, 🔒), la
   **publicidad de afiliados** («Cuota Winamax 📲 Click aquí», «crea tu cuenta») y los **resúmenes/rachas** («RESUMEN DE HOY ✅💔»,
   «STAKAZO 10 @1.72 DENTRO»). Todo eso se queda aquí: no gasta OCR, ni tokens, ni avisos.
   **Medido contra 375 mensajes reales de tus canales, etiquetados a mano** (`tests/fixtures/telegram/etiquetado-2026-10.jsonl`):

   | | antes | 1.er ajuste | 2.º ajuste (431 mensajes, con los del 8 al 21 de oct.) |
   |---|---|---|---|
   | ruido (pago, resultados, promo, plática) que llegaba al modelo/OCR | 76 de 260 | 20 de 260 | **15 de 285** |
   | picks reales perdidos | 3 de 77 | 3 de 77 | 3 de 91 (los mismos: tenis en textos larguísimos) |

   `npm run llm:clasificador` muestra la medición caso por caso; una prueba fija estos números para que no empeoren.

2. **Modelo** (solo lo que pasó la capa 1). El esquema trae dos campos nuevos: `is_paid_teaser` (anuncia un pick sin revelarlo) y
   `missing` (lo que el pick no dice: `event`, `market`, `selection`, `odds`). Se **registran sin avisar** (`qb bets` los muestra como
   IGNORED con el motivo) y **sin la segunda llamada** (verificación):
   - pick de pago;
   - sin partido (p. ej. «MÁS DE 9.0 CÓRNERS · CUOTA 1.53 · STAKE 3» del canal «Sistema de fútbol») o sin selección;
   - deporte que no se apuesta (esports, pádel, F1, ping pong, UFC…).
   Un equipo de fútbol al que el modelo no le puso deporte sigue yendo a revisión, como antes.

## 2. Activar la IA gratis (te toca a ti: es tu cuenta)

**Recomendado: Gemini, capa gratuita de Google AI Studio.** Es lo más rápido (1 minuto, sin captcha si ya tienes Google), lee
capturas de pantalla y `gemini-2.5-flash-lite` es el modelo que el proyecto ya usa.

1. Entra a https://aistudio.google.com/apikey con tu cuenta de Google.
2. **Create API key** → elige o crea un proyecto **sin facturación** (así nunca cobra; si se acaba la cuota del día, solo responde 429).
3. Copia la key (empieza con `AIza…`) y ponla en `.env` (**no la pegues en el chat**):

   ```
   QB_LLM_PROVIDER=gemini-gratis
   GEMINI_API_KEY=AIza...
   GEMINI_MODEL=gemini-2.5-flash-lite
   ```

4. Pruébala: `npm run llm:eval` (30 mensajes reales; tarda ~2–4 min por el ritmo de la capa gratuita).

En modo `gemini-gratis`: el costo se registra en **$0** (los tokens sí se cuentan en `qb status`), las llamadas van a **≤14 por minuto**
(la capa gratuita permite 15) y un 429 espera más antes de reintentar. La verificación de resultados con búsqueda de Google queda
apagada (no entra en la capa gratuita). **Ojo:** en la capa gratuita Google puede usar los textos para mejorar sus modelos; son mensajes
públicos de tipsters, pero tenlo presente.

**Alternativa: NVIDIA Build** (también gratis, pero pide captcha y verificación de correo; pasos en
[nvidia-llm-gratis.md](nvidia-llm-gratis.md)):

```
QB_LLM_PROVIDER=nvidia
NVIDIA_API_KEY=nvapi-...
# opcional: QWEN_MODEL=moonshotai/kimi-k3 (por omisión deepseek-ai/deepseek-v4.1-flash)
```

Después de cambiar `.env`: `tools/service.sh restart` para el servicio 24/7. `qb telegram test --llm` y `qb prepare --text "…" --dry`
ya usan el proveedor de `.env` (antes estaban fijos a Claude).

## 3. Probar y «entrenar»

- `npm run llm:eval -- --n 60` → manda al modelo los mensajes etiquetados que el clasificador dejaría pasar y mide si **avisa solo los picks
  gratis completos**; da aciertos por etiqueta, tokens, pesos y segundos, y deja el detalle en `logs/llm-eval-<fecha>.json`.
  `--todos` incluye también lo que el clasificador ya frena (para medir al modelo solo).
- **Entrenar** aquí significa: etiquetar mensajes reales, medir y ajustar reglas/prompt hasta que los números mejoren (no se re-entrena
  el modelo). Para ampliar la muestra: agrega líneas a `etiquetado-2026-10.jsonl` (`label`: PICK, PICK_IMG, INCOMPLETE, UNSUPPORTED,
  PAID, RESULT, PROMO o CHATTER), corre `npm run llm:clasificador` y `npm run llm:eval`, y ajusta `classifier.ts` / `prompts.ts`.

## 3.1 Segundo ajuste (2026-10-21, con el servicio prendido)

- **Gemini gratis medido**: 90/95 (95 %), los 25 picks reales avisados, $0. `gemini-2.5-flash-lite` ya no se da a cuentas nuevas:
  el modelo es `gemini-3.5-flash-lite`.
- **Lo que llegaba al chat y ya no**: «✗ No se reconoció la apuesta» (queda en `qb failed`; `QB_NOTIFY_UNRECOGNIZED=1` lo regresa),
  combinadas con una pierna sin partido («SISTEMA DE FÚTBOL»), esports sin deporte ni liga («Aurora vs 9z»), y los motivos técnicos
  en inglés de los avisos de revisión.
- **Capturas de boletos ya ganados** («GANADOR», «Ganada • 60:05», minuto y posesión en vivo): el triaje de imágenes las corta antes
  del modelo — 129 de 924 capturas guardadas (14 %), sin falsos positivos en las 97 capturas de picks reales.
- **Aprende por canal**: si ≥ 80 % de los últimos picks de un canal no se pueden apostar (de pago, sin partido, otro deporte,
  irreconocible), el bot lo dice una vez con botón «🔇 Silenciar» (va al plan del día). No silencia nada por su cuenta.
- `npx tsx tools/llm/repasar.ts --avisa` repasa con las reglas actuales las interpretaciones reales ya guardadas, sin gastar modelo.
- Playdoit: Cloudflare bloqueó la API de Altenar pedida desde Node; las lecturas salen ahora por la ventana del motor (759 eventos).

## 3.2 Gratis vs pago en los mismos canales (LADY DOBLE LL, S.P.R.T.S APSTS)

| Mensaje | Qué pasa |
|---|---|
| «STAKE 8 GRATUITO» / «PRONÓSTICO GRATUITO DEL DÍA … Veo valor en la victoria de Atalanta» | pick gratis normal: se avisa |
| «MODO TRATO: stakazo gratis, Gana Osasuna @1.80 … si se gana me pagáis la siguiente» (el pick a la vista) | se avisa con **🤝 Trato: gratis; si gana, piden pagar la siguiente** (esa la decides tú) |
| Pick completo con link o publicidad al pie | se avisa (el link no tapa el pick) |
| «STAKAZO / STAKE 500 GRATIS» + link de pago, sin el pick en el texto | pago: no se avisa |
| Solo explica el trato («yo te doy la apuesta antes de que me pagues, entrarás al grupo…») | pago: no se avisa |
| Amaños, «ya ganada», «info 100 %», plazas, retos | pago: no se avisa, aunque traigan cuota |

Filtro gratis: si el texto revela el pick (partido o equipo en Tipo Título + mercado + cuota) pasa aunque diga «trato» o traiga link.
Modelo: campo `is_trato`. Medido con Gemini en los 5 casos de la tabla: 5/5.

## 4. Pendiente

- Correr `npm run llm:eval` con la key gratis y ajustar el prompt con los fallos que salgan (lo hago en cuanto la pongas).
- Las capturas de pantalla no están en la muestra (solo su texto): falta una muestra con imágenes para medir la lectura de capturas.
