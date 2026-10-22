# 05 · Integración con el proyecto principal

El motor es un módulo independiente con **dos fronteras** equivalentes:

## A. Servicio HTTP local (recomendado)

El navegador debe vivir en un proceso de larga duración (página caliente, índice en memoria). Por eso
la integración natural es un servicio local:

```bash
npm run serve            # QB_HTTP_PORT=8787, escucha en 127.0.0.1
```

| Método | Ruta | Cuerpo / respuesta |
|---|---|---|
| `POST` | `/v1/bets/prepare` | `BetRequest` → `PrepareResult` (HTTP 200 siempre que haya resultado; 400 si inválido) |
| `GET` | `/v1/health` | estado de navegador, SDK, sesión, índice (nº eventos, edad), cola |
| `POST` | `/v1/betslip/clear` | vacía el cupón (pasa por la cola: nunca interrumpe una preparación) |
| `GET` | `/v1/metrics` | resumen de latencias de la sesión |
| `GET` | `/v1/schema` | JSON Schema de `BetRequest` |

Autenticación opcional con `QB_HTTP_TOKEN` (cabecera `Authorization: Bearer …`).

Cliente mínimo (Python, por si el proyecto principal es Python):

```python
import requests
r = requests.post("http://127.0.0.1:8787/v1/bets/prepare", json={
    "version": 1, "requestId": msg_id, "receivedAt": received_iso,
    "sport": "soccer", "league": "Liga MX",
    "event": {"home": "Atlante", "away": "Monterrey"},
    "market": {"kind": "moneyline"}, "selection": {"side": "away", "team": "Monterrey"},
    "odds": {"format": "american", "value": 100}, "stake": {"amount": 200},
}, timeout=10)
result = r.json()   # result["status"] in ("READY", "FAILED", "REJECTED")
```

Cliente Node/TS: `fetch` con el mismo cuerpo, o import directo (B).

## B. Import en proceso (TypeScript)

```ts
import { PlaydoitEngine, loadConfig } from 'quantumbet-playdoit';
const engine = new PlaydoitEngine(loadConfig());
await engine.start();                 // abre el perfil persistente, calienta página e índice
const result = await engine.prepare(betRequest);
```

## Responsabilidades en la frontera

| Proyecto principal | Este motor |
|---|---|
| Recibir/parsear mensajes, OCR | Validar `BetRequest` |
| Decidir monto y política de precio | Resolver evento/mercado/selección |
| Deduplicar tips (idempotencia por `requestId`) | Preparar y validar el cupón |
| Decidir qué hacer con `FAILED/REJECTED` | Reportar errores tipados y tiempos |
| Confirmación final (humano) | **Nunca** confirmar |

## Pasos para integrar desde la otra máquina

1. Clonar/copiar `quantumbet` junto al repo principal (o como subcarpeta `packages/playdoit-engine`).
2. `npm ci` · `npx playwright install chromium` (o `QB_BROWSER_EXECUTABLE` a un Chrome/Chromium local).
3. `npm run login` → iniciar sesión manualmente en la ventana (perfil en `.profile/`).
4. `npm run serve` y apuntar el proyecto principal a `http://127.0.0.1:8787`.
5. Mapear la salida del parser al `BetRequest` (ver `docs/diseno/02-modelo-normalizado-de-apuesta.md`).
