# Intérprete gratis mientras Gemini está en pausa: NVIDIA Build (NIM) — 2026-10-08

Gemini queda en pausa **una semana** (decisión del usuario). Mientras tanto, el intérprete usa una opción **gratis**:
el catálogo de API de NVIDIA (`build.nvidia.com`, NIM — NVIDIA Inference Microservices), con más de 80 modelos.

**Nada de código nuevo hace falta.** El proveedor `qwen` de `src/interpret/qwen.ts` ya habla con *cualquier* endpoint
compatible con OpenAI (Alibaba, OpenRouter, NVIDIA...) — el comentario del propio `.env.example` ya mencionaba NVIDIA
como host alternativo. Solo hay que apuntarlo a NVIDIA con una key gratis. Lo único que agregué hoy: dos modelos de
NVIDIA en la tabla de precios (`src/interpret/pricing.ts`) marcados a **$0** (si no, el sistema los trataría como el
modelo conocido más caro "para nunca subestimar el gasto" y dispararía el tope de presupuesto sin haber gastado nada real).

## 1. Qué modelo usar

El intérprete manda imágenes cuando el pick llega como captura de pantalla (no solo texto), así que el modelo **tiene
que soportar visión**. De los modelos gratis listados en `build.nvidia.com` (ver la captura que compartiste):

| Modelo | Visión | Notas |
|---|---|---|
| **`deepseek-ai/deepseek-v4.1-flash`** (recomendado) | sí | multimodal, pensado para razonamiento/documentos/agentes, contexto hasta 1M tokens; en comparativas de terceros gana a Kimi K3 en la mayoría de benchmarks compartidos |
| `moonshotai/kimi-k3` (plan B) | sí | también multimodal, modelo mucho más grande (2.8T parámetros, 104B activos) → puede ser más lento en el tier gratis |
| `nvidia/nemotron-3.5-lightning` | **no, solo texto** | rápido y compacto, pero **no puede leer capturas de pantalla** — úsalo solo si confirmas que tus canales mandan picks en texto, nunca en imagen |

Recomendación: `deepseek-ai/deepseek-v4.1-flash`. Si se ve lento o da muchos 429 (límite de peticiones), cambia a
`moonshotai/kimi-k3` solo editando `QWEN_MODEL` en `.env` (no hace falta tocar código).

**Límite del tier gratis (no es un SLA oficial de NVIDIA, son reportes de la comunidad):** ~40 peticiones por minuto
**por cuenta** (no por modelo) — compartido entre todo lo que uses con esa key. NVIDIA lo describe como "experiencia de
prueba", no pensado para producción 24/7, pero alcanza de sobra para una semana de picks de tus 14 canales (el
intérprete hace 2 llamadas por pick: extraer + verificar).

## 2. Pasos (los tienes que hacer tú: hay un captcha y verificación de correo)

Intenté automatizarlo hasta donde se puede: llegué al formulario de "Create Your Account" con tu correo ya puesto.
Ahí NVIDIA pone un **hCaptcha** ("selecciona los animales que miran hacia otro lado") antes de poder enviarlo — a
propósito no lo resuelvo yo (sería saltarme su protección anti-bots, y de todos modos es un reto visual pensado para
que solo lo resuelva una persona). Son ~3 minutos tuyos:

### Paso 1 — Entra a build.nvidia.com y abre el modelo
https://build.nvidia.com/deepseek-ai/deepseek-v4.1-flash

### Paso 2 — Pide la API key
En el panel derecho de la página del modelo, pulsa **Get API Key**.

### Paso 3 — Crea tu cuenta (o inicia sesión si ya tienes una de NVIDIA/CUDA)
1. Escribe tu correo (puede ser `guillermo@montebit.io` u otro que prefieras).
2. Si es nuevo, te pide crear una contraseña y te manda un correo de verificación: ábrelo y confirma.
3. Al terminar vuelves a la página del modelo y ahí aparece la key (empieza con `nvapi-...`). **Cópiala ya**: algunos
   reportes dicen que después no se puede volver a ver completa.

### Paso 4 — Pon la key en tu `.env` (NO me la pegues en el chat)

```
QB_LLM_PROVIDER=qwen
QWEN_BASE_URL=https://integrate.api.nvidia.com/v1
QWEN_MODEL=deepseek-ai/deepseek-v4.1-flash
QWEN_API_KEY=nvapi-...tu_key...
```

- Deja `GEMINI_API_KEY` como está (comentada o no): no se usa mientras `QB_LLM_PROVIDER=qwen`. Al volver de la pausa,
  basta con poner `QB_LLM_PROVIDER=gemini` de nuevo; nada se borra.
- `.env` está en `.gitignore`: no se sube a GitHub.

### Paso 5 — Comprueba que la key funciona

```
set -a; source .env; set +a
curl -s "$QWEN_BASE_URL/chat/completions" \
  -H "authorization: Bearer $QWEN_API_KEY" -H "content-type: application/json" \
  -d '{"model":"'"$QWEN_MODEL"'","messages":[{"role":"user","content":"Responde solo: ok"}]}'
```

Debe responder un JSON con `"content":"ok"` (o similar). Si da 401: la key está mal copiada o no confirmaste el correo.
Si da 429: espera un minuto y repite (límite de peticiones por minuto).

### Paso 6 — Avísame: "pagado" no aplica aquí, dime "lista la key de NVIDIA"
Con eso reinicio el bot con este proveedor y pruebo un pick real de punta a punta.

## 3. Qué haré yo cuando me confirmes

1. Repetir con este modelo los mensajes guardados de tus canales y comparar contra lo que Claude/Gemini ya habían
   extraído (igual que el plan para Gemini en [gemini-pago-y-pasos.md §3](archivo/gemini-pago-y-pasos.md)).
2. Si `deepseek-v4.1-flash` falla mucho (429 constantes, respuestas mal formadas), cambio a `moonshotai/kimi-k3` sin
   tocar código, solo `.env`.
3. Al cumplirse la semana de pausa de Gemini, te aviso para decidir si vuelves a Gemini, te quedas con NVIDIA (gratis
   pero "de prueba", sin garantía de que siga así) o usas Qwen de pago (~25 MXN/1000 picks, ya probado).

## 4. Términos y privacidad (léelo antes de mandar datos reales)

Los mensajes de tus canales son de tipsters públicos, pero el catálogo de NVIDIA es explícitamente una "experiencia de
prueba" (NVIDIA API Trial Terms of Service) — revisa los términos antes de depender de esto para algo más que una
semana: https://build.nvidia.com (enlace a términos en el pie de página).

## 5. Resumen de una línea
Abre https://build.nvidia.com/deepseek-ai/deepseek-v4.1-flash → **Get API Key** → crea cuenta/confirma tu correo →
copia la key `nvapi-...` → ponla en `.env` como arriba → corre el `curl` → dime **"lista la key de NVIDIA"**.
