# Mercados

El catálogo (`src/markets/catalog/`) describe **cada mercado canónico × periodo** y cómo lo representa
Playdoit. Se construyó a partir del feed real ([investigación](investigacion/09-catalogo-de-mercados.md))
y se valida a diario contra partidos reales (`npm run test:integration`).

```bash
qb markets soccer      # tabla: prioridad, mercado, periodo, typeId, nombre en Playdoit
```

## Vocabulario canónico (`src/model/market.ts`)

- **kind**: `moneyline`, `match_result`, `double_chance`, `draw_no_bet`, `total`, `handicap`,
  `euro_handicap`, `team_total`, `set_handicap`, `btts`, `odd_even`, `correct_score`, `ht_ft`,
  `result_btts`, `result_total`, `total_btts`, `clean_sheet`, `win_to_nil`, `corners_total`,
  `cards_total`, `wins_a_set`, `goalscorer`, `player_points`, `player_rebounds`, `player_assists`,
  `player_threes`, `player_pra`.
- **period**: `full_game`, `regulation`, `first_half`, `second_half`, `q1`–`q4`, `first_period`, `set_1`–`set_5`.
- **side**: `home`, `away`, `draw`, `over`, `under`, `yes`, `no`, `odd`, `even`, `home_or_draw`,
  `home_or_away`, `draw_or_away`, `first`, `last`, `anytime`.
- **value** (mercados por valor): `"2:1"`, `"home/draw"`, `"home&yes"`, `"over&yes"` (+ línea), `"20+"` (hitos de jugador).

**Por qué semántico y no el nombre de Playdoit:** los nombres cambian con el idioma y el deporte, y los
`typeId` con el deporte; el tip y el feed se encuentran en este vocabulario común.

## Cobertura

| Deporte | P0 (imprescindibles) | P1 |
|---|---|---|
| Fútbol | 1X2/ganador, doble oportunidad, empate no acción, total, hándicap asiático, ambos marcan, total por equipo, córners, tarjetas — partido, 1ª y 2ª mitad | hándicap europeo, marcador exacto, medio tiempo/final, 1X2+ambos marcan, total+ambos marcan, 1X2+total, goleador, portería a cero, gana a cero, par/impar |
| Básquet | ganador, spread, total, total por equipo — partido, mitades, cuartos; puntos/rebotes/asistencias/triples de jugador (O/U) | hitos "N+" de jugador, PRA, totales por equipo por cuarto, par/impar |
| Tenis | ganador (partido y por set), hándicap de juegos, hándicap de sets, total de juegos (partido y por set) | total de juegos de un jugador, "gana un set", marcador exacto en sets, ganador y total |
| NFL/MLB/NHL | ganador, spread/run line/puck line, total, total por equipo, mitades/cuartos/1er periodo | — |

Un mercado fuera del catálogo devuelve `MARKET_NOT_SUPPORTED`: nunca se busca "el más parecido".

## Cómo se identifica una selección

- **Mercado**: `market.typeId` (+ `namePattern` cuando cuartos o sets comparten typeId: "Primer cuarto…", "Segundo set…").
- **Lado**: `odd.typeId` (1/2/3, 12/13, 1714/1715, 1711/1712/1713, 9/10/11, 74/76, 70/72, 2501/2502, 2090–2092).
- **Línea**: del nombre de la cuota ("Más de 2.5", "Atlas (+0.5)", "Italia (0:1)") o del `sv` del
  mercado. Hándicap: desde el punto de vista de la selección. Hándicap europeo: "(a:b)" = ventaja inicial
  del local a−b; para el visitante se invierte.
- **Jugador**: `childName` del sub-mercado (props de básquet, goleadores); respaldo: el nombre de la cuota.
  Coincidencia estricta: nombre completo o apellido (+ inicial que coincida); un nombre o inicial que
  **contradice** ("Jalen" vs "Jaylin", "J." vs "Aaron") descarta al candidato; dos candidatos cercanos → ambiguo.
  Los props O/U exigen la línea del tip.

## Añadir un mercado

1. Localiza su `typeId` y selecciones: `node tools/research/market_catalog_live.mjs soccer 10`.
2. Añade la entrada en `src/markets/catalog/<deporte>.ts` con `labels` (nombres de Playdoit y en inglés).
3. Si es un `kind` nuevo, agrégalo a `MARKET_KINDS` y a las reglas del normalizador (`src/markets/rules.ts`).
4. Captura fixtures (`npm run fixtures:markets`) y añade un test en `tests/unit/markets-catalog.test.ts`.
