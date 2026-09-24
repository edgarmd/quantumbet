# 02 · Navegación y rutas

## Estructura real (no la supuesta)

La estructura "Login → Deportes → Competencia → Evento → Mercado → Selección → Cupón" **no existe como
secuencia de páginas**. El sportsbook vive en la raíz (`/`) y todo el enrutado interno es por **hash**,
procesado por el shell y reenviado al SDK:

```js
// Shell de Playdoit (main.*.js), simplificado
window.addEventListener('hashchange', () => altenarWSDK.set(widgetSearchParse(location.hash)));
// widgetSearchParse convierte a número: eventId, sportId, horseRaceId, virtualSportId, outrightGroupId
// y a arrays numéricos: categoryIds, championshipIds, oddIds
```

| Pantalla | URL |
|---|---|
| Home / overview (ya incluye widgets del sportsbook y el cupón) | `https://www.playdoit.mx/` |
| Liga | `/#page=championship&championshipIds=10009` (Liga MX) |
| Evento prematch | `/#page=event&eventId=17641964&sportId=66` |
| Evento en vivo | `/#page=liveEvent&eventId=17585635&sportId=66` |
| Evento + selección al cupón | `/#page=event&eventId=…&sportId=…&oddIds=4531684143` |

### Flujo real mínimo hasta "apuesta preparada"

```text
[una sola vez, fuera del camino crítico]
  Abrir perfil persistente → https://www.playdoit.mx/ → (usuario inicia sesión manualmente)
  → esperar onSportsbookReady → página "caliente"

[por cada apuesta, sin navegación]
  resolver oddId (API pública, fuera del navegador)
  → altenarWSDK.toggleSelections(...) | altenarWSDK.set({ oddIds })   ← añade al cupón
  → altenarWSDK.set({ betSlipStake: { value, betType: 0, index: 0 } }) ← monto
  → expandir cupón (click en cabecera "BOLETO n")
  → validar (localStorage + eventos del SDK + DOM del cupón)
  → STOP: el usuario confirma manualmente
```

No hace falta navegar a la liga ni al evento: el cupón es un widget global presente en todas las vistas.

## Navegación por la UI (referencia / fallback)

- Menú lateral "Ligas Principales" (`WSportMenu`): click → `#page=championship&championshipIds=…`.
- Buscador (`WEventSearch`): `textbox "Ingrese el nombre del equipo o del campeonato"`; mínimo 3
  letras; **debounce de 500 ms**; resultados en el mismo widget; click → `#page=event…`.
- Breadcrumbs: `Fútbol > México > Liga MX > Atlante FC vs Monterrey`.
- Pestañas de mercados del evento: `Todas | Principal | Crear Apuesta | … | 1ª mitad | 2ª mitad | Tarjetas`.

## Tiempos de navegación medidos

| Acción | Tiempo |
|---|---:|
| Carga en frío `/#page=event…` hasta mercados renderizados sin skeletons | ~3 600 ms |
| Cambio de hash a otro evento con la página caliente (render de mercados) | ~850 ms |
| Búsqueda por UI hasta resultados visibles (incluye debounce 500 ms) | ~1 070 ms |
| Camino UI completo buscador → evento → cuota → cupón | **~3 045 ms** |

## Identificadores

| Entidad | Ejemplo | Estabilidad |
|---|---|---|
| `sportId` | 66 fútbol, 67 baloncesto, 75 fútbol americano, 76 béisbol, 68 tenis, 70 hockey | Estable (catálogo) |
| `catId` (país/categoría) | 560 México | Estable |
| `champId` (liga) | 10009 Liga MX, 2936 Premier, 3281 NFL, 3286 MLB, 2980 NBA | Estable entre temporadas (observado) |
| `eventId` | 17641964 | Estable durante la vida del evento (prematch → live mantiene id) |
| `market.id` | 1741896943 | Estable mientras exista el mercado; **cada línea es un mercado distinto** |
| `odd.id` (selección) | 4531684142 | Estable mientras exista la selección → **clave para el cupón** |
| `extId` del evento | `fp32_ar:match:651925` | Id del proveedor de feed (útil para cruzar con fuentes externas) |
| `feedEventId` | 23628957 | Id interno del feed |

Consecuencia: una vez resuelto un `oddId`, puede **cachearse** mientras el evento siga abierto; los
reintentos y re-preparaciones no necesitan volver a resolver.
