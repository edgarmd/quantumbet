# Gemini para QuantumBet: pago y pasos (lo que tienes que hacer tú)

Estado al 2026-10-08: el código del intérprete con Gemini ya está hecho y probado con un cliente falso (commit `3300a7c`),
pero **no se ha probado contra la API real** porque falta la cuenta con facturación y la key. El bot está **detenido** y el servicio
automático **desinstalado** hasta que termines estos pasos.

---

## 1. Qué pagar y cuánto

| Qué | Link | Precio |
|---|---|---|
| **API de Gemini: prepago mínimo (esto es lo único necesario)** | https://aistudio.google.com/projects | **$5 USD ≈ 90–95 MXN**, una sola vez |
| Crear la API key | https://aistudio.google.com/apikey | gratis |
| *(Opcional, NO necesario para el bot)* Google AI Pro, para tu uso personal | https://one.google.com/ai | 395 MXN/mes |

- Tipo de cambio de referencia: ~18 MXN por dólar (FIX del DOF 17.97 el 2026-10-07); con comisión de tarjeta calcula ~18.5.
  El cobro es **en USD** y tu banco hace la conversión (no confirmé que Google ofrezca cobrar en MXN).
- **Cuánto dura:** con Gemini 2.5 Flash-Lite estimo ~25 MXN por cada 1.000 picks (estimación mía, sin medir: 2 llamadas por pick,
  ~6k tokens de entrada y ~2k de salida en total). Con $5 USD (~92 MXN) alcanza para meses a tu volumen de picks.
- **El prepago es tu tope duro:** al llegar a $0 el servicio se detiene (no hay sobregiro). Los créditos caducan a los 12 meses.
  Además el bot tiene su propio tope mensual estimado: `QB_LLM_BUDGET_MXN` (150 por omisión) con aviso por Telegram al 80 % y al 100 %.
- Google AI Pro (395 MXN) incluye $10 USD/mes de crédito de API, pero hay que reclamarlo cada mes en https://developers.google.com
  ("Activate Developer Benefits") y **solo se aplica si ya hay un prepago activo**. No lo compres solo por el bot.

---

## 2. Pasos (en orden)

### Paso 1 — Entra a AI Studio con tu cuenta de Google
https://aistudio.google.com/ (usa la cuenta que quieras que pague; puede ser la de montebit u otra).

### Paso 2 — Activa la facturación con prepago ($5 USD)
1. Abre https://aistudio.google.com/projects
2. En el proyecto (si no hay, crea uno con **Create project**), pulsa **Set up billing**.
3. Elige o crea una cuenta de facturación de Google Cloud y agrega tu tarjeta.
4. Elige el modelo **Prepago (Prepay)**, no postpago.
5. Compra el mínimo: **$5 USD**.
6. **Deja la recarga automática APAGADA** (así el prepago es tope duro).

### Paso 3 — Crea la API key
1. Abre https://aistudio.google.com/apikey
2. **Create API key** → elige el proyecto del Paso 2 (el que ya tiene facturación).
3. Copia la key (empieza con `AIza…`).

### Paso 4 — Pon la key en tu `.env` (NO me la pegues en el chat)
Edita `/Users/guillermo/Documents/quantumbet/.env` y agrega o cambia estas líneas:

```
GEMINI_API_KEY=AIza...tu_key...
QB_LLM_PROVIDER=gemini
GEMINI_MODEL=gemini-2.5-flash-lite
QB_LLM_BUDGET_MXN=150
QB_USD_MXN=18.5
```

- La línea `ANTHROPIC_API_KEY` ya está comentada (desactivada) a propósito: no la descomentes.
- `.env` está en `.gitignore`: no se sube a GitHub.

### Paso 5 — Comprueba que la key funciona (en tu terminal, desde la carpeta del proyecto)

```
set -a; source .env; set +a
curl -s "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent" \
  -H "x-goog-api-key: $GEMINI_API_KEY" -H "content-type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Responde solo: ok"}]}]}'
```

- Debe responder un JSON con `"text": "ok"`.
- Si dice `RESOURCE_EXHAUSTED` / "prepayment credits depleted" / "billing": el prepago del Paso 2 no quedó activo o la key es de otro
  proyecto (sin facturación). Crea la key en el proyecto que sí tiene facturación.
- Si dice `API key not valid`: la key está mal copiada.

### Paso 6 — Avísame: "pagado"
Con eso hago el resto (ver sección 3). No necesito la key: la leo del `.env`.

---

## 3. Qué haré yo cuando me digas "pagado"

1. **F4 — validar antes de cortar:** repetir con Gemini los mensajes guardados de tus canales y compararlos campo por campo (cuota, línea,
   selección, parlay) con lo que Claude ya había extraído. No gasta nada de Claude. Si Flash-Lite lee mal las boletas, pruebo
   `gemini-3.5-flash-lite` o, como plan B, Qwen3.8-Flash (ya implementado: `QB_LLM_PROVIDER=qwen`).
2. **F5 — corte:** dejar Gemini como proveedor, probar un pick real de punta a punta (canal → intérprete → menú de Telegram con las
   4 casas) y volver a levantar el servicio.
3. Mostrarte el gasto estimado en pesos (`qb status` y el aviso de Telegram al 80 %).

---

## 4. Antes de volver a levantar el servicio 24/7 (también te toca a ti)

El repositorio está en `~/Documents`, que macOS protege. Un servicio automático que lee ahí **se queda bloqueado esperando un permiso**.
Elige UNA:

- **A (recomendada):** ejecuta `tools/service.sh install` y, cuando macOS muestre «node quiere acceder a archivos de la carpeta
  Documentos», pulsa **Permitir**. Se hace una sola vez.
- **B:** Ajustes del Sistema → Privacidad y seguridad → **Acceso total al disco** → agrega
  `/Users/guillermo/.nvm/versions/node/v22.22.2/bin/node`.
- **C:** mover el repositorio fuera de Documents (por ejemplo a `~/quantumbet`) y reinstalar el servicio.

Los logs del servicio ahora van a `~/Library/Logs/quantumbet/` (`tools/service.sh logs` los sigue).

---

## 5. Otras cosas que quedaron pendientes

- **1xBet:** su servidor dejó de responder desde tu IP (bloqueo por el volumen de peticiones del 2026-10-08). No hay nada que hacer: se
  recupera solo; el bot lo marca "no disponible" mientras tanto.
- **Condiciones de datos de Gemini:** la página de precios sugiere que Google puede usar tus datos incluso en el tier de pago
  (en el gratuito sí los usa). Los mensajes son de canales públicos de tipsters, pero revisa los términos antes de dar de alta datos
  propios: https://ai.google.dev/gemini-api/terms
- **Sin intérprete mientras tanto:** el bot no interpreta picks de canales hasta que Gemini esté listo; `qb apostar` (texto sin LLM)
  sigue funcionando para crear tickets a mano.
- **Si prefieres no pagar nada:** el tier gratuito de Gemini existe (sin tarjeta) pero Google usa tus datos y sus límites no están
  garantizados; sirve solo para pruebas, no para el servicio 24/7.

---

## 6. Resumen de una línea
Paga **$5 USD (~92 MXN)** en https://aistudio.google.com/projects (prepago, sin recarga automática) → crea la key en
https://aistudio.google.com/apikey → ponla en `.env` como `GEMINI_API_KEY` → prueba el `curl` → dime **"pagado"**.
