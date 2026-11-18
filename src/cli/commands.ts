import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AltenarClient } from '../altenar/client.js';
import { formatOdds } from '../altenar/odds.js';
import { buildSystem, openStores, type Stores } from '../app/system.js';
import { loadAppConfig } from '../config/app-config.js';
import { loadConfig } from '../config/config.js';
import { FootballExplorer, type ExplorerEvent } from '../football/explorer.js';
import { buildLlm } from '../interpret/factory.js';
import { extractionToBet } from '../interpret/to-bet.js';
import { CATALOG } from '../markets/catalog/index.js';
import { KIND_LABEL, PERIOD_LABEL, SPORTS, type SportKey } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import { summarize } from '../observability/metrics.js';
import { betLine, dayLog } from '../present/day-log.js';
import { availabilityLines, legLabel, resultLines } from '../present/describe.js';
import { parseStake } from '../risk/staking.js';
import type { AliasScope } from '../store/aliases.js';
import { localDay, localTime } from '../store/db.js';
import { c, print, table } from './format.js';

type Opts = Record<string, string | boolean | undefined>;
type Cmd = (args: string[], o: Opts) => Promise<void>;

const str = (v: string | boolean | undefined) => (typeof v === 'string' ? v : undefined);
const num = (v: string | boolean | undefined, d: number) => (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const am = (d?: number | null) => (d && d > 1 ? formatOdds(d) : '—');

let stores: Stores | undefined;
const db = () => (stores ??= openStores());

/** The running process (qb run / qb serve), if any. */
async function service<T = unknown>(path: string, init?: RequestInit): Promise<T | undefined> {
  const cfg = loadConfig();
  try {
    const res = await fetch(`http://${cfg.http.host}:${cfg.http.port}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(cfg.http.token ? { authorization: `Bearer ${cfg.http.token}` } : {}) }, signal: init?.signal ?? AbortSignal.timeout(init?.method === 'POST' ? 30_000 : 1500) });
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

function dayArg(a: string | undefined): string {
  if (!a || a === 'today' || a === 'hoy') return localDay();
  if (a === 'yesterday' || a === 'ayer') return localDay(Date.now() - 86_400_000);
  if (/^\d{4}-\d{2}-\d{2}$/.test(a)) return a;
  throw new Error(`fecha inválida: ${a} (YYYY-MM-DD, today, yesterday)`);
}

/**
 * macOS: keep the Mac from idle-sleeping while this process lives (`caffeinate -w <pid>` ends with it).
 * A locked screen or a sleeping display does not stop the process; system sleep (lid closed on battery)
 * does — see docs/operacion-24-7.md. QB_CAFFEINATE=0 disables it.
 */
function keepAwake(log: { info: (m: string) => void; warn: (m: string) => void }): void {
  if (process.platform !== 'darwin' || process.env.QB_CAFFEINATE === '0') return;
  try {
    const child = spawn('/usr/bin/caffeinate', ['-ims', '-w', String(process.pid)], { stdio: 'ignore', detached: false });
    child.on('error', (e) => log.warn(`caffeinate not available: ${e.message}`));
    child.unref();
    log.info('caffeinate: idle/system sleep prevented while QuantumBet runs');
  } catch (e) {
    log.warn(`caffeinate failed: ${e instanceof Error ? e.message : e}`);
  }
}

async function runForever(opts: Parameters<typeof buildSystem>[0]): Promise<void> {
  // un solo equipo con QuantumBet: el último que enciendes manda; un arranque automático no le quita el mando a otro equipo
  const lead = opts?.telegram ? await leadershipFor() : undefined;
  if (lead === null) return;
  const sys = await buildSystem(opts);
  if (lead) {
    const { Leadership, stopThisService } = await import('../service/leader.js');
    const l = new Leadership({ ...lead.deps, notify: (h) => sys.notifier.send(h), stop: stopThisService, log: sys.log }, lead.claim);
    await l.start();
  }
  keepAwake(sys.log);
  // a 24/7 process must not die silently: log every stray rejection; on a real crash exit non-zero so the
  // service manager (launchd, tools/service.sh) restarts it and the bot announces the restart
  process.on('unhandledRejection', (e) => sys.log.error(`unhandled rejection: ${e instanceof Error ? e.stack : e}`));
  process.on('uncaughtException', (e) => {
    sys.log.error(`uncaught exception, exiting for restart: ${e.stack ?? e}`);
    process.exit(1);
  });
  print([c.bold('QuantumBet en marcha'), ...(await sys.statusLines()), c.dim('Ctrl+C para detener')]);
  const stop = async () => {
    sys.log.info('stopping');
    await sys.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await new Promise(() => {});
}

/** undefined = sin bot (no hay mando que llevar) · null = otro equipo tiene el mando y este arranque fue automático: no se enciende. */
async function leadershipFor(): Promise<{ claim: string; deps: { read(): Promise<string | undefined>; write(t: string): Promise<void> } } | null | undefined> {
  const app = loadAppConfig();
  if (!app.telegram.botToken) return undefined;
  const L = await import('../service/leader.js');
  const { botShortDescription } = await import('../notify/bot-api.js');
  const deps = botShortDescription(app.telegram.botToken);
  const manual = L.consumeTakeOver(path.join(app.dataDir, L.TAKE_OVER_FILE)) || !L.underLaunchd();
  const d = await L.decideStart(deps, manual);
  if (d.run) return { claim: d.claim, deps };
  print(c.yellow(`QuantumBet está encendido en ${d.holder.host} (desde ${d.holder.since}): este equipo se queda apagado. Para usarlo aquí: tools/service.sh start`));
  L.stopThisService();
  await new Promise((r) => setTimeout(r, 5_000)); // launchctl bootout termina este proceso
  return null;
}

export const commands: Record<string, Cmd> = {
  async run(_a, o) {
    await runForever({ telegram: !o['no-telegram'], browser: !o['no-browser'] });
  },

  async serve(_a, o) {
    await runForever({ telegram: false, browser: !o['no-browser'] });
  },

  async login() {
    await import('./login.js');
  },

  async telegram(a, o) {
    const { telegramCommand } = await import('./telegram.js');
    await telegramCommand(a, o);
  },

  /**
   * qb picks [--desde 2026-10-08] [--canal X] [--csv picks.csv]   lista de picks con su resultado (✅ ❌ ↩️ ⏳)
   * qb picks verificar [--desde …] [--limit 60]                 califica con SofaScore los que ya terminaron (gratis, sin IA)
   * qb picks marcar <id> ganada|perdida|nula · qb picks importar picks.csv
   */
  async picks(a, o) {
    const L = await import('../verify/pick-ledger.js');
    const s = db();
    const since = typeof o.desde === 'string' ? o.desde : typeof o.dia === 'string' ? o.dia : undefined;
    const sub = a[0];
    if (sub === 'marcar') {
      const v = L.parseVerdict(a[2] ?? '');
      if (!a[1] || !v) { print(c.red('uso: qb picks marcar <id> ganada|perdida|nula')); process.exitCode = 1; return; }
      s.bets.setResult(a[1], v, 'manual');
      print(`${a[1]} → ${v}`);
      return;
    }
    if (sub === 'importar') {
      if (!a[1]) { print(c.red('uso: qb picks importar picks.csv')); process.exitCode = 1; return; }
      const r = L.importCsv(s.bets, a[1]);
      print(`${r.applied} resultados cargados · ${r.skipped} filas sin resultado reconocible`);
      return;
    }
    if (sub === 'releer') {
      // los picks que llegaron sin intérprete se leen ahora (sin aviso ni cupón) para la trazabilidad
      const { backfillPicks } = await import('../verify/backfill.js');
      const { buildLlm } = await import('../interpret/factory.js');
      const w = buildLlm(s.app.llm, s.llmUsage, (m) => print(c.yellow(m)));
      const r = await backfillPicks({ store: s.store, bets: s.bets, interpreter: w.interpreter, normalizer: s.normalizer }, { since: since ?? `${localDay().slice(0, 7)}-01`, onlyEnabled: !o.all, onProgress: (l) => print(l) });
      print(c.bold(`\n${r.picks} picks registrados · ${r.ignored} no eran pick · ${r.prefiltered} descartados sin gastar modelo · ${r.errors} errores`));
      return;
    }
    if (sub === 'verificar') {
      const { openSofaScore } = await import('../verify/sofascore-reader.js');
      const { createLogger } = await import('../observability/logger.js');
      print(c.dim('Abriendo SofaScore (sin ventana, perfil del scout)…'));
      const ss = await openSofaScore(createLogger({ level: 'error' }));
      try {
        const r = await L.verifyPicks(ss.get, s.store, s.bets, { since, limit: typeof o.limit === 'string' ? Number(o.limit) : 60, onProgress: (l) => print(l) });
        print(c.bold(`\n${r.settled} calificados · ${r.unknown} sin poder calificar solos (márcalos con qb picks marcar o el CSV) · ${r.checked} revisados`));
      } finally {
        await ss.close();
      }
      return;
    }
    const rows = L.listPicks(s.store, { since, channel: typeof o.canal === 'string' ? o.canal : undefined });
    if (o.csv) {
      const file = `logs/picks-${new Date().toISOString().slice(0, 10)}.csv`;
      fs.mkdirSync('logs', { recursive: true });
      fs.writeFileSync(file, L.toCsv(rows));
      print(`${rows.length} picks → ${file} (llena «resultado» con ganada/perdida/nula y corre qb picks importar ${file})`);
      return;
    }
    print(rows.map((r) => L.pickLine(r)));
    const done = rows.filter((r) => r.result);
    print(c.dim(`${rows.length} picks · ${done.filter((r) => r.result === 'won').length} ✅ · ${done.filter((r) => r.result === 'lost').length} ❌ · ${rows.length - done.length} ⏳ sin resultado`));
  },

  /** qb canales — récord que reporta cada canal (y el verificado), racha y montos del plan del día */
  async canales(_a, o) {
    const { channelRecords, recordLines } = await import('../risk/channel-stakes.js');
    const { readPlan, effectivePlan, localDay } = await import('../config/day-plan.js');
    const s = db();
    const p = effectivePlan(readPlan(s.app.dataDir), localDay());
    if (o.csv) {
      // del mes en curso (o --desde AAAA-MM-DD), solo los canales de la carpeta (los activos): por canal y pick por pick
      const { recordsCsv, emptyPickStats } = await import('../risk/channel-stakes.js');
      const { listPicks, attachReports, picksCsv } = await import('../verify/pick-ledger.js');
      const os = await import('node:os');
      const path = await import('node:path');
      const since = typeof o.desde === 'string' ? o.desde : `${localDay().slice(0, 7)}-01`;
      const picks = await attachReports(s.store, listPicks(s.store, { since, onlyEnabled: !o.all }));
      const by = new Map<string, ReturnType<typeof emptyPickStats>>();
      for (const r of picks) {
        const x = by.get(r.channel) ?? emptyPickStats();
        x.total++;
        if (r.result) x[r.result]++;
        if (r.reported === 'silence') x.silence++;
        if (r.result === 'lost') { if (r.reported === 'L') x.lostAdmitted++; else if (r.reported === 'silence') x.lostSilent++; }
        if (r.reported === 'silence' && (r.result === 'won' || r.result === 'lost')) { x.silenceVerified++; if (r.result === 'lost') x.silenceLost++; }
        by.set(r.channel, x);
      }
      fs.mkdirSync('salidas', { recursive: true });
      const files = [[`salidas/canales-${since}.csv`, recordsCsv(channelRecords(s.store, { since, onlyEnabled: !o.all }), by)], [`salidas/picks-${since}.csv`, picksCsv(picks)]] as const;
      const desk = path.join(os.homedir(), 'Desktop');
      for (const [f, body] of files) {
        fs.writeFileSync(f, body);
        try { fs.copyFileSync(f, path.join(desk, path.basename(f))); } catch { /* sin Escritorio: queda en salidas/ */ }
      }
      print([`Estadísticas desde ${since} (${o.all ? 'todos los canales' : 'carpeta Principal'}):`, ...files.map(([f]) => `  ${f}  (copia en ~/Desktop/${path.basename(f)})`)]);
      return;
    }
    print(recordLines(channelRecords(s.store), { base: p.monto, stakazo: p.stakazo }));
  },

  /** qb plan [casas X,Y | carpeta NOMBRE | silenciar CANAL | activar CANAL | limpiar] [--dia hoy|mañana|AAAA-MM-DD] [--siempre] */
  async plan(a, o) {
    const { runPlan } = await import('../app/plan-commands.js');
    const { TelegramStore } = await import('../store/telegram.js');
    const s = db();
    const tg = new TelegramStore(s.store);
    try {
      print(runPlan(a[0], a.slice(1), { dia: typeof o.dia === 'string' ? o.dia : undefined, siempre: !!o.siempre }, { dataDir: s.app.dataDir, chats: () => tg.chats() }));
    } catch (e) {
      print(c.red(e instanceof Error ? e.message : String(e)));
      process.exitCode = 1;
    }
  },

  /** Revisión externa del servicio (LaunchAgent cada 7 h): src/cli/guardia.ts. */
  async guardia(_a, o) {
    const { guardia } = await import('./guardia.js');
    await guardia(o);
  },

  async status() {
    const s = db();
    const live = await service<{ lines: string[] }>('/v2/status');
    const risk = s.staking.status();
    const d = s.bets.day();
    print([
      c.bold('QUANTUMBET · estado'),
      ...(live?.lines ?? [c.yellow('⚠ ningún proceso `qb run`/`qb serve` en marcha')]),
      `Banca ${risk.bookmaker}: ${risk.balance.toFixed(2)} · día ${risk.dayPnlPct.toFixed(1)}% · semana ${risk.weekPnlPct.toFixed(1)}%${risk.paused ? c.red(` · PAUSADO (${risk.pausedReason})`) : ''}`,
      `Hoy: ${d.received} recibidas · ${d.prepared} preparadas · ${d.unavailable} no disponibles · ${d.errors} errores${d.review ? ` · ${d.review} en revisión` : ''}`,
      `Base de datos: ${s.app.dbPath}`,
    ]);
  },

  async bets(a, o) {
    print(dayLog(db().bets.day(dayArg(a[0] ?? str(o.date))), { last: num(o.limit, 25), ids: !!o.ids }));
  },

  async bet(a) {
    if (!a[0]) throw new Error('uso: qb bet <id>');
    const g = db().bets.get(a[0], { allowPrefix: true });
    if (!g) throw new Error(`no existe la apuesta ${a[0]}`);
    const data = JSON.parse(g.bet.data_json) as { bet?: Parameters<typeof resultLines>[0]; result?: BetResult };
    const out = [c.bold(`${g.bet.id} · ${g.bet.summary}`), `${localTime(g.bet.created_at)} · ${g.bet.status} · canal ${g.bet.source_channel ?? '—'}${g.bet.stake ? ` · monto $${g.bet.stake}` : ''}`];
    if (g.bet.raw_text) out.push(c.dim(`Texto: ${g.bet.raw_text.replace(/\s+/g, ' ').slice(0, 300)}`));
    if (data.result) out.push('', ...resultLines(data.bet, data.result));
    else for (const l of g.legs) out.push(`• ${l.event_text} — ${l.market_kind} ${l.side ?? ''} ${l.line ?? ''} ${l.player ?? ''} [${l.status ?? g.bet.status}]`);
    if (g.bet.error_message && !data.result) out.push(c.yellow(`⚠ ${g.bet.error_message}`));
    if (data.result) {
      const st = Object.entries(data.result.timings.stages).map(([k, v]) => `${k} ${v}`).join(' · ');
      out.push('', c.dim(`Tiempos (ms): total ${data.result.timings.totalMs}${data.result.timings.receivedToReadyMs !== undefined ? ` · recepción→listo ${data.result.timings.receivedToReadyMs}` : ''}`), c.dim(st));
    }
    const timings = g.actions.filter((x) => x.stage.startsWith('timing:')).map((x) => `${x.stage.slice(7)} ${JSON.parse(x.detail_json).ms}`);
    if (timings.length) out.push(c.dim(`Pipeline (ms): ${timings.join(' · ')}`));
    const hist = g.actions.filter((x) => !x.stage.startsWith('timing:')).map((x) => `${localTime(x.ts)} ${x.stage}`);
    if (hist.length) out.push(c.dim(`Historial: ${hist.join(' → ')}`));
    print(out);
  },

  async failed(a, o) {
    const rows = db().bets.failed(dayArg(a[0] ?? str(o.date)));
    if (!rows.length) return print('Sin apuestas fallidas.');
    for (const { bet, legs } of rows) {
      print(betLine(bet, true));
      if (bet.error_message) print(c.dim(`   ${bet.error_message.slice(0, 240)}`));
      for (const l of legs) {
        if (l.availability_json) for (const line of availabilityLines(JSON.parse(l.availability_json))) print(`   ${line}`);
        else if (l.error_message) print(c.dim(`   pierna ${l.idx + 1}: ${l.error_message}`));
      }
    }
  },

  async prepare(a, o) {
    let body: unknown;
    if (o.text !== undefined) {
      const app = loadAppConfig();
      const s = db();
      const interpreter = buildLlm(app.llm, s.llmUsage, (m) => print(c.yellow(m))).interpreter;
      const text = String(o.text);
      const { extraction, ms } = await interpreter.extract({ text, images: [] });
      const ib = extractionToBet(extraction, s.normalizer, { requestId: `cli-${Date.now()}`, receivedAt: new Date().toISOString(), rawText: text, stakeFor: (x) => { try { return s.staking.stake(parseStake(x.stake_raw, x.units)); } catch { return undefined; } } });
      print([c.bold(`Interpretación (${ms} ms): ${ib.status}`), ...(ib.bet?.legs.map((l, i) => `${i + 1}. ${legLabel(l)}  ${c.dim(`[${l.normalization?.source}]`)}`) ?? []), ...ib.reasons.map((r) => c.yellow(`⚠ ${r}`)), ...ib.warnings.map((w) => c.yellow(`⚠ ${w}`))]);
      if (o.dry || !ib.bet) return;
      body = ib.bet;
    } else {
      if (!a[0]) throw new Error('uso: qb prepare <bet.json> | --text "…" [--dry]');
      body = JSON.parse(fs.readFileSync(a[0], 'utf8'));
    }
    const remote = await service<BetResult>('/v2/bets/prepare', { method: 'POST', body: JSON.stringify(body) });
    if (remote) return print(resultLines(undefined, remote));
    // nothing running: start the engine here (headed browser) and keep the slip for review
    const sys = await buildSystem({ telegram: false, http: false });
    const r = await sys.engine!.prepareBet(body);
    print(resultLines(undefined, r));
    if (o['keep-open']) {
      print(c.dim('Cupón preparado en la ventana del navegador. Ctrl+C para salir.'));
      process.on('SIGINT', async () => { await sys.stop(); process.exit(0); });
      await new Promise(() => {});
    }
    await sys.stop();
    process.exitCode = r.status === 'READY' ? 0 : 1;
  },

  async apostar(a, o) {
    const { apostarCommand } = await import('./apostar.js');
    await apostarCommand(a, o);
  },

  async ['2fa'](a: string[], o) {
    const { generateSecret, otpauthUri, totp } = await import('../app/totp.js');
    const { loadTotpSecret, saveTotpSecret } = await import('../app/totp-store.js');
    const app = loadAppConfig();
    if (a[0] === 'setup') {
      const existing = loadTotpSecret(app.dataDir);
      if (existing && !o.force) { print(c.yellow('Ya hay un 2FA configurado. Repite con `qb 2fa setup --force` para reemplazarlo (invalidará el anterior).')); return; }
      const secret = generateSecret();
      const file = saveTotpSecret(app.dataDir, secret);
      // el QR va en la misma salida: se escanea con el autenticador sin copiar la clave
      const { default: qrcode } = await import('qrcode-terminal');
      let qr = '';
      qrcode.generate(otpauthUri(secret), { small: true }, (s: string) => (qr = s));
      print([c.bold('2FA configurado para "Apostar".'), '', 'En Google Authenticator → + → "Introducir clave de configuración":', `  Cuenta: QuantumBet`, `  Clave:  ${secret}`, '  Tipo:   Basado en tiempo', '', 'O escanea este QR con el autenticador (+ → "Escanear un código QR"):', '', qr, 'Mismo QR como otpauth://:', `  ${otpauthUri(secret)}`, '', `Código ahora mismo (para probar): ${totp(secret)}`, c.dim(`Guardado en ${file} (0600). Reinicia el servicio para que tome efecto.`)]);
      return;
    }
    if (a[0] === 'qr') {
      // la MISMA clave de nuevo (otro teléfono / reinstalar el autenticador), sin invalidar la anterior
      const secret = loadTotpSecret(app.dataDir);
      if (!secret) { print('No hay 2FA configurado: `qb 2fa setup`.'); return; }
      const { default: qrcode } = await import('qrcode-terminal');
      let qr = '';
      qrcode.generate(otpauthUri(secret), { small: true }, (s: string) => (qr = s));
      print(['QR de la clave actual (no cambia nada):', '', qr, `Código ahora mismo (para comparar con tu app): ${totp(secret)}`]);
      return;
    }
    if (a[0] === 'code') {
      const secret = loadTotpSecret(app.dataDir);
      if (!secret) { print('No hay 2FA configurado: `qb 2fa setup`.'); return; }
      print(`Código actual: ${totp(secret)}`);
      return;
    }
    const on = !!loadTotpSecret(app.dataDir);
    print([`2FA para apostar: ${on ? c.green('ACTIVADO') : c.yellow('no configurado')}`, 'qb 2fa setup   · qb 2fa code   · qb 2fa setup --force']);
  },

  async next() {
    const r = await service<{ released: boolean }>('/v2/betslip/release', { method: 'POST', body: '{}' });
    print(r ? (r.released ? '✓ Cupón liberado' : 'No había cupón retenido') : '⚠ ningún proceso en marcha');
  },

  async normalize(a, o) {
    const text = a.join(' ');
    const sport = (str(o.sport) ?? 'soccer') as SportKey;
    if (!SPORTS.includes(sport)) throw new Error(`deporte inválido (${SPORTS.join(', ')})`);
    const r = db().normalizer.normalize({ sport, event: { home: str(o.home), away: str(o.away) }, marketText: str(o.market), selectionText: text });
    print([c.bold(`${r.status} · fuente ${r.source ?? '—'} · confianza ${r.confidence.toFixed(2)}`), r.leg ? `${legLabel(r.leg)}  ${c.dim(JSON.stringify({ market: r.leg.market, selection: r.leg.selection }))}` : '(sin mercado)', ...r.notes.map((n) => c.yellow(`⚠ ${n}`)), ...r.warnings.map((n) => c.yellow(`⚠ ${n}`))]);
  },

  async markets(a) {
    const sports = (a[0] ? [a[0]] : ['soccer', 'tennis', 'basketball']) as SportKey[];
    for (const s of sports) {
      const specs = CATALOG[s];
      if (!specs) throw new Error(`deporte desconocido: ${s}`);
      print(c.bold(`\n${s} — ${specs.length} mercados`));
      print(table(specs.map((m) => [m.priority, KIND_LABEL[m.kind], PERIOD_LABEL[m.period] || 'partido', m.team ?? '', m.typeIds.join(',') + (m.milestoneTypeIds ? ` +${m.milestoneTypeIds.join(',')}` : ''), m.labels[0] ?? '']), ['prio', 'mercado', 'periodo', 'equipo', 'typeId', 'nombre en Playdoit']));
    }
  },

  async odds(a) {
    const q = a.join(' ');
    if (!q) throw new Error('uso: qb odds <evento|eventId>');
    const s = db();
    const ev = /^\d+$/.test(q) ? s.events.get(Number(q)) : s.events.search(q, 1)[0];
    if (!ev) throw new Error(`sin datos para "${q}" (la memoria se llena con el uso del sistema y con qb football events)`);
    const rows = s.memory.eventOdds(ev.event_id);
    print(c.bold(`${ev.name} · ${ev.league ?? ''} · ${localDay(ev.start_time)} ${localTime(ev.start_time)} · ${rows.length} cuotas`));
    let last = '';
    for (const r of rows) {
      const m = (r.market_name ?? String(r.market_type_id)).replace(/\s+/g, ' ');
      if (m !== last) { print(c.cyan(m)); last = m; }
      const hist = s.memory.history(r.odd_id, 5).map((h) => h.price.toFixed(2)).reverse();
      print(`  ${(r.name ?? '').padEnd(34)} ${am(r.price).padStart(6)}  ${r.price.toFixed(2)}${r.status ? c.yellow(' (cerrada)') : ''}  ${c.dim(localTime(r.observed_at))}${hist.length > 1 ? c.dim(`  hist ${hist.join('→')}`) : ''}`);
    }
  },

  async aliases(a, o) {
    const s = db();
    const sub = a[0] ?? 'pending';
    if (sub === 'approve' || sub === 'reject') {
      const id = Number(a[1]);
      const target = str(o.target) ? JSON.parse(str(o.target)!) : undefined;
      const r = s.aliases.setStatus(id, sub === 'approve' ? 'validated' : 'rejected', target);
      if (!r) throw new Error(`alias ${id} no existe`);
      return print(`✓ alias ${id} "${r.phrase}" → ${JSON.stringify(r.target)} [${r.status}]`);
    }
    if (sub === 'add') {
      // qb aliases add "Línea de gol" --scope market --sport soccer --target '{"kind":"total"}'
      const phrase = a.slice(1).join(' ');
      if (!phrase || !str(o.target)) throw new Error('uso: qb aliases add "<frase>" --scope market|team --sport soccer --target \'{"kind":"total"}\'');
      const r = s.aliases.add((str(o.scope) ?? 'market') as AliasScope, str(o.sport) ?? '*', phrase, JSON.parse(str(o.target)!));
      return print(`✓ alias validado ${r.id}: "${r.phrase}" → ${JSON.stringify(r.target)}`);
    }
    const status = sub === 'list' ? undefined : sub === 'pending' ? (['suggested', 'unknown'] as const) : undefined;
    const rows = s.aliases.list({ status: status ? [...status] : undefined, limit: num(o.limit, 50) });
    print(table(rows.map((r) => [r.id, r.status, r.scope, r.sport, r.phrase.slice(0, 40), JSON.stringify(r.target).slice(0, 50), r.hits, r.source]), ['id', 'estado', 'tipo', 'deporte', 'frase', 'destino', 'vistas', 'origen']));
    if (sub === 'pending' && rows.length) print(c.dim('\nqb aliases approve <id> · qb aliases reject <id> · --target \'{"kind":"…"}\' para corregir el destino'));
  },

  async football(a, o) {
    const sub = a[0] ?? 'events';
    const s = db();
    if (sub === 'export') {
      const date = dayArg(str(o.date));
      const from = new Date(`${date}T00:00:00-06:00`).toISOString();
      const to = new Date(Date.parse(from) + num(o.days, 1) * 86_400_000).toISOString();
      const evs = s.events.between(66, from, to);
      const data = evs.map((e) => ({ ...e, flags: e.flags_json ? JSON.parse(e.flags_json) : {}, odds: s.memory.eventOdds(e.event_id).map((r) => ({ market: r.market_name, typeId: r.market_type_id, name: r.name, line: r.line, price: r.price, status: r.status, at: r.observed_at })) }));
      if (o.csv) {
        print('event_id,start_time,league,home,away,market_count');
        for (const e of evs) print([e.event_id, e.start_time, e.league, e.home, e.away, e.market_count].map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(','));
      } else process.stdout.write(`${JSON.stringify(data, null, 1)}\n`);
      return;
    }
    if (sub !== 'events') throw new Error('uso: qb football events | qb football export');
    const explorer = new FootballExplorer(new AltenarClient(loadConfig().api), s.events, s.memory, s.store);
    const r = await explorer.explore({ date: str(o.date) ? dayArg(str(o.date)) : undefined, days: num(o.days, 2), league: str(o.league), includeLive: !!o.live });
    const top = o.all ? Infinity : num(o.top, 40);
    if (o.json) return void process.stdout.write(`${JSON.stringify(r, null, 1)}\n`);
    if (o.csv) {
      print('day,time,score,league,home,away,markets,home_odds,draw_odds,away_odds,over25,under25,flags');
      for (const e of r.events) print([e.day, localTime(e.startTime), e.score, e.league, e.home, e.away, e.marketCount, e.odds.home, e.odds.draw, e.odds.away, e.odds.over25, e.odds.under25, e.flags.join('|')].map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(','));
      return;
    }
    const byDay = new Map<string, ExplorerEvent[]>();
    for (const e of r.events) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
    print(c.dim(`${r.fetched.events} partidos · ${r.fetched.pages} páginas · ${r.fetched.ms} ms`));
    for (const [day, list] of byDay) {
      const shown = [...list].sort((x, y) => y.score - x.score).slice(0, top);
      print(c.bold(`\n${day} — ${list.length} partidos${shown.length < list.length ? ` (top ${shown.length})` : ''}`));
      print(table(shown.map((e) => [localTime(e.startTime), e.score, `${e.category} · ${e.league}`.slice(0, 38), `${e.home} vs ${e.away}`.slice(0, 44), e.marketCount, am(e.odds.home), am(e.odds.draw), am(e.odds.away), am(e.odds.over25), e.flags.join(',') + (o.explain ? ` ${Object.entries(e.components).map(([k, v]) => `${k}${v > 0 ? '+' : ''}${v}`).join(' ')}` : '')]), ['hora', 'score', 'liga', 'partido', 'merc', '1', 'X', '2', 'O2.5', o.explain ? 'notas · componentes' : 'notas']));
    }
  },

  async pause() {
    db().staking.pause(undefined, 'paused via CLI (qb pause)');
    print('⛔ Pausado');
  },

  async resume() {
    db().staking.resume();
    print('✓ Reanudado');
  },

  async report(_a, o) {
    const cfg = loadConfig();
    const since = Date.now() - num(o.days, 7) * 86_400_000;
    const files = fs.existsSync(cfg.logDir) ? fs.readdirSync(cfg.logDir).filter((f) => /^bets-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) : [];
    const results: Array<import('../model/result.js').PrepareResult & { type?: string }> = [];
    for (const f of files) for (const line of fs.readFileSync(`${cfg.logDir}/${f}`, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (Date.parse(r.finishedAt) >= since) results.push(r); } catch { /* skip */ }
    }
    const by = (t: string) => summarize(results.filter((r) => (r.type ?? 'single') === t));
    process.stdout.write(`${JSON.stringify({ days: num(o.days, 7), all: summarize(results), single: by('single'), parlay: by('parlay') }, null, 2)}\n`);
  },

  async bench(a, o) {
    process.argv = [process.argv[0]!, 'bench', ...(a[0] ? [a[0]] : []), ...(o.parlay ? ['--parlay', String(o.parlay)] : [])];
    await import('../../tools/bench-engine.js');
  },
};
