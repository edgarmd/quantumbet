# 01 · Arquitectura de Playdoit (reconocimiento)

> Investigación realizada el 2026-09-24 contra `https://www.playdoit.mx` sin sesión iniciada.
> Todas las conclusiones de este documento están respaldadas por capturas de red, código del SDK
> y mediciones reproducibles (`tools/research/*.mjs`).

## Resumen ejecutivo

| Hallazgo | Impacto en la automatización |
|---|---|
| El sportsbook **no es propio**: es **Altenar** (producto "WSDK", integración `playdoit2`) embebido en el shell React de Playdoit. | La lógica, el DOM y la API del sportsbook son los de Altenar, no los de Playdoit. La documentación de integración de Altenar para operadores aplica. |
| El SDK expone una **API JS pública** en `window.altenarWSDK` (`set`, `toggleSelections`, `subscribe`, `resumeActivity`…). | Se pueden cargar selecciones y monto en el cupón **sin navegar ni hacer clicks** (4–40 ms). |
| Los datos (eventos, mercados, cuotas) salen de una **API JSON pública y anónima** (`sb2frontend-altenar2.biahosted.com`). | Evento/mercado/selección se resuelven **fuera del navegador** en ~90–150 ms por llamada. |
| El sportsbook se renderiza dentro de un **Shadow DOM abierto** (`#altenar > div`). | Selectores CSS de Playwright atraviesan el shadow root; XPath no. |
| `www.playdoit.mx` está detrás de **Cloudflare**, que **bloquea Chromium headless y clientes HTTP** (403 "Acceso bloqueado"). | La automatización debe usar un **navegador con ventana (headed)**. No se intenta evadir la protección. |
| Las cuotas se actualizan **por polling** (no hay WebSocket de cuotas). | Nuestras lecturas directas son tan frescas como las de la UI. |
| El enrutado del sportsbook es por **hash** (`/#page=event&eventId=…`). | Navegación instantánea sin recargar; deep-links posibles. |

## Capas de la web

```text
┌───────────────────────────────────────────────────────────────────────────────┐
│ www.playdoit.mx  (Cloudflare · React 18 + MobX · webpack · Sentry)            │
│  Shell de Playdoit: cabecera, login/registro, casino, cajero, modales, cookies │
│  API propia: /api/config/*, /api/menu, /api/player/*, /api/payment/* ...       │
│                                                                               │
│  ┌──────────────────────────────── #altenar ───────────────────────────────┐  │
│  │  <div> ── shadowRoot (open) ── Altenar WSDK (React + styled-components)  │  │
│  │    widgets: WSportMenu, WEventDetailsMarkets, WBetSlip, WEventSearch ... │  │
│  └──────────────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────────────────────────────────────────────┘
          │ window.altenarWSDK (API pública de integración)
          ▼
 Altenar (biahosted.com / biahosted.net, también detrás de Cloudflare)
   sb2wsdk-altenar2.biahosted.com/altenarWSDK.js      loader del SDK (no-cache)
   sb2wsdk-cdn-altenar2.biahosted.net/*               bundles del SDK (max-age 3600)
   sb2frontend-altenar2.biahosted.com/api/            DATOS: eventos, mercados, cuotas (público)
   sb2integration-altenar2.biahosted.com/api/         configuración de widgets (1.45 MB, CDN max-age 60)
   sb2auth-altenar2.biahosted.com/api/                auth del SDK (SignIn/Refresh con token del shell)
   sb2betgateway-altenar2.biahosted.com/api/          COLOCACIÓN de apuestas  ⚠ prohibido
   sb2betslip-altenar2.biahosted.com/api/             reservas/validaciones de cupón
   sb2bethistory-gateway-altenar2.biahosted.com/api/  historial
   mq.thesports01.com (wss, MQTT)                     tracker de partido en vivo (no cuotas)
```

### Identificación del proveedor

- Globals en la página: `altenarWSDK`, `altenarWSDKOrigins`, `__WSDK_LOADED__`, `__WSDK_ROUTER_TYPE__ = "memory"`, `__WSDK_THEME__`.
- Parámetros comunes de todas las llamadas del sportsbook:
  `culture=es-ES&timezoneOffset=360&integration=playdoit2&deviceType=1&numFormat=en-GB` (+ `countryCode=MX` en algunas).
- El shell monta el sportsbook con:
  `altenarWSDK.init({ integration: skinid, culture, token, oddsFormat: 2 /* americano */ })`
  y `altenarWSDK.addSportsBook({ container: #altenar, props: { routerType: "memory", ... } })`.

## Cloudflare y protección anti-bot

Pruebas realizadas:

| Cliente | Resultado en `www.playdoit.mx` |
|---|---|
| Chrome del usuario (extensión) | 200, sitio completo |
| Chromium **headless** (Playwright, UA `HeadlessChrome`) | **403 "Acceso bloqueado"** (página propia con Ray ID + IP) |
| `curl` | **403** |
| Chromium **con ventana** controlado por Playwright | 200, sitio completo |
| API de datos Altenar (`sb2frontend…/api/…`) vía `fetch`/`curl` | 200 (pública, cacheable `max-age=3`) |

Decisión: **la automatización usa un navegador con ventana** y un perfil persistente donde el usuario
inicia sesión manualmente. **No** se implementa ninguna técnica de evasión (spoofing de user-agent o
fingerprint, parches de `navigator.webdriver`, resolución de captchas). Si Cloudflare presenta un
desafío o bloqueo, el motor **se detiene y lo reporta** (`CAPTCHA_OR_CHALLENGE`, `ACCESS_BLOCKED`).

> Nota de riesgo: la mayoría de casas de apuestas prohíben en sus términos el uso de herramientas
> automatizadas. Mantener la confirmación final en manos humanas (lo que este motor hace por diseño)
> reduce el riesgo pero no lo elimina. Revisa los T&C de Playdoit.

## Secuencia de carga (medida, sin sesión, headed, 1440×900)

| t (ms desde `goto`) | Evento |
|---:|---|
| ~1 050 | `DOMContentLoaded` del shell |
| ~1 150 | `/api/config/settings`, `/api/menu`, `/api/games/betting` (shell) |
| ~2 200 | `altenarWSDK.js` + `wsdk-core` + ~40 chunks (CDN, caché 1 h) |
| ~2 250 | `GetWidgetsConfiguration` (1.45 MB, CDN HIT ~60 ms), `StaticTranslations`, `GetDefaultSystemParams` |
| ~2 400 | Shadow root adjunto a `#altenar > div` |
| ~2 900 | `onSportsbookReady` + widgets listos (`WBetSlip`, `WEventDetailsMarkets`…) |
| ~3 600 | Mercados del evento renderizados **sin skeletons** (deep-link a evento) |

Observado en pruebas repetidas: **ocasionalmente el shell no llega a montar el sportsbook** en un perfil
nuevo (sin `altenarWSDK` ni shadow root tras >40 s; no hay bloqueo ni error de red visible). Una recarga lo
resuelve. El motor espera 12 s (el montaje normal tarda ~2–4 s) y recarga una vez.

Conclusión: **una carga en frío cuesta ~3–4 s**. Por eso la arquitectura mantiene la página
**abierta y caliente** permanentemente; la carga nunca debe estar en el camino crítico de una apuesta.

## Estado persistido en el navegador

| Clave `localStorage` | Contenido |
|---|---|
| `WSDK_playdoit2_betSelections` | Selecciones del cupón (objetos completos: `odd`, `event`, `market`, `status`…) |
| `WSDK_playdoit2_betStakes.single` / `.multiple` / `.system` | Montos por tipo de apuesta |
| `WSDK_playdoit2_betSlip` | `betType` (0 sencilla, 1 múltiple, 2 sistema…), `showEmpty` |
| `WSDK_playdoit2_betSlipOptions` | Política de cambio de cuota |
| `WSDK_playdoit2_odd_format` | `2` = americano |

Esto convierte a `localStorage` en una **fuente de verdad legible** para validar el cupón sin depender del DOM.

## Otros componentes de la página

- **Banner de cookies** (informativo, no bloquea interacción). No se acepta automáticamente.
- **Freshchat** (`#fc_widget`, botón flotante abajo a la derecha).
- Tracking: GTM, Optimove, Frosmo, Branch, Fanplayr, Sentry, Sportradar tag manager. Ninguno bloquea la
  ejecución, pero añaden ruido de red; pueden bloquearse en el contexto de automatización para reducir
  CPU/red (ver `06-rendimiento-mediciones.md`).
- Juego responsable: sesión por defecto de 4 h (`rgDefaultSessionTime`), cool-off, límites. Pueden
  mostrar modales o cerrar la sesión.
- SDK: temporizador de inactividad por defecto de **2 700 s** sin `mousemove` → `onUserActivityChange:
  inactive` (detiene polling). La API pública `altenarWSDK.resumeActivity()` lo reanuda.
