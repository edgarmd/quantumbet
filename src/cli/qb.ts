#!/usr/bin/env node
/**
 * qb — QuantumBet command line. Queries read the SQLite database directly (no running process
 * needed); actions talk to the running `qb run` / `qb serve` over the local HTTP service, or start
 * the engine in-process when nothing is running. See docs/cli.md.
 */
import { parseArgs } from 'node:util';
import { commands } from './commands.js';

const HELP = `qb — QuantumBet

Sistema
  qb run                         Telegram + intérprete + motor + HTTP (proceso 24/7)
  qb serve                       Motor + HTTP (sin Telegram)
  qb status                      Salud del sistema, banca y resumen del día
  qb login                       Abre el navegador del motor para iniciar sesión en Playdoit
  qb telegram login              Crea la sesión de Telegram de QuantumBet (solo lectura)
  qb telegram chats | enable <id> | disable <id>   Canales a monitorear (marca local)
  qb telegram test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--slip] [--no-llm]
                                 Práctica con historial: clasificación → contexto → OCR → apuesta → Playdoit (nunca coloca)
  qb telegram patterns [approve|reject <id>] · qb telegram safety

Apuestas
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
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      date: { type: 'string' }, days: { type: 'string' }, league: { type: 'string' }, top: { type: 'string' }, all: { type: 'boolean' },
      explain: { type: 'boolean' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, ids: { type: 'boolean' }, text: { type: 'string' },
      dry: { type: 'boolean' }, 'keep-open': { type: 'boolean' }, sport: { type: 'string' }, home: { type: 'string' }, away: { type: 'string' },
      market: { type: 'string' }, parlay: { type: 'string' }, scope: { type: 'string' }, target: { type: 'string' }, live: { type: 'boolean' },
      limit: { type: 'string' }, 'no-telegram': { type: 'boolean' }, 'no-browser': { type: 'boolean' },
      chat: { type: 'string' }, since: { type: 'string' }, fixtures: { type: 'string' }, 'no-llm': { type: 'boolean' }, llm: { type: 'boolean' }, 'no-resolve': { type: 'boolean' }, slip: { type: 'boolean' }, 'save-fixtures': { type: 'string' },
    },
  });
  const fn = commands[cmd];
  if (!fn) {
    process.stderr.write(`comando desconocido: ${cmd}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  await fn(positionals, values as Record<string, string | boolean | undefined>);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : e}\n`);
  process.exitCode = 1;
});
