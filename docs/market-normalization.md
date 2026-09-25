# Normalización de mercados

Los tipsters escriben "Más de 2.5", "O2.5", "Over 2.5 Goals", "+2.5 goles", "ML", "Ambos anotan: Sí",
"1T Under 1.5", "Tatum 30+ puntos"… Playdoit dice "Total · Más de 2.5". El normalizador
(`src/markets/normalizer.ts`) convierte la redacción del tip en una pierna canónica. **Prioridad: precisión
antes que coincidencia.** Un mercado equivocado es peor que uno no reconocido.

## Niveles

| Nivel | Qué hace | ¿Prepara solo? |
|---|---|---|
| 1 · ID | `hints.oddId` del origen; luego se comprueba contra el snapshot (deporte, mercado, lado) | Sí |
| 2 · Estructurado | La sugerencia del LLM (`suggested_kind/period/side/line`) se **compara** con la lectura determinista | Sí, si coinciden |
| 3 · Texto | minúsculas, sin acentos, `2,5→2.5`, `ª→a` | — |
| 4 · Gramática + alias validados | `src/markets/rules.ts` (periodo → mercado → selección) y tabla `aliases` (solo `validated`) | Sí |
| 5 · Fuzzy | parecido a un alias conocido (Jaro-Winkler ≥ 0.93) | **Nunca**: crea alias *sugerido* y pide revisión |
| 6 · No reconocido | `UNRECOGNIZED`, frase registrada como *unknown* | No |

Reglas de desempate:

- **LLM y reglas discrepan** (mercado, periodo, línea o lado) → `REVIEW`, con el motivo.
- **Solo el LLM entendió el mercado** → se prepara **con advertencia visible** ("mercado interpretado por
  IA — verifica") y se registra un alias *sugerido* (decisión D6: la confirmación final es humana).
- **Lectura inferida sin confirmación** (p. ej. solo un nombre de equipo → ganador; "Xolos más de 1.5" →
  total por equipo) → `REVIEW` salvo que el LLM coincida.

## Gramática (lo más importante)

1. **HT/FT** primero (sus palabras "ht", "medio tiempo" se leerían como periodo).
2. **Periodo**: 1T/1H/HT/primer tiempo/primera mitad · 2T/2H · Q1…Q4/1er cuarto · 1er set/set 2 · tiempo
   regular (en fútbol = partido completo).
3. **Mercados combinados / por valor**: marcador exacto, 1X2+ambos marcan, total+ambos marcan, 1X2+total.
4. **Córners, tarjetas, goleador, props de jugador** (con nombre que no es un equipo del evento).
5. **Ambos marcan, gana a cero, portería a cero, gana un set, doble oportunidad, empate no acción,
   hándicap europeo, hándicap de sets, hándicap, par/impar, total por equipo, total, 1X2, ganador.**

Reglas de precisión añadidas tras la revisión independiente:

- **Periodos no soportados** ("2º periodo", "F5", "primeras 5 entradas", "4 set" en otro deporte…) →
  `REVIEW`; nunca se convierten en "partido completo".
- **Un alias validado que contradice la selección** ("Total" + "Chivas más de 1.5") → `REVIEW`.
- **Momios no son líneas**: un número con signo ≥ 100 junto a un equipo ("Atlas ML +150") es la cuota.
- **Marcador en el texto** ("Atlas gana 2-0") se lee como marcador exacto (con revisión), no como ganador.
- **"o empata" / "no pierde"** → doble oportunidad.
- **Vocabulario de apuestas nunca es un equipo** ("Altas 2.5" no es el Atlas).
- **Hándicap europeo** con par "(0:1)": se guarda el par tal como lo etiqueta Playdoit y se busca literal
  junto con el equipo, sin derivar un signo que dependería del local/visitante.
- **Dos estadísticas en una selección** ("25+ pts y 10+ reb") → revisión (props combinados no soportados).

Detalles que evitan errores reales: "o 2,5" es over, "o empate" es doble oportunidad; "+2.5 goles" sin
equipo es over 2.5, "Monterrey +1.5 goles" es hándicap; "Sinner +4.5 juegos" es hándicap de juegos; en
tenis los jugadores se reconocen por apellido si es distintivo; "Rayados" → Monterrey por alias de equipo.

Tabla de referencia: 125+ frases reales es/en en `tests/unit/normalizer.test.ts`.

## Alias y aprendizaje controlado

Tabla `aliases (scope, sport, phrase_norm, target, status, source, hits, …)`:

| Estado | Significado | ¿Se usa para resolver? |
|---|---|---|
| `unknown` | frase vista, sin significado conocido | No |
| `suggested` | el sistema tiene una hipótesis (LLM, fuzzy) | **No** |
| `validated` | aprobada (semilla o humano) | **Sí** (única) |
| `rejected` | explícitamente incorrecta; no se vuelve a sugerir | No |

- **Semilla validada**: nombres de mercado de Playdoit (etiquetas del catálogo; las que en un deporte
  apuntan a dos mercados distintos se descartan) + abreviaturas habituales (ML, 1X2, DNB, AH, BTTS, GG…).
- **Gestión**: `qb aliases pending` · `qb aliases approve <id>` · `qb aliases reject <id>` ·
  `qb aliases add "Línea de gol" --sport soccer --target '{"kind":"total"}'`.
- Alias de equipos validados (`--scope team --target '{"name":"monterrey"}'`) amplían el diccionario de apodos.

**Por qué nunca se aprende solo:** una equivalencia equivocada usada automáticamente cambiaría la apuesta
sin que nadie lo note. Aprobarla cuesta un comando; equivocarse cuesta dinero.

## Depurar una frase

```bash
qb normalize "1T Más de 0.5 goles" --sport soccer --home Xolos --away Atlas
# OK · fuente rule · confianza 1.00
# Total 1ª mitad: Over 0.5
```
