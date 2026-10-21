# Documentación · QuantumBet

## Sistema (vigente)

- [Arquitectura](architecture.md) · [Parlays](parlays.md) · [Mercados](markets.md) · [Normalización de mercados](market-normalization.md)
- [Plan del día: casas, carpeta y canales silenciados](plan-del-dia.md) · [Operación 24/7](operacion-24-7.md) · [Colocación real: especificación para implementar/auditar](colocacion-real-spec.md) · [Varias casas: Playdoit, Ivibet, Betway](casas-de-apuestas.md) · [1xBet México (borrador)](onexbet.md) · [Betway México (borrador)](betway.md) · [Novibet México (investigación inicial)](novibet.md) · [Telegram (solo lectura)](telegram.md) · [Memoria de cuotas](odds-memory.md) · [Explorador de fútbol](football-events.md) · [CLI](cli.md) · [Rendimiento](performance.md)

> Los documentos de `diseno/` describen el motor v1 (una selección por apuesta); el modelo vigente es
> `Bet` v2 (ver [parlays](parlays.md)) y la integración ya no es entre dos proyectos (ver [arquitectura](architecture.md)).


## Investigación (fases 1–3, 6)

1. [Arquitectura de Playdoit](investigacion/01-arquitectura-de-playdoit.md) — Altenar WSDK embebido, dominios, Cloudflare, carga, estado persistido
2. [Navegación y rutas](investigacion/02-navegacion-y-rutas.md) — enrutado por hash, flujo real mínimo, identificadores
3. [DOM y selectores](investigacion/03-dom-y-selectores.md) — shadow DOM, displayName, ARIA, catálogo con estabilidad
4. [Red, API y modelo de datos](investigacion/04-api-red-y-modelo-de-datos.md) — endpoints, parámetros, enums, catálogo de mercados, endpoints prohibidos
5. [Cupón y API del SDK](investigacion/05-cupon-betslip-y-wsdk.md) — `set`, `toggleSelections`, eventos, `localStorage`, mensajes, tiempos
6. [Rendimiento y mediciones](investigacion/06-rendimiento-y-mediciones.md) — latencias, presupuesto, resultados del motor
7. [Comparativa de estrategias](investigacion/07-comparativa-de-estrategias.md) — A (UI) … E (SDK-first híbrido), decisión
8. [Parlays en Playdoit](investigacion/08-parlays-en-playdoit.md) — `betType`, monto múltiple, cuota combinada, incompatibilidad mismo-evento
9. [Catálogo real de mercados](investigacion/09-catalogo-de-mercados.md) — fútbol, tenis, básquet con prioridades (datos en `investigacion/data/`)

## Plan

- [Plan de integración betbot + QuantumBet](plan/00-plan-de-integracion.md) — análisis, decisiones, arquitectura unificada, hitos
- [Migración del intérprete a Gemini 2.5 Flash-Lite](plan/01-migracion-a-gemini-flash-lite.md) — pendiente: ahorrar créditos de Anthropic, tope en MXN
- [IA gratis (Gemini capa gratuita / NVIDIA) + filtro de picks de pago, medido](ia-gratis.md) — **vigente**: cómo activarla, cómo medir y entrenar
- [Gemini: pago y pasos para activarlo](gemini-pago-y-pasos.md) — link de pago ($5 USD), key, `.env` y qué hago después
- [Intérprete gratis mientras Gemini está en pausa: NVIDIA Build (NIM)](nvidia-llm-gratis.md) — modelo recomendado, cuenta, key y `.env`
- [Plan 02: terminar 1xBet, Betway y automatizar Draftea](plan/02-plan-1xbet-betway-draftea.md) — arquitectura, carpetas, paquetes paralelos, spikes y decisiones pendientes

## Diseño (fases 4–5, 7–9)

1. [Arquitectura del automatizador](diseno/01-arquitectura-del-automatizador.md)
2. [Modelo normalizado de apuesta](diseno/02-modelo-normalizado-de-apuesta.md)
3. [Robustez y errores](diseno/03-robustez-y-errores.md)
4. [Observabilidad](diseno/04-observabilidad.md)
5. [Integración con el proyecto principal](diseno/05-integracion.md)
6. [Seguridad operativa](diseno/06-seguridad-operativa.md)

## Evidencia reproducible

- `tools/research/*.mjs` — scripts usados en la investigación (recon de red, flujos del cupón, benchmarks, UI path)
- `tools/debug/*.ts` — diagnósticos (ubicación del cupón, montaje del sportsbook, botón final)
- `tests/fixtures/altenar/` — respuestas reales capturadas el 2026-09-24 (`_meta.json`)
- `npm run bench` — benchmark del motor contra el sitio real
