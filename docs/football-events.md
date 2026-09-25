# Explorador de partidos de fútbol

Herramienta de **análisis**, no de apuestas: lista los partidos que ofrece Playdoit, los ordena por
relevancia y guarda los datos estructurados para una futura etapa de pronósticos.

```bash
qb football events                     # hoy y mañana, top 40 por día
qb football events --days 3 --explain  # con el desglose de la puntuación
qb football events --league "Liga MX" --all
qb football events --json | --csv
qb football export --date 2026-09-27   # dataset guardado (eventos + cuotas)
```

~800 partidos en ~1.5 s (páginas de `GetUpcoming` en paralelo + endpoints de destacados).

## Puntuación (0–100), solo con señales observables

| Componente | Puntos | Fuente |
|---|---:|---|
| Destacado por el operador | +25 | `GetTopEvents` |
| Highlight | +15 | `GetHighlights` |
| Apuesta popular | +10 | `GetPopularBets` |
| Liga favorita del operador | +10 | `GetFavouritesChamps` |
| Nivel de liga | +30 / +18 / +8 | `src/football/league-tiers.ts` (editable) |
| Orden del menú (ligas no listadas) | hasta +10 | `GetSportMenu` (orden curado por Playdoit) |
| Profundidad de mercados | hasta +20 | `event.mc` (log; ~300 mercados = 20) |
| Historial propio | hasta +10 | tablas `teams` / `bet_legs` de QuantumBet (crece con el uso) |
| Juvenil / reservas / femenil | −15 / −15 / −10 | nombres de equipo y liga (marca, no exclusión) |

`--explain` muestra cada componente. **Si una señal no existe, no suma**: no se inventan estadísticas ni
rankings. La lista de niveles es una preferencia editable, no un dato, y se identifica por **país + liga**
("Inglaterra / Premier League") porque el nombre solo es ambiguo (hay "Premier League" en Arabia Saudita e
Irlanda del Norte, y "U21 Liga MX").

**Por qué la profundidad de mercados:** es el mejor indicador objetivo disponible de la importancia de un
partido (Liga de Naciones ~410 mercados, Liga MX ~300, sub-20 de China ~20) y lo decide el operador.

## Base para el análisis futuro

Cada ejecución guarda en SQLite: `events` (id, deporte, liga, categoría, local, visitante, inicio,
nº de mercados, marcas de destacado/popular, primera/última vez visto), `teams` (veces visto) y las
cuotas principales (1X2, total 2.5, ambos marcan) en `odds_latest` / `odds_history`. Con el uso diario se
acumula el historial de cuotas por partido — el insumo de un futuro `qb football analyze --date …`
(todavía sin modelo de predicción, a propósito).
