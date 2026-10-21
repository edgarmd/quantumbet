# Último hoy — 2026-10-21 (para continuar en casa)

Todo está en `main` (último commit del día: ver `git log`). Pruebas: 731 pasan.

## 1. Dónde nos quedamos (lo primero que hay que hacer)

1. **Cuota de Gemini gratis agotada hoy** (500 llamadas/día por modelo; se reinicia ~1 a. m. CDMX). El respaldo automático
   (`gemini-3.1-flash-lite`) estaba saturado (503). Para seguir: pon otra key en `.env` → `GEMINI_API_KEY=...` (tienes varias
   cuentas). Nada más que cambiar.
2. **Relectura de octubre a medias**: van **151 picks registrados como HISTORIC**; faltan **15** por leer (se detuvo por la cuota).
   Continuar con: `npx tsx src/cli/qb.ts picks releer --desde 2026-10-01`
3. **Verificar con SofaScore los picks releídos** (todavía NO se verificaron los 151 nuevos; por eso la mayoría sale ⏳):
   `npx tsx src/cli/qb.ts picks verificar --desde 2026-10-01 --limit 300` (gratis, sin IA; tarda unos minutos)
4. **Regenerar las estadísticas** (carpeta Principal, copia al Escritorio): `npx tsx src/cli/qb.ts canales --csv`
   → `salidas/canales-2026-10-01.csv` y `salidas/picks-2026-10-01.csv` (+ copia en `~/Desktop`).
5. El servicio (`qb run`) corría dentro de la sesión de Claude Code: al cerrarla se apaga. Para 24/7: `tools/service.sh install`.
   Playdoit **sin sesión iniciada**: `npx tsx src/cli/qb.ts login`.

## 2. Estadísticas por canal hasta donde llegó (octubre, carpeta Principal)

Verificado = calificado con el marcador real (SofaScore). La mayoría está ⏳ porque falta el paso 3.

| Canal | Picks | ✅ real | ❌ real | % real | 🤐 no dijo nada | Diagnóstico |
|---|---|---|---|---|---|---|
| UNIVERSIDAD | 31 | 0 | 0 | — | 6 | falta verificar |
| Rey Analista | 26 | 0 | 0 | — | 15 | falta verificar |
| Dm7 GRATUITO | 25 | 6 | 6 | 50 % | 15 | ⚠️ **infla su récord** (presume 97 %); su silencio = perdió 5 de 7 veces |
| Pro Analyst | 22 | 0 | 0 | — | 15 | falta verificar |
| SM Apuestas | 22 | 0 | 0 | — | 5 | falta verificar |
| ID ALL SPORTS | 15 | 0 | 0 | — | 0 | falta verificar |
| APUESTAS EL SANTO | 15 | 2 | 1 | 67 % | 7 | falta verificar |
| MK BETS | 11 | 0 | 0 | — | 2 | falta verificar |
| OLIMPIA BASKET | 9 | 0 | 0 | — | 8 | falta verificar |
| S.P.R.T.S APSTS | 8 | 1 | 0 | 100 % | 2 | pocos datos |
| CristianBetColombia | 7 | 3 | 0 | 100 % | 5 | pocos datos |
| LADY DOBLE LL | 4 | 1 | 0 | 100 % | 4 | pocos datos |
| PREMIUM SPORTS | 4 | 0 | 0 | — | 4 | pocos datos |
| Dm7 Allsports | 2 | 2 | 0 | 100 % | 0 | pocos datos |
| VIP EXCLUSIVO | 1 | 0 | 0 | — | 1 | pocos datos |

## 3. Qué se hizo hoy (resumen)

- **Metedor de Novibet**: «Partido - Equipo», siglas (QPR), lista desplegable cuando un nombre es ambiguo. (`docs/novibet.md` §8.7)
- **Jornada**: los «principales» de Novibet deciden de qué partidos se piden estadísticas. (`docs/jornada.md` §15)
- **Plan del día**: `qb plan` (casas, carpeta, silenciar canales, montos). Casas: Playdoit + Novibet. (`docs/plan-del-dia.md`)
- **IA gratis** (Gemini capa gratuita, `gemini-3.5-flash-lite`): 95 % en mensajes reales; respaldo automático de modelo.
  (`docs/ia-gratis.md`)
- **Filtro de ruido entrenado** con 431 mensajes reales etiquetados: pago/ganchos/resultados/afiliados, boletos ya ganados
  (GANADOR/Ganada), tratos con el pick a la vista (se avisan con 🤝), sugerencia de silenciar canales que no sirven.
- **Playdoit**: Cloudflare bloqueaba la API desde Node → ahora pasa por la ventana del motor.
- **Montos por pick**: normal $20 · alto $30 · stakazo $150 según la escala de cada canal; solo bajan con mala racha.
- **Trazabilidad**: `qb picks` / `/picks` (lista con ✅ ❌ ⏳), verificación gratis con SofaScore (botón y cada madrugada),
  `qb canales` / `/canales` (reportado vs verificado, ⚠️ infla), «qué dijo el canal» de cada pick (✅/❌/🤐 en 60 h).
- **Mensajes del bot rediseñados** (limpios, en español; la segunda lectura ya no escribe en inglés ni habla de «JSON»).

## 4. Así quedan los mensajes (las 3 vistas previas se mandaron a BETTERBET)

```
🏀 MIL Bucks @ WAS Wizards
🕔 17:00 · NBA

🎯 MIL Bucks (+8.5)
Hándicap (incl. prórroga)
─────────────
💰 ★ Novibet 1.55  +2.8%
      Playdoit 1.508 ✓
💵 $20 · normal
📢 OLIMPIA BASKET 🏀
reporta 23/23 ✅ (no publica fallos)

¿Dónde la metemos?
```

```
🟠 Revísala antes de apostar
La segunda lectura no coincide en todo · cupón vaciado

🏀 MIL Bucks vs WAS Wizards
🎯 Tyler Herro Más de 19.5  ·  1.55
Puntos jugador
─────────────
⚠️ Lo que no cuadra
• La captura dice 20+ puntos y se leyó como más de 19.5

📢 SM Apuestas
```

## 5. Pendiente / ideas

- Pasos 1–4 de arriba (key nueva → releer 15 → verificar → CSV).
- Medir otra vez con `npm run llm:eval` cuando haya cuota (el auditor cambió de instrucciones).
- Revisar en Telegram las tarjetas nuevas con picks reales y ajustar si algo se ve amontonado.
- Flashscore (lo usas en el cel): hoy se verifica con SofaScore (gratis, mismo dato); se podría sumar si algún partido no aparece.
