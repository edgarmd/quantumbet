# Memoria de cuotas

El sistema recuerda cada cuota que ve, para que **cuando una apuesta no pueda prepararse no se pierda la
información** (última cuota conocida, qué había disponible) y como historial para análisis.

## Qué se guarda

| Tabla | Contenido | Política |
|---|---|---|
| `odds_latest` | una fila por `oddId`: evento, tipo de mercado, nombre, línea, precio, estado, hora, fuente | se actualiza **solo si cambia**; nunca se borra (conserva el último estado de selecciones que desaparecieron) |
| `odds_history` | serie temporal | cada cambio de cuotas vistas en apuestas o detalles de evento; para el resto, un punto como máximo cada `QB_ODDS_HISTORY_SAMPLE_MS` (15 min) |
| `events` | evento, deporte, liga, local/visitante, inicio, nº de mercados, marcas (destacado, popular) | solo si cambió algo |
| `teams` | competidores y cuántas veces se han visto | — |

Fuentes: cada refresco del índice (~700 eventos), cada detalle de evento consultado, cada snapshot de
apuesta y el explorador de fútbol.

**Por qué muestreo:** el índice ve ~10 000 cuotas por minuto; guardar cada movimiento serían millones de
filas al día sin valor. Las cuotas relacionadas con apuestas sí se guardan completas.

## Rendimiento

`observeList` / `observeDetails` solo encolan trabajo (`setImmediate`); las escrituras van en una
transacción por lote. Un mapa caliente `oddId → {precio, estado}` descarta lo que no cambió sin tocar la
base. Nada de esto está en el camino crítico de una apuesta.

## Última cuota conocida

`lastKnown(evento, tipos de mercado, tipos de selección, línea, jugador)` busca por **clave semántica**, no
por `oddId` (las líneas pueden recrearse con otro id). Aparece en el reporte de disponibilidad:

```text
⚠ SINGLE · NO SE PUDO CONFIGURAR
✗ Xolos de Tijuana vs. Atlas — Total: Under 3.5 [no disponible]
   Solicitado: Under 3.5
   Estado: LÍNEA NO DISPONIBLE
   Mercado encontrado: Total (Xolos de Tijuana vs. Atlas)
   Disponible: Más de 1.5 @ 1.20 · Más de 2.5 @ 1.65 · Menos de 2.5 @ 2.20
   Última cuota conocida de Under 3.5: 1.30 (09:31)
```

## Consultar

```bash
qb odds "Monterrey"      # cuotas actuales del evento con mini-historial
qb odds 17641964
qb football export --date 2026-09-27   # eventos + cuotas en JSON para análisis
```
