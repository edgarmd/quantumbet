# CLI (`qb`)

Una sola entrada, sin frameworks. **Las consultas leen SQLite directamente** (no hace falta el proceso
vivo; WAL permite leer mientras `qb run` escribe). **Las acciones** usan el HTTP local del proceso vivo o,
si no hay ninguno, arrancan el motor en el propio comando.

```bash
npm link            # instala `qb` y `quantumbet` en el PATH (o usa `npm run qb -- <args>`)
qb --help
```

## Sistema

| Comando | Qué hace |
|---|---|
| `qb run` | Proceso 24/7: Telegram + intérprete + motor + HTTP (`--no-telegram`, `--no-browser`) |
| `qb serve` | Motor + HTTP, sin Telegram |
| `qb status` | Motor, navegador, sesión de Playdoit, cupón retenido, Telegram, banca, resumen del día |
| `qb login` | Abre el perfil del navegador para que inicies sesión en Playdoit |
| `qb telegram login` | Crea la sesión propia de QuantumBet en Telegram (solo lectura; ver [telegram](telegram.md)) |
| `qb telegram chats [--buscar X] [--carpeta X]` · `folders` · `enable <id>…` · `enable --carpeta X` · `disable <id>…` | Lista tus chats (todos, archivados incluidos) y elige los monitoreados por id (marca local) |
| `qb telegram test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--slip] [--no-llm] [--save-fixtures DIR]` | Práctica con historial: MESSAGE → CLASSIFICATION → BET → PLAYDOIT, sin colocar |
| `qb telegram patterns [approve\|reject <id>]` · `qb telegram safety` | Formatos de tipster · lista blanca de operaciones |

## Apuestas

```text
$ qb bets
QUANTUMBET — 25 SEP 2026

Apuestas recibidas    24
Preparadas            19
Parlays               15
Singles                9
No disponibles         3
Errores                2

────────────────────────────

Últimas apuestas

✓ 10:31  Parlay 3 selecciones  142 ms
✓ 10:34  Single — Over 2.5  96 ms
⚠ 10:41  Single — Over 3.5 — no disponible
✓ 10:45  Parlay 2 selecciones — colocada  131 ms
```

| Comando | Qué hace |
|---|---|
| `qb bets [today\|yesterday\|YYYY-MM-DD] [--ids]` | Registro del día |
| `qb bet <id>` | Detalle: texto original, piernas, cuotas, alternativas, tiempos por etapa, historial |
| `qb failed [fecha]` | No disponibles, en revisión y errores, con las alternativas |
| `qb prepare <bet.json> [--keep-open]` | Prepara una apuesta v1/v2 |
| `qb prepare --text "…" [--dry]` | Interpreta un texto de tipster (Claude) y lo prepara; `--dry` solo interpreta |
| `qb next` | Libera el cupón retenido |

## Mercados, cuotas, alias

| Comando | Qué hace |
|---|---|
| `qb normalize "<texto>" --sport soccer [--home A --away B] [--market "…"]` | Cómo entiende el sistema una frase |
| `qb markets [deporte]` | Catálogo soportado con typeIds |
| `qb odds <evento\|eventId>` | Memoria de cuotas del evento |
| `qb aliases [pending\|list]` | Alias sugeridos/desconocidos o todos |
| `qb aliases approve <id> [--target '{…}']` · `reject <id>` · `add "<frase>" --scope market --sport soccer --target '{"kind":"total"}'` | Gestión |

## Fútbol

`qb football events [--date D] [--days 2] [--league X] [--top 40] [--all] [--explain] [--live] [--json|--csv]`
y `qb football export --date D [--days 1] [--csv]`. Ver [`football-events.md`](football-events.md).

## Riesgo y rendimiento

`qb pause` / `qb resume` (kill switch) · `qb report [--days 7]` (latencias por tipo) ·
`qb bench [n] [--parlay 3]` (contra el sitio real, sin sesión, colocación bloqueada).

## Telegram (bot de administración)

`/hoy` · `/estado` · `/fallidas` · `/siguiente` · `/preparar <id>` · `/descartar <id>` · `/pausar` ·
`/reanudar` · `/ayuda`. Las tarjetas traen botones: ✅ Preparar · ❌ Descartar · ⏭ Liberar cupón · 🔁 Reintentar.
Sin bot los avisos solo salen por consola: la cuenta de usuario de Telegram nunca envía mensajes.

**Por qué terminal y no una web:** todo lo que se consulta cabe en texto, la CLI no necesita servidor ni
build, y responde en milisegundos sobre la misma base de datos.
