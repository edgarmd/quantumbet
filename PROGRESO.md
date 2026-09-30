# Progreso · QuantumBet

Última actualización: 2026-09-30

## Varias casas y más canales (2026-09-30)

- **Casas**: Ivibet (plataforma propia, mercados en estándar Sportradar UOF) y Betway (plataforma propia,
  Next.js, mercados por slug) investigadas en solo lectura; diseño y plan F0–F5 en
  [`docs/casas-de-apuestas.md`](docs/casas-de-apuestas.md). Pendiente: decidir cómo se enruta cada pick (§6).
- **Canales de Telegram**: se añaden por **id numérico**, sin links de invitación (`qb telegram chats
  --buscar X`, `qb telegram enable <id> <id>…`; en Python `scripts/list_channels.py`). Corregido: `qb`
  descartaba en silencio los ids negativos (`-100…`) como si fueran opciones. Ver `docs/telegram.md` §15.

### Sin probar con la cuenta real de Telegram (continuar en la computadora que tiene la sesión)

Lo de canales por id está probado con tests y con el CLI sin sesión, pero **no con la cuenta real**: en esta
máquina no hay sesión de Telegram. Límites conocidos:

- Privado del que saliste y cuyo link caducó: no se puede leer (hace falta un link nuevo del admin).
- Público del que saliste: se lee el historial por `@usuario`, pero **no llega en vivo** (Telegram solo
  empuja mensajes de chats donde eres miembro; no hay sondeo).

Pasos en la otra computadora (`git pull` primero):

- **Si corre `orchestrator/` (Python, sesión Telethon `betbot_session.session`):**
  1. Detener el bot (comparten el `.session`; dos procesos a la vez dan "database is locked").
  2. `cd orchestrator && python scripts/list_channels.py` (o `… list_channels.py texto` para filtrar):
     comprobar que aparecen los 5 canales actuales y los nuevos, con su id.
  3. Pegar los ids en `TG_CHANNELS` del `.env`, arrancar el bot y revisar en el log
     `monitoreando canal '…' (id=…)` por cada uno, sin errores de resolución.
- **Si se usa el sistema TS (`qb`):** la sesión Telethon no sirve para GramJS; `qb telegram login` crea una
  sesión propia (dispositivo "QuantumBet (read-only)"). Luego `qb telegram chats --buscar X`,
  `qb telegram enable <id> <id>…`, `qb telegram test --chat <id> --no-llm` y `qb run`.
- Anotar aquí el resultado: ¿aparecieron todos los canales? ¿alguno falló al resolver o no llegó en vivo?

## Fusión con el trabajo del 2026-09-29 (`orchestrator/`)

El 2026-09-29 se subió a GitHub, desde otra sesión que no tenía los commits locales del 2026-09-24/25,
una fusión distinta: betbot en **Python** como `orchestrator/` + `quantumbet_adapter.py` (llama a
`POST /v1/bets/prepare`) + `scripts/backfill_replay.py`. Ambas líneas se unieron el 2026-09-30 con un
merge (sin reescribir historia ni borrar nada). Estado de sus prioridades frente al sistema TypeScript:

| Prioridad del 2026-09-29 | Estado en `src/` (TypeScript) |
|---|---|
| P1 Integración Telegram → motor | ✅ H6: orquestador TS en el mismo proceso (sin HTTP) |
| P2 Parlays (el motor limpiaba el cupón) | ✅ H1: motor N piernas + cupón retenido, e2e parlay 3 piernas READY |
| P3 Draftea | ⏳ sin investigar; se trata como una casa más (ver `docs/casas-de-apuestas.md`) |
| Backfill contra tips reales | ✅ equivalente: `qb telegram test --since 2d` |

`orchestrator/` se conserva tal cual porque puede estar corriendo en otra máquina; retirarlo es decisión
del usuario (ver "Pendiente").

## Estado

| Hito | Estado |
|---|---|
| Plan de integración betbot + motor Playdoit (análisis, decisiones D1–D7) | ✅ |
| H0 Fundaciones: SQLite (`node:sqlite`, WAL, migraciones), configuración unificada, CLI | ✅ |
| H1 Modelo `Bet` v2 (single/parlay) + motor N piernas + validación de parlays + cupón retenido | ✅ |
| H2 Catálogo de mercados fútbol/tenis/básquet (P0+P1) validado con fixtures y feed en vivo | ✅ |
| H3 Normalización por niveles + alias (unknown/suggested/validated/rejected) | ✅ |
| H4 Resolver de familias + selección exacta + reporte de disponibilidad + jugadores | ✅ |
| H5 Memoria de cuotas + eventos/equipos | ✅ |
| H6 Port de betbot: Telegram (GramJS), intérprete Claude, banca/riesgo, bot, orquestador | ✅ |
| H7 Explorador de fútbol con ranking transparente | ✅ |
| H8 Registro diario + CLI `qb` | ✅ |
| H9 Medición y optimización (bench de singles y parlays en el sitio real) | ✅ |
| H10 Integración en vivo, e2e de parlays, documentación, revisión independiente (14 hallazgos corregidos) | ✅ |
| Telegram solo-lectura: frontera de seguridad, clasificador, contexto, OCR local + triaje, estado incremental, patrones, práctica `qb telegram test`, 11 fixtures | ✅ |
| Lectura pasiva de los canales reales, análisis de historial/patrones/imágenes de los tipsters | ⏳ requiere `qb telegram login` del usuario |
| Verificación con sesión iniciada de Playdoit y con Anthropic reales | ⏳ requiere credenciales del usuario |
| Archivar `edgarmd/betbot` con README que apunte aquí | ⏳ requiere confirmación (acción en GitHub) |

## Resultados medidos (sitio real, 2026-09-25, sin sesión)

| Apuesta | Optimista p50 | p90 |
|---|---:|---:|
| Single | 86–105 ms | 104–128 ms |
| Parlay 3 | 147 ms | 228 ms |
| Parlay 5 | 105 ms | 128 ms |

E2E: parlay de 3 piernas READY en 132 ms con momio combinado verificado contra el panel; combinación del
mismo evento rechazada por la regla previa y por la red de seguridad contra el SDK real; 0 peticiones de colocación.

## Tests

| Suite | Cantidad |
|---|---:|
| Unitarios | 359 |
| Integración en vivo | 7 |
| E2E navegador real | 7 |

## Pendiente con credenciales

1. `qb login` e iniciar sesión en Playdoit; `qb prepare examples/… --keep-open` para revisar saldo, límites
   por combinada y el texto del botón final con cuenta real.
2. `qb telegram login`, bot de @BotFather (`TG_BOT_TOKEN`, `TG_ADMIN_CHAT_ID`), `ANTHROPIC_API_KEY`;
   reenviar a un canal de prueba un single, un parlay de 3 y una captura borrosa.
3. Revisar `qb aliases pending` tras los primeros días y aprobar las equivalencias correctas.
4. Decidir si se retira `orchestrator/` (Python, 2026-09-29): el sistema TS cubre sus funciones.
