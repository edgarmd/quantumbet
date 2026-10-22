# Plan · Migrar el intérprete de Claude a Gemini 2.5 Flash-Lite

Estado (2026-10-07): **F1, F2 y F3 implementadas y probadas con un cliente falso (sin commit aún); F4 y F5 esperan la `GEMINI_API_KEY`.**
- F1: `src/interpret/gemini.ts` (+ `factory.ts`, `errors.ts`), `QB_LLM_PROVIDER` / `GEMINI_API_KEY` / `GEMINI_MODEL`.
- F2: `src/verify/gemini-lookup.ts` (Google Search grounding).
- F3: `src/interpret/budget.ts`, `pricing.ts`, `src/store/llm-usage.ts` (migración 4), tope `QB_LLM_BUDGET_MXN` (150 por omisión), avisos al 80% y 100%.
- Tests: `tests/unit/gemini.test.ts` (14). Suite completa: 473 pasan.
- Pago recomendado: Google AI Pro 395 MXN/mes (incluye $10 USD/mes de crédito de API, se reclama cada mes en developers.google.com) + $5 USD de prepago en AI Studio (requisito para que el crédito aplique y tope duro del gasto).
- Proveedor alternativo **Qwen** (2026-10-07): `src/interpret/qwen.ts` + `src/verify/qwen-lookup.ts`, endpoint compatible con OpenAI (Alibaba por omisión; OpenRouter/NVIDIA cambiando `QWEN_BASE_URL`). Modelo **qwen3.8-flash** ($0.15 entrada / $0.47 salida por millón; imagen; OCR 88–91%). Se descartó qwen3-vl-flash porque Alibaba lo desactiva el 2026-10-10. `QB_LLM_PROVIDER=qwen` + `QWEN_API_KEY`; sin cambio automático entre proveedores. 11 tests nuevos (484 en total). Sin probar contra la API real (falta key).
Planificado el 2026-10-02.
Decisión del usuario: modelo **Gemini 2.5 Flash-Lite**, presupuesto de **50–150 MXN al mes**.

## Registro de lo hecho el 2026-10-07

**Migración del intérprete (código listo, falta la key para probar contra la API real)**
- Gemini 2.5 Flash-Lite: F1 (intérprete + fábrica de proveedores), F2 (resultados con Google Search grounding) y
  F3 (registro de gasto y tope mensual en MXN, avisos al 80 % y 100 %) implementadas y probadas con cliente falso.
- Qwen3.8-Flash como segundo proveedor, por un adaptador compatible con OpenAI (`QB_LLM_PROVIDER=qwen`,
  `QWEN_API_KEY`; `QWEN_BASE_URL` apunta a Alibaba por omisión, a OpenRouter o a NVIDIA si se prefiere).
  Qwen3-VL-Flash se descartó porque Alibaba lo desactiva el 2026-10-10. Sin cambio automático entre proveedores.
- Estado: 484 tests de la suite pasaban al subir el intérprete; con 1xBet son 498 (ver abajo).

**Cotización (tipo de cambio ~18 MXN/USD; FIX 17.97 el 2026-10-07, con comisión de tarjeta ~18.5)**
- Prepago mínimo de la API de Gemini: $5 USD ≈ 90–93 MXN (se cobra en USD; tope duro del gasto con la recarga
  automática apagada; los créditos caducan a los 12 meses). Enlace: https://aistudio.google.com/projects → "Set up billing".
- Google AI Pro: 395 MXN/mes (incluye $10 USD/mes de crédito de API que se reclama cada mes en developers.google.com
  y solo aplica con un prepago activo). Google AI Plus: 99 MXN/mes (sin crédito de API). No se necesita AI Pro para el bot.
- Costo estimado (sin medir; 2 llamadas por pick, 6k tokens de entrada y 2k de salida): Gemini 2.5 Flash-Lite ≈ 25 MXN
  por 1.000 picks; Qwen3.8-Flash ≈ 35 MXN por 1.000 picks.

**1xBet México (borrador)** — ver `docs/onexbet.md`. Premisa corregida: sí tiene web (`1xbet.com` → `1-x.mx`), no hizo falta
emulador (el Simulador de iOS tampoco puede instalar apps de la App Store). API pública sin sesión descubierta con
Playwright; motor `OneXBetEngine` solo lectura de cuotas; búsqueda de ticket en vivo con `tools/onexbet-ticket.ts`.
Lección: la API exige los parámetros en orden alfabético y un rastreo agresivo hizo que el sitio dejara de responder unos
minutos; el rastreo ahora es amable.

**Pendiente**
1. Pago de los $5 USD en AI Studio y `GEMINI_API_KEY` (el usuario avisa) → F4 (repetir mensajes guardados contra lo que
   extrajo Claude, sin costo de Claude) y F5 (cambiar `.env` y reiniciar).
2. Reinstalar el servicio 24/7 desde la ruta nueva (`tools/service.sh install` en `~/Documents/quantumbet`; el LaunchAgent
   aún apunta a la ruta vieja).
3. 1xBet: opción en el menú de decisión de Telegram, validar nombres de mercados de básquet/tenis/béisbol, más mercados.
4. Confirmar condiciones de datos del tier de pago de Gemini y que el crédito de AI Pro aplique en AI Studio.

## Por qué

Los créditos de Anthropic son de uso personal y tareas pesadas; no deben gastarse en interpretar picks.

- **Escuchar Telegram ya es gratis**: lee la cuenta de usuario por polling cada 20 s, sin IA.
- **Un clasificador de regex** (`src/telegram/classifier.ts`) filtra cada mensaje antes de cualquier LLM. Chat, promos y resultados no cuestan nada.
- **Lo que sí gasta** (todo con `ANTHROPIC_API_KEY`):
  1. `extract` (`src/interpret/interpreter.ts`): lee el pick, con imagen si la hay.
  2. `verify` (mismo archivo): segunda llamada independiente que audita la primera. Son 2 llamadas por pick.
  3. Verificación de resultados con web search (`src/verify/web-lookup.ts`): $10 USD por 1.000 búsquedas, hasta 20 por corrida.
- El modelo por defecto es `claude-opus-5` ($5 / $25 USD por millón de tokens) con `effort` medium.

## Costos (USD salvo indicación; ~18–20 MXN por dólar, supuesto)

Estimación **no medida**: 2 llamadas por pick, 3k tokens de entrada y 1k de salida cada una.

| Modelo | Entrada / salida (por millón de tokens) | Por pick | 1.000 picks/mes |
|---|---|---|---|
| Opus 5 (actual) | $5 / $25 | ~$0.08 | ~$80 (~1.500 MXN) |
| Sonnet 5.5 | $2 / $10 | ~$0.03 | ~$32 |
| **Gemini 2.5 Flash-Lite (elegido)** | $0.10 / $0.40 | ~$0.0014 (~0.03 MXN) | ~$1.4 (**~27 MXN**) |
| Gemini 3.5 Flash-Lite (alternativa) | $0.30 / $2.50 | ~$0.007 (~0.13 MXN) | ~$6.8 (~130 MXN) |

Se deja el modelo configurable por `.env`. 3.5 Flash-Lite queda como alternativa si 2.5 no lee bien las boletas (F4 lo mide).

## Fases

### F1 · Proveedor intercambiable
- Crear `GeminiInterpreter` junto a `ClaudeInterpreter` en `src/interpret/`, con el SDK `@google/genai`. La interfaz `Interpreter` ya existe (los tests inyectan un falso).
- Selección por `.env`: `QB_LLM_PROVIDER=gemini|anthropic`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-2.5-flash-lite`.
- Adaptar el esquema JSON (`src/interpret/schema.ts`): Gemini soporta `anyOf` y `type: "null"`, pero hay que confirmar contra la documentación si acepta `type: ['string','null']`. Si no, convertir `nstr`/`nnum` a `anyOf`.
- Zod sigue validando la salida; un JSON inválido se rechaza igual que hoy.
- Se **mantiene la llamada `verify`**: el bot coloca dinero real.
- Pasar a Gemini el texto del OCR local de Apple Vision como apoyo para leer boletas.
- Config en `src/config/app-config.ts` (bloque `llm`).

### F2 · Verificación de resultados
- Reemplazar el web search de Claude en `src/verify/web-lookup.ts` por Google Search grounding de Gemini.
- Cuota gratuita de grounding: 2.5 Flash-Lite, 1.500 consultas al día. 3.5 Flash-Lite, 5.000 al mes (compartidas entre los modelos 3.x).
- `parseVerdicts` ya extrae el JSON del texto con regex, así que no depende del modo estructurado.

### F3 · Control de gasto en pesos
- Registrar tokens y costo por llamada en SQLite, con resumen mensual en MXN.
- Tope mensual configurable `QB_LLM_BUDGET_MXN` (ej. 100). Al 80% avisa por el bot de Telegram; al 100% deja de interpretar y avisa.
- **Sin fallback silencioso a Claude.** Si Gemini falla (429/5xx), reintenta con espera y avisa.
- Además, alerta de presupuesto en Google Cloud Billing.

### F4 · Validar antes de cortar
- Repetir con Gemini los mensajes guardados en `logs/bets-*.jsonl`, que ya traen la interpretación de Claude, y comparar campo por campo: cuota, línea, selección, parlay. No gasta nada de Claude.
- Comprobar si hay imágenes guardadas. Si no, solo se comparan los casos de texto, y se dice.
- Criterio propuesto: cuotas y selecciones coinciden en casi todos los casos; toda discrepancia se revisa a mano antes de cortar.
- Si 2.5 Flash-Lite falla en boletas, probar 3.5 Flash-Lite.

### F5 · Corte
- Cambiar el proveedor en `.env` y reiniciar el servicio (`tools/service.sh`).
- Quitar la dependencia de `ANTHROPIC_API_KEY` en `src/app/system.ts` (el `verifier` se crea solo si hay key) y en `src/app/orchestrator.ts` (mensajes "falta ANTHROPIC_API_KEY").
- Tests unitarios y de integración con un cliente Gemini falso, como hoy con Claude.

## Riesgos
- **Precisión con imágenes**: Flash-Lite es el modelo más pequeño. F4 la mide antes de cortar.
- **Privacidad**: en el free tier Google usa los datos para mejorar sus productos. La página de precios también dice "sí" para el tier de pago, lo cual parece raro y **hay que verificarlo en las condiciones del servicio** antes de activar el pago. Los mensajes son de canales públicos de tipsters.
- **Free tier**: límites no publicados ni garantizados. Para el servicio 24/7 usar el tier de pago.

## Fuera de alcance
- `orchestrator/` (Python) también usa Anthropic. No se toca salvo que siga en uso; el servicio 24/7 corre el código TypeScript.

## Fuentes
- https://ai.google.dev/gemini-api/docs/pricing
- https://ai.google.dev/gemini-api/docs/structured-output
- https://platform.claude.com/docs/en/about-claude/pricing
