#!/usr/bin/env node
/**
 * qb — QuantumBet command line. Queries read the SQLite database directly (no running process
 * needed); actions talk to the running `qb run` / `qb serve` over the local HTTP service, or start
 * the engine in-process when nothing is running. See docs/COMANDOS.md.
 */
import { parseCliArgs } from './args.js';
import { commands } from './commands.js';

const HELP = `qb — QuantumBet

Sistema
  qb run                         Telegram + intérprete + motor + HTTP (proceso 24/7)
  qb serve                       Motor + HTTP (sin Telegram)
  qb status                      Salud del sistema, banca y resumen del día
  qb login                       Abre el navegador del motor para iniciar sesión en Playdoit
  qb plan                        Plan del día: casas, carpeta de Telegram y canales silenciados (data/plan.json)
  qb plan casas playdoit,novibet [--dia mañana|AAAA-MM-DD] [--siempre]   Casas de hoy (o de ese día, o de siempre)
  qb plan carpeta Principal [--dia …] [--siempre]                       Carpeta de Telegram de donde se leen los canales
  qb plan silenciar "Rey Analista" [--dia hoy] · qb plan activar "Rey Analista" · qb plan limpiar [--dia …]
  qb plan monto 20 · qb plan stakazo 150        Montos: normal (alto = ×1.5) y stakazo fijo [--dia …]
  qb canales [--csv [--desde D]]  Récord que reporta cada canal, racha, verificado y stake típico (--csv: salidas/canales-<mes>.csv)
  qb picks [--desde D] [--canal X] [--csv]   Todos los picks con su resultado (✅ ❌ ↩️ ⏳)
  qb picks verificar [--desde D]  Califica con SofaScore los terminados (gratis) · qb picks marcar <id> ganada|perdida|nula · qb picks importar picks.csv
  qb telegram login              Crea la sesión de Telegram de QuantumBet (solo lectura)
  qb telegram chats [--buscar X] [--carpeta X] | folders | enable <id>… | enable --carpeta X   Canales a monitorear (marca local, por id)
  qb telegram test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--slip] [--no-llm]
                                 Práctica con historial: clasificación → contexto → OCR → apuesta → Playdoit (nunca coloca)
  qb telegram simulate --text "…" [--channel "Nombre"]
                                 Mete ese texto en el flujo REAL de qb run (tarjeta, botones, 2FA y clic reales si
                                 QB_ALLOW_PLACEMENT=1) — canal "Prueba manual (CLI)", no mezcla estadísticas. Necesita qb run.
  qb telegram patterns [approve|reject <id>] · qb telegram safety

Apuestas
  qb apostar [apuesta|parlay] ["selección" …] [--monto N] [--casa playdoit|ivibet|ambas|ver] [--sport soccer]
                                 Arma a mano una apuesta sencilla o parlay en Playdoit e Ivibet (sin modelo; nunca confirma)
  qb bets [today|DATE] [--ids]   Registro del día
  qb bet <id>                    Detalle: piernas, cuotas, alternativas, tiempos
  qb failed [DATE]               No disponibles, en revisión y errores (con alternativas)
  qb prepare <bet.json>          Prepara una apuesta (v1/v2) en el cupón
  qb prepare --text "…"          Interpreta un texto de tipster y lo prepara (--dry: solo interpreta)
  qb next                        Libera el cupón retenido (siguiente apuesta)

Mercados y cuotas
  qb normalize "<texto>" --sport soccer [--home A --away B]   Cómo se entiende una frase
  qb markets [soccer|tennis|basketball|…]                     Catálogo soportado
  qb odds <evento|eventId>                                    Memoria de cuotas de un evento
  qb aliases [pending|list|approve <id>|reject <id>|add …]    Equivalencias de mercados/equipos

Fútbol
  qb football events [--date D] [--days 2] [--league X] [--top 40] [--all] [--explain] [--json|--csv]
  qb football export --date D [--csv]     Datos estructurados (eventos + cuotas) para análisis

Riesgo y rendimiento
  qb pause | qb resume           Kill switch
  qb report [--days 7]           Latencias y errores
  qb bench [n] [--parlay 3]      Benchmark contra el sitio real
`;

// `qb … | head` closes stdout early: exit quietly instead of crashing with EPIPE
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e; });

async function main() {
  // .env in the working directory (betbot used pydantic-settings for the same)
  try { process.loadEnvFile(); } catch { /* no .env: environment only */ }
  const argv = process.argv.slice(2);
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(HELP);
    return;
  }
  const { positionals, values } = parseCliArgs(rest);
  const fn = commands[cmd];
  if (!fn) {
    process.stderr.write(`comando desconocido: ${cmd}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  await fn(positionals, values);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? (process.env.QB_DEBUG ? e.stack : e.message) : e}\n`);
  process.exitCode = 1;
});
