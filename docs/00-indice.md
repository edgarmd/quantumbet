# Documentación · QuantumBet

**Empieza por la [guía rápida](GUIA.md)** (qué hace y con qué comando) · **[Todos los comandos](COMANDOS.md)** (CLI, bot de Telegram, servidor, 2FA, apuestas manuales).

## Uso diario

- [Plan del día: casas, carpeta, canales silenciados y montos](plan-del-dia.md) · [Operación 24/7](operacion-24-7.md) · [Comandos](COMANDOS.md)
- **[Funcionamiento: consideraciones para operarlo](FUNCIONAMIENTO.md)** (una compu, 2FA, costos, 24/7)
- **[Pendiente](pendiente.md)** (lista viva de lo que falta; la usa `/continua`)
- [Telegram (solo lectura)](telegram.md) · [IA gratis (Gemini / NVIDIA) y cómo medirla](ia-gratis.md) · [NVIDIA Build](nvidia-llm-gratis.md)
- [Jornada: análisis de partidos de Novibet (FKG Scout)](jornada.md)

## Casas

- [Novibet: feed, cupón, Bet Builder, básquetbol y avisos](novibet.md) · [Varias casas: Playdoit, Ivibet, Betway](casas-de-apuestas.md)
- [1xBet (borrador)](onexbet.md) · [Betway (borrador)](betway.md) · **[Que el bot pulse «Apostar»: guía corta](apostar-con-el-bot.md)** · [Colocación real: especificación](colocacion-real-spec.md)

## Cómo funciona por dentro

- [Arquitectura](architecture.md) · [Parlays](parlays.md) · [Mercados](markets.md) · [Normalización de mercados](market-normalization.md)
- [Memoria de cuotas](odds-memory.md) · [Explorador de fútbol](football-events.md) · [Rendimiento](performance.md)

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

## Archivo (histórico, ya no vigente)

- [`archivo/`](archivo/): el registro de avances hasta el 2026-10-02, el plan de integración betbot + QuantumBet, la migración y el
  pago de Gemini (hoy se usa la capa gratis), el plan de 1xBet/Betway/Draftea y los documentos de diseño del motor v1; [`betbot-orchestrator.md`](archivo/betbot-orchestrator.md), el README del betbot en Python (`orchestrator/`).

## Evidencia reproducible

- `tools/research/*.mjs` — scripts usados en la investigación (recon de red, flujos del cupón, benchmarks, UI path)
- `tools/debug/*.ts` — diagnósticos (ubicación del cupón, montaje del sportsbook, botón final)
- `tests/fixtures/altenar/` — respuestas reales capturadas el 2026-09-24 (`_meta.json`)
- `npm run bench` — benchmark del motor contra el sitio real
