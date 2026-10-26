# Guía rápida · QuantumBet

QuantumBet lee tus canales de Telegram, entiende cada pick (texto o captura), lo busca en **Playdoit** y **Novibet**,
te avisa por el bot con la mejor cuota y **arma el cupón**. **Nunca apuesta solo**: el clic de «Apostar» siempre es tuyo.

> Todos los comandos se escriben en la carpeta del proyecto: `qb …` (o `npx tsx src/cli/qb.ts …` si `qb` no está instalado).

---

## 1. Encender y apagar

| Quieres… | Comando |
|---|---|
| Encenderlo (lee canales y avisa) | `npm start` · para apagar: `Ctrl+C` |
| Dejarlo 24/7 (arranca solo con la Mac) | `tools/service.sh install` |
| Ver si está vivo | `qb status` · `tools/service.sh status` |
| Reiniciarlo / pararlo / volver a prenderlo | `tools/service.sh restart` · `stop` · `start` |
| Ver qué está haciendo | `tools/service.sh logs` (o `logs/qb-run-sesion.log`) |

**Primera vez en una Mac:** `qb telegram login` (sesión de Telegram, solo lectura) y `qb login` (sesión de Playdoit, para poder
apostar tú desde la ventana). La clave de la IA va en `.env` (`GEMINI_API_KEY=…`).

---

## 2. Plan del día (casas, carpeta, canales, montos)

Se cambia desde la terminal o desde el bot; no hace falta tocar `.env`.

| Terminal | Bot | Qué hace |
|---|---|---|
| `qb plan` | `/plan` | Ver el plan de hoy |
| `qb plan casas playdoit,novibet --siempre` | `/casas playdoit,novibet siempre` | En qué casas buscar (sin `--siempre` = solo hoy) |
| `qb plan carpeta Principal` | `/carpeta Principal` | De qué carpeta de Telegram leer canales |
| `qb plan silenciar "Rey Analista"` | `/silenciar rey analista` | Ese canal deja de mandar avisos |
| `qb plan activar "Rey Analista"` | `/activar rey analista` | Vuelve a avisar |
| `qb plan monto 20` · `qb plan stakazo 150` | — | Monto normal (alto = ×1.5) y monto de stakazo |

---

## 3. Lo que pasa solo cuando un canal manda un pick

1. Te reenvía **el pick original** (foto o texto) al chat del bot.
2. Debajo, la **alerta**: canal arriba, partido, pick, cuota en cada casa (★ la mejor), monto sugerido.
   - **≈** = esa casa no tiene la línea exacta; te ofrece la más cercana que es **más fácil de ganar** (y lo dice en palabras).
   - **«Crear apuesta»** (Playdoit) / **«Bet Builder»** (Novibet) = piernas del mismo partido juntas en un solo boleto.
   - **✗ motivo** = esa casa no lo tiene (no encontró el partido, no tiene la línea, ya empezó…).
3. Botones: **casa** donde meterla → **monto** → el bot **arma el cupón** en esa casa → tú das «Apostar» (con `QB_ALLOW_PLACEMENT=1`,
   en Playdoit además escribes tu código 2FA y ese toque dispara el clic real; las demás casas siguen siendo manuales).
4. **Lo que no te avisa:** picks de pago o «VIP», mensajes sin partido, deportes no soportados, resúmenes de resultados.
5. Si la lectura tiene dudas: «🟡 Revísala» con **Preparar · Playdoit + Novibet** o **Descartar**.

**Casas:** Playdoit (cupón real), Novibet (cupón en su propia ventana; fútbol y básquetbol). También Ivibet, Betway y 1xBet si los
pones en el plan.

---

## 4. Comandos del bot de Telegram

| Comando | Qué hace |
|---|---|
| `apuestas` (escrito tal cual) | Menú: apuestas del día, del mes o todo el historial |
| `/hoy` · `/estado` · `/fallidas` | Registro del día · salud y banca · las no disponibles y errores |
| `/canales` | Récord de cada canal y el monto que le toca |
| `/picks` | Lista de picks con resultado y botón **🔎 Verificar resultados** |
| `/resultado <id> ganada\|perdida\|nula` | Marcar a mano un resultado |
| `/siguiente` | Liberar el cupón de Playdoit (pasar a la siguiente) |
| `/preparar <id>` · `/descartar <id>` | Preparar o tirar una apuesta en revisión |
| `/pausar` · `/reanudar` | Freno de emergencia: deja de preparar apuestas |
| `/remoto on\|off` | Confirmar todo desde Telegram cuando no estás frente a la Mac |
| `/practicar 5` | Repite los últimos 5 picks del día para calificarlos (no cuentan en estadísticas) |
| `/aprendizaje` | Cuántas alertas calificaste y qué correcciones usa |

---

## 5. Entrenar al bot (que lea mejor los picks)

- En cada alerta: **👍 Bien leído** o **👎 Mal leído**. Con 👎 escribes cómo era (ej. «era tiros al arco de Flamengo, no goles»).
  Esa corrección se usa **desde el siguiente pick** (se guarda en `data/feedback.jsonl`).
- `/practicar n` para repasar picks de la mañana y calificarlos con calma.
- Medir la IA con ejemplos ya etiquetados: `npm run llm:eval` · el filtro de pago/gratis: `npm run llm:clasificador`.

---

## 6. Meter una apuesta a mano

| Quieres… | Comando |
|---|---|
| Armar una sencilla o parlay escribiendo el pick 
| `bet` (menú) o `qb apostar parlay "Atlas +0.5" "América gana" --monto 50 --casa playdoit` |
| Página web para armar tickets (Playdoit, Novibet…) | con el servicio encendido: http://127.0.0.1:8787 |
| **Meter apuestas en Novibet, Playdoit o las dos** (pegas tu lista; si un equipo es ambiguo te deja elegir el partido; mismo partido = Bet Builder / «Crear apuesta») | `npm run novibet:ui` → http://127.0.0.1:8790 · para Playdoit, con el servicio encendido |
| Que la IA lea un texto de tipster y lo prepare | `qb prepare --text "Monterrey ML +100"` (`--dry` = solo leer) |
| Liberar el cupón de Playdoit | `qb next` |

---

## 7. Registro y estadísticas

| Quieres… | Comando |
|---|---|
| Apuestas de hoy / de un día | `qb bets` · `qb bets 2026-10-22` |
| Detalle de una (piernas, cuotas, tiempos) | `qb bet <id>` |
| Las que fallaron o no estaban | `qb failed` |
| Todos los picks con ✅ ❌ | `qb picks` (`--desde 2026-10-01`, `--canal "Dm7"`, `--csv`) |
| Calificar los terminados con SofaScore (gratis) | `qb picks verificar --desde 2026-10-01` |
| Récord por canal + CSV en el Escritorio | `qb canales --csv` |
| Releer picks viejos con la IA | `qb picks releer --desde 2026-10-01` |

---

## 8. Análisis de partidos (Jornada)

`jornada` corre en segundo plano el análisis de los partidos principales de Novibet (datos, cuotas, estadísticas) y te
avisa al terminar. `jornada estado` (¿cómo va?) · `jornada ver` (abre el resultado) · `jornada parar`.
Explorador de fútbol de Playdoit: `qb football events --date 2026-10-23 --top 40`.

---

## 9. Herramientas de revisión

| Quieres… | Comando |
|---|---|
| Ver cómo entiende una frase | `qb normalize "Flamengo más de 2.5 tiros al arco" --sport soccer` |
| Mercados que soporta | `qb markets soccer` |
| Historial de cuotas de un partido | `qb odds "Flamengo"` |
| Equivalencias aprendidas (mercados/equipos) | `qb aliases pending` · `approve <id>` |
| Latencias y errores · pruebas | `qb report` · `npm test` |

---

## Reglas que nunca cambian

- **Por defecto, nunca coloca apuestas.** Arma el cupón; el clic final es tuyo. Playdoit tiene además el bloqueo
  `QB_BLOCK_PLACEMENT=1`. Con `QB_ALLOW_PLACEMENT=1` (apagado salvo que lo prendas tú) Playdoit es la única excepción: tú sigues
  eligiendo casa, monto y tocando **✅ Apostar** + tu código 2FA en Telegram — el bot da ese clic por ti, validando que el
  cupón sea exactamente el que aprobaste. Detalle: [apostar-con-el-bot.md](apostar-con-el-bot.md).
- **Telegram es solo lectura:** no envía, no borra, no sale de canales; solo el bot te escribe a ti.
- **Cuotas siempre en decimal.**

**Todos los comandos:** [COMANDOS.md](COMANDOS.md) · Más detalle técnico: [00-indice.md](00-indice.md).
