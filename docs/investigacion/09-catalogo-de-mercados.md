# 09 · Catálogo real de mercados (fútbol, tenis, básquetbol)

Capturado del feed público el 2026-09-24 (`GetUpcoming` + `GetEventDetails` de los eventos con más
mercados; `culture=es-ES`). Script: `tools/research/market_catalog_live.mjs <sport> <n>`. Tablas completas
en `docs/investigacion/data/mercados-*.tsv`.

Prioridad = probabilidad de aparecer en un tip:
**P0** imprescindible (la gran mayoría de tips) · **P1** frecuente · **P2** se soporta si es barato.

## Cómo se identifican (recordatorio)

- Mercado: `market.typeId` (depende del deporte) + periodo (a veces solo en el nombre: cuartos, sets).
- Selección: `odd.typeId` (1/2/3 local-empate-visita, 12/13 más/menos, 1714/1715 hándicap, 9/10/11 DC,
  74/76 sí/no, 70/72 impar/par, 2501/2502 más/menos de jugador…).
- Línea: `market.sv` en listados y `GetEventsByOdds`; en el detalle las líneas de un mismo mercado se
  agrupan y la línea solo está en el nombre de la cuota ("Más de 2.5", "Xolos (+0.5)").
- Mercados de jugador: una instancia de mercado por jugador (y línea); el jugador va en el nombre de la
  cuota: `"TJ Shorts (VAL) Más De 15.5"`. Solo en `GetEventDetails` (no en listados).
- Solo los mercados de cabecera aparecen en listados (camino rápido sin detalle): fútbol `1, 18, 10, 29, 11`,
  básquet `219, 223, 225`, tenis `186` (+ `187/189` según liga).

## Fútbol (sportId 66)

| Prioridad | Mercado canónico (`kind`) | Periodo | typeId | Selecciones (`odd.typeId`) | Línea |
|---|---|---|---|---|---|
| P0 | `match_result` (1X2) / `moneyline` (lado) | FT · 1T · 2T | 1 · 60 · 83 | 1 / 2 / 3 | — |
| P0 | `double_chance` | FT · 1T · 2T | 10 · 63 · 85 | 9 / 10 / 11 | — |
| P0 | `draw_no_bet` | FT · 1T · 2T | 11 · 64 · 86 | 1 / 3 | — |
| P0 | `total` (goles) | FT · 1T · 2T | 18 · 68 · 90 | 12 / 13 | sv / nombre |
| P0 | `handicap` (asiático) | FT · 1T · 2T | 16 · 66 · 88 | 1714 / 1715 | cuartos de gol (+0.25, -0.75) |
| P0 | `btts` | FT · 1T · 2T | 29 · 75 · 95 | 74 / 76 | — |
| P0 | `team_total` (local / visita) | FT · 1T · 2T | 19/20 · 69/70 · 91/92 | 12 / 13 | sv |
| P0 | `corners_total` | FT · 1T | 166 · 177 | 12 / 13 | sv |
| P0 | `cards_total` | FT · 1T | 139 · 152 | 12 / 13 | sv |
| P1 | `euro_handicap` (1X2 hándicap) | FT · 1T · 2T | 14 · 65 · 87 | 1711 / 1712 / 1713 | "(0:1)" |
| P1 | `correct_score` | FT · 1T · 2T | 45 · 81 · 98 | valor "2:1" | — |
| P1 | `ht_ft` | FT | 47 | valor "local/local" | — |
| P1 | `result_btts` (1X2 y ambos marcan) | FT | 35 | valor | — |
| P1 | `total_btts` | FT | 36 | valor | línea en nombre |
| P1 | `result_total` | FT | 37 | valor | línea en nombre |
| P1 | `goalscorer` (anotador en cualquier momento / primero / último) | FT | 21001 | 2092 / 2090 / 2091 | jugador en nombre de mercado |
| P1 | `clean_sheet` / `win_to_nil` (por equipo) | FT | 31/32 · 33/34 | 74 / 76 | — |
| P1 | `odd_even` | FT · 1T · 2T | 26 · 74 · 94 | 70 / 72 | — |
| P2 | `first_goal`, `exact_goals`, `multigoals`, `cards_1x2`, combinados DC+BTTS/total (540–547, 854–865) | | 8, 21, 548, 136, … | | |

Nota: córners/tarjetas/goleadores aparecen sobre todo en ligas principales (en la muestra, 2–4 de 10
eventos). Hay que capturar fixtures de Premier/LaLiga/Liga MX para los tests.

## Tenis (sportId 68)

| Prioridad | `kind` | Periodo | typeId | Selecciones | Línea |
|---|---|---|---|---|---|
| P0 | `moneyline` (ganador) | partido · set N | 186 · 202 ("Primer/Segundo set - ganador") | 1 / 3 | — |
| P0 | `handicap` (juegos) | partido · set 1 | 187 · 203 | 1714 / 1715 | nombre "(-3.5)" |
| P0 | `set_handicap` | partido | 188 | 1714 / 1715 | nombre "(-1.5)" |
| P0 | `total` (juegos) | partido · set N | 189 · 204 | 12 / 13 | 204: sv "set\|línea" |
| P1 | `player_games_total` (juegos de un jugador) | partido | 190 / 191 | 12 / 13 | sv |
| P1 | `player_wins_set` ("gana un set") | partido | 192 / 193 | 74 / 76 | — |
| P1 | `correct_score` (sets) | partido · set N | 199 · 207 | valor "2:0" | — |
| P1 | `result_total` (ganador y total) | partido · set N | 1055 · 1056 | valor | nombre |
| P2 | `odd_even`, tie-breaks (4241), breaks (3346–3348), aces, dobles faltas, "cualquier set a cero" (194), "ambos ganan un set" (1278) | | | | |

Periodos por set: el mismo typeId sirve para set 1 y 2; se distinguen por nombre ("Primer set", "Segundo
set") y, en totales, por el primer componente de `sv` ("1\|12.5").

## Básquetbol (sportId 67)

| Prioridad | `kind` | Periodo | typeId | Selecciones | Línea |
|---|---|---|---|---|---|
| P0 | `moneyline` (incl. prórroga) | partido | 219 | 1 / 3 | — |
| P0 | `handicap` (spread) | partido | 223 | 1714 / 1715 | sv |
| P0 | `total` | partido | 225 | 12 / 13 | sv |
| P0 | `team_total` | partido | 227 / 228 | 12 / 13 | sv |
| P0 | `moneyline` / `handicap` / `total` / `team_total` | 1ª mitad | 64 · 66 · 68 · 69/70 | | |
| P0 | ídem | 2ª mitad | 86 · 88 · 90 | | |
| P0 | `moneyline` (DNB) / `match_result` / `handicap` / `total` | cuartos | 302 · 235 · 303 · 236 (+ nombre del cuarto); Q4 613/614/615 | | sv compuesto "línea\|cuarto" |
| P0 | `player_points` O/U | partido | 768 | 2501 / 2502 | nombre "Jugador (EQ) Más De 15.5" |
| P0 | `player_rebounds` / `player_assists` / `player_threes` O/U | partido | 772 · 770 · 774 | 2501 / 2502 | nombre |
| P1 | `player_*_milestone` ("10+") puntos/rebotes/PRA/triples/asistencias | partido | 2105 · 2107 · 2110 · 2111 · 31042 | 24xx | valor "10+" |
| P1 | `team_total` por cuarto | cuartos | 756 / 757 | 12 / 13 | |
| P1 | `odd_even`, `overtime` (¿habrá prórroga? 220), `winning_margin` (290, 31174/31175), total 3 vías (297) | | | | |
| P2 | carrera a N puntos (230), H2H de jugadores (2207/2208), props de equipo (2256–2290) | | | | |

Nota: NBA regular empieza en octubre; la muestra es Euroliga/BBL/NBL. Los typeIds de básquet son
comunes entre ligas (confirmado con los fixtures NBA del repo: 219/223/225).

## Cómo se usa este catálogo

- `src/markets/catalog/<deporte>.ts` declara cada mercado (typeIds, periodo, selecciones, tipo de línea,
  si es de jugador, nombres de Playdoit en es/en) → alimenta el resolvedor **y** el diccionario de alias.
- Los tests verifican que cada mercado P0/P1 se resuelve contra fixtures reales capturados.
- Mercados que no estén en el catálogo → `MARKET_NOT_SUPPORTED` explícito (nunca un parecido).
