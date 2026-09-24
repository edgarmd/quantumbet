# 07 · Comparativa de estrategias de búsqueda y selección

## Estrategias evaluadas

| | Estrategia | Descripción |
|---|---|---|
| **A** | UI | Buscador del sportsbook → click en resultado → mercado → cuota → monto por UI |
| **B** | Red directa | `SearchEvents` + listado/detalle por API para obtener `oddId`; añadir con `set({oddIds})` |
| **C** | Caché/índice | Índice local de eventos + mercados principales precargado y refrescado en segundo plano |
| **D** | Directa + UI fallback | B/C como camino principal; UI (ARIA) si falla la API del SDK |
| **E** | **SDK-first híbrido** (descubierta) | C como resolución primaria, B como fallback de resolución, snapshot `GetEventsByOdds` para validar precio, `toggleSelections` para añadir (0 red), `set({oddIds})` y UI como fallbacks escalonados, validación por `localStorage`/eventos |

## Evaluación

| Criterio | A · UI | B · Red directa | C · Índice | D · Directa+UI | **E · SDK-first híbrido** |
|---|---|---|---|---|---|
| Velocidad típica | ~3 000 ms | ~300–450 ms | ~40–230 ms | como B/C | **~100–180 ms** (≈10 ms con datos frescos) |
| Estabilidad | Baja: DOM en shadow, sliders, skeletons, textos | Alta: JSON estable | Alta | Alta | Alta (validación en cada paso) |
| Mantenimiento | Alto (selectores) | Bajo | Medio (refresco, alias) | Medio | Medio |
| Complejidad | Media | Baja | Media | Media-alta | Media-alta |
| Dependencia de UI | Total | Solo para ver el cupón | Solo para ver el cupón | Parcial (fallback) | Mínima (fallback) |
| Dependencia de endpoints internos | Ninguna | Alta (API pública de datos) | Alta | Alta | Alta + contrato interno `toggleSelections` (con fallback al público `set`) |
| Debugging | Difícil (timing visual) | Fácil (JSON) | Fácil | Medio | Fácil: cada etapa con logs, tiempos y snapshot |
| Tolerancia a cambios de Playdoit | Baja | Alta: Playdoit solo embebe Altenar | Alta | Alta | Alta |
| Tolerancia a cambios de Altenar | Baja | Media | Media | Media | Media-alta (3 niveles de fallback) |
| Acentos / abreviaturas / e-sports | Frágil (búsqueda substring) | Frágil (misma búsqueda) | **Robusto** (normalización propia) | Robusto si usa C | **Robusto** |
| Frescura de cuota | La de la UI (polling 5–60 s) | Fresca | Depende del refresco | — | **Fresca** (snapshot por apuesta) |

## Decisión

**Estrategia E (SDK-first híbrido)**. Es la más rápida sin sacrificar robustez porque:

1. La resolución (lo más frágil: nombres) se hace sobre un **índice local normalizado** que tolera
   acentos, abreviaturas, tabuladores, marcadores (F)/Sub-21 y excluye e-sports — cosas que la búsqueda
   del sitio no hace.
2. El precio se valida con un **snapshot fresco por apuesta** (`GetEventsByOdds`, ~95 ms) — lo mismo que
   haría el cupón, pero antes y sin esperar su polling.
3. La mutación del cupón usa la **API del SDK** (4–40 ms) y se **valida contra el estado persistido**
   (`localStorage`) y los eventos del SDK; nunca se asume éxito.
4. Cada capa tiene fallback: índice → `SearchEvents`; mercados del índice → `GetEventDetails`;
   `toggleSelections` → `set({oddIds})` → click UI por ARIA.

### Escalera de fallbacks (añadir al cupón)

```text
1. toggleSelections(objeto construido desde snapshot)     ~5 ms     contrato interno
      ↓ validación falla / excepción
2. set({ oddIds: [id], clearBetSlip: true })               40–220 ms API pública de integración
      ↓ validación falla
3. UI: hash #page=event&eventId=… → getByRole('button', {name: /^Sel [+-]\d+$/}) dentro de la caja del mercado
      ↓ falla
4. ERROR tipado (BETSLIP_ADD_FAILED) con evidencia (screenshot + estado)
```

### Por qué no solo A

Tres segundos por apuesta, dependencia de sliders para líneas, skeletons y textos en español; cualquier
cambio visual rompe el flujo. Se conserva únicamente como último fallback.

### Por qué no solo B

La búsqueda del sitio es sensible a acentos, sin tokenización y contaminada con e-sports; además suma
~150 ms por apuesta que un índice local elimina.
