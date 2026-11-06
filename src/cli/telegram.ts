/**
 * qb telegram … — every command here is READ-ONLY on Telegram (Safety Boundary, docs/telegram.md).
 *   login                      create this app's own session (the only command allowed to authenticate)
 *   chats [--all] [--buscar TEXTO] [--limit N]   list your chats (local cache refreshed with messages.GetDialogs, archived included)
 *   folders                    list your chat folders (messages.GetDialogFilters, READ)
 *   chats … [--carpeta NOMBRE] only the chats of one folder
 *   enable <id|@user>… / disable <id|@user>…    choose monitored chats (LOCAL flag only; several at once)
 *   enable --carpeta NOMBRE    every channel/group of a folder (LOCAL flag only)
 *   test [--chat X] [--limit 50] [--since 24h] [--fixtures DIR] [--no-llm] [--no-resolve] [--slip] [--save-fixtures DIR]
 *   simulate --text "…" [--channel NOMBRE]    feeds text through the REAL pipeline on `qb run` (real card/buttons/2FA/click)
 *   patterns [approve <id> | reject <id>]      tipster formats (detected → validated)
 *   safety                     print the allow-list
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { formatOdds } from '../altenar/odds.js';
import { openStores } from '../app/system.js';
import { loadAppConfig } from '../config/app-config.js';
import { loadConfig } from '../config/config.js';
import { PlaydoitEngine } from '../engine/engine.js';
import { buildLlm } from '../interpret/factory.js';
import type { Interpreter } from '../interpret/interpreter.js';
import { createLogger } from '../observability/logger.js';
import { MetricsSink } from '../observability/metrics.js';
import { NoOcr, VisionOcr, type OcrEngine } from '../ocr/vision.js';
import { legLabel } from '../present/describe.js';
import { localTime } from '../store/db.js';
import { TelegramStore } from '../store/telegram.js';
import { findFolder, type FolderRule } from '../telegram/folders.js';
import { RecordedInterpreter, runDryRun, type DryRunReport, type DryRunRow } from '../telegram/dry-run.js';
import { readSession, telegramLogin } from '../telegram/listener.js';
import type { TgMessage } from '../telegram/model.js';
import { FORBIDDEN_EXAMPLES, LOGIN_REQUESTS, READ_ONLY_REQUESTS } from '../telegram/safety.js';
import { FixtureSource, GramjsSource, type MessageSource } from '../telegram/source.js';
import { c, print, table } from './format.js';

type Opts = Record<string, string | boolean | undefined>;
const str = (v: string | boolean | undefined) => (typeof v === 'string' ? v : undefined);
const num = (v: string | boolean | undefined, d: number) => (typeof v === 'string' && !Number.isNaN(Number(v)) ? Number(v) : d);
const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const am = (d?: number) => (d && d > 1 ? formatOdds(d) : '—');

function sinceArg(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.match(/^(\d+)\s*(m|h|d)$/);
  if (m) return new Date(Date.now() - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd']).toISOString();
  if (!Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  throw new Error(`--since inválido: ${v} (ej. 24h, 3d, 2026-09-24)`);
}

async function connectReadOnly(): Promise<GramjsSource> {
  const app = loadAppConfig();
  if (!app.telegram.apiId || !app.telegram.apiHash) throw new Error('TG_API_ID / TG_API_HASH no configurados (my.telegram.org)');
  const session = readSession(app.telegram.sessionFile);
  if (!session) throw new Error('no hay sesión de Telegram: `qb telegram login`');
  const src = new GramjsSource(session, app.telegram.apiId, app.telegram.apiHash);
  await src.connect();
  return src;
}

export async function telegramCommand(args: string[], o: Opts): Promise<void> {
  const sub = args[0] ?? 'chats';
  const stores = openStores();
  const tg = new TelegramStore(stores.store);

  if (sub === 'login') {
    const app = loadAppConfig();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    print(c.dim('Se crea una sesión PROPIA de QuantumBet (dispositivo "QuantumBet (read-only)"). No cambia tus chats ni membresías; la puedes cerrar en Ajustes → Dispositivos.'));
    const who = await telegramLogin(app.telegram, (q) => rl.question(q));
    rl.close();
    print(`✓ Sesión guardada para ${who} en ${app.telegram.sessionFile}`);
    return;
  }

  if (sub === 'safety') {
    print([c.bold('Telegram Safety Boundary — solo estas operaciones pueden enviarse:'), ...[...READ_ONLY_REQUESTS].map((r) => `  READ   ${r}`), ...[...LOGIN_REQUESTS].map((r) => `  AUTH   ${r}  (solo en qb telegram login)`), c.bold('Ejemplos rechazados siempre:'), ...FORBIDDEN_EXAMPLES.map((r) => `  ✗      ${r}`)]);
    return;
  }

  if (sub === 'folders') {
    const src = await connectReadOnly();
    try {
      tg.upsertChats(await src.dialogs());
      const folders = await src.folders();
      if (!folders.length) return print('No tienes carpetas de chats en Telegram (solo "Todos").');
      const known = new Map(tg.chats().map((r) => [r.chat_id, r]));
      print(table(folders.map((f) => {
        const rows = f.chatIds.map((id) => known.get(id)).filter((r) => r && (r.type === 'channel' || r.type === 'group'));
        return [f.title, rows.length, rows.filter((r) => r!.enabled).length];
      }), ['carpeta', 'canales/grupos', 'monitoreados']));
      print(c.dim('\nqb telegram chats --carpeta "<nombre>" · qb telegram enable --carpeta "<nombre>"'));
    } finally {
      await src.close();
    }
    return;
  }

  if (sub === 'chats') {
    const src = await connectReadOnly();
    let folderIds: Set<string> | undefined;
    const carpeta = str(o.carpeta);
    try {
      tg.upsertChats(await src.dialogs(typeof o.limit === 'string' ? num(o.limit, 0) || undefined : undefined));
      if (carpeta) folderIds = await folderChatIds(src, carpeta);
    } finally {
      await src.close();
    }
    const q = str(o.buscar) ?? str(o.search);
    const rows = tg.chats().filter((r) => (o.all || r.type === 'channel' || r.type === 'group') && (!q || fold(`${r.title ?? ''} ${r.username ?? ''}`).includes(fold(q))) && (!folderIds || folderIds.has(r.chat_id)));
    print(table(rows.map((r) => [r.enabled ? '●' : ' ', r.chat_id, (r.title ?? '').slice(0, 40), r.type ?? '', r.username ? `@${r.username}` : '', r.messages_seen || '', r.bets_seen || '']), ['', 'id', 'chat', 'tipo', 'usuario', 'msgs', 'picks']));
    print(c.dim(`\n${rows.length} chats${q ? ` que contienen "${q}"` : ''}${carpeta ? ` en la carpeta "${carpeta}"` : ''} · ● = monitoreado. qb telegram enable <id> [<id>…] (solo marca local; nunca se une ni sale de nada)`));
    return;
  }

  if (sub === 'enable' || sub === 'disable') {
    const ids = args.slice(1).flatMap((a) => a.split(',')).map((a) => a.trim()).filter(Boolean);
    const carpeta = str(o.carpeta);
    if (carpeta) {
      // whole folder: only channels and groups (never private chats or bots)
      const src = await connectReadOnly();
      try {
        tg.upsertChats(await src.dialogs());
        const inFolder = await folderChatIds(src, carpeta);
        const known = new Map(tg.chats().map((r) => [r.chat_id, r]));
        ids.push(...[...inFolder].filter((id) => ['channel', 'group'].includes(known.get(id)?.type ?? '')));
      } finally {
        await src.close();
      }
      if (!ids.length) throw new Error(`la carpeta "${carpeta}" no tiene canales ni grupos`);
    }
    if (!ids.length) throw new Error(`uso: qb telegram ${sub} <id|@usuario> [<id>…]  ·  qb telegram ${sub} --carpeta "<nombre>"`);
    const missing = ids.filter((id) => !tg.setEnabled(id, sub === 'enable'));
    const done = ids.filter((id) => !missing.includes(id));
    if (done.length) {
      const titles = new Map(tg.chats().map((r) => [r.chat_id, r.title ?? r.chat_id]));
      print([`✓ ${sub === 'enable' ? 'Monitoreando' : 'Sin monitorear'} ${done.length} chat(s) (cambio local):`, ...done.map((id) => `  ${id}  ${titles.get(id) ?? ''}`)]);
    }
    if (missing.length) throw new Error(`no están en tus chats conocidos: ${missing.join(', ')} — corre \`qb telegram chats\` primero (usa el id numérico)`);
    return;
  }

  if (sub === 'patterns') {
    if (args[1] === 'approve' || args[1] === 'reject') {
      if (!tg.setPatternStatus(Number(args[2]), args[1] === 'approve' ? 'validated' : 'rejected')) throw new Error(`patrón ${args[2]} no existe`);
      print(`✓ patrón ${args[2]} ${args[1] === 'approve' ? 'validado' : 'rechazado'}`);
      return;
    }
    const rows = tg.patterns({ chatId: str(o.chat) });
    if (!rows.length) return print('Aún no hay patrones detectados (se registran al interpretar picks).');
    const titles = new Map(tg.chats().map((r) => [r.chat_id, r.title ?? r.chat_id]));
    print(table(rows.map((r) => [r.id, r.status, (titles.get(r.chat_id) ?? r.chat_id).slice(0, 24), r.kind, r.count, r.signature.slice(0, 70)]), ['id', 'estado', 'canal', 'tipo', 'visto', 'firma']));
    print(c.dim('\nqb telegram patterns approve <id> · reject <id>   (solo los validados influyen en la clasificación)'));
    return;
  }

  if (sub === 'test') return testCommand(o, tg);
  if (sub === 'simulate') return simulateCommand(o);
  if (sub === 'reenviar' || sub === 'replay') return replayCommand(o, args.slice(1));
  throw new Error('uso: qb telegram login | chats | folders | enable | disable | test | simulate | patterns | safety');
}

/**
 * Prueba de punta a punta con el proceso real (`qb run`): mete `--text` por el mismo camino que un mensaje de
 * canal (clasifica, interpreta, decide, arma) — tarjeta y botones reales en Telegram, 2FA real, clic real si
 * `QB_ALLOW_PLACEMENT=1`. El canal queda fijo en "Prueba manual (CLI)" (o `--channel`) para no mezclarse con
 * las estadísticas de canales reales. No hace nada por sí sola si `qb run` no está corriendo.
 */
async function simulateCommand(o: Opts): Promise<void> {
  const text = str(o.text);
  if (!text) throw new Error('uso: qb telegram simulate --text "…" [--channel "Nombre"]');
  const cfg = loadConfig();
  const res = await fetch(`http://${cfg.http.host}:${cfg.http.port}/v2/telegram/simulate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cfg.http.token ? { authorization: `Bearer ${cfg.http.token}` } : {}) },
    body: JSON.stringify({ text, channel: str(o.channel) }),
    signal: AbortSignal.timeout(60_000),
  }).catch((e: unknown) => { throw new Error(`no respondió el servicio en ${cfg.http.host}:${cfg.http.port} (¿está \`qb run\` corriendo? ¿no es \`qb serve\`?) — ${e instanceof Error ? e.message : e}`); });
  const body = await res.json() as { status?: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  print(`✓ metido en el flujo real: ${body.status}. Revisa Telegram — ahí sale la tarjeta de verdad.`);
}

/** `qb telegram reenviar [--horas N]`: el servicio relee de Telegram los mensajes de hoy y los manda al bot como práctica. */
async function replayCommand(o: Opts, ids: string[] = []): Promise<void> {
  const cfg = loadConfig();
  const hours = Number(str(o.horas) ?? str(o.hours) ?? 0) || undefined;
  const res = await fetch(`http://${cfg.http.host}:${cfg.http.port}/v2/telegram/replay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cfg.http.token ? { authorization: `Bearer ${cfg.http.token}` } : {}) },
    body: JSON.stringify({ ...(hours ? { hours } : {}), ...(ids.length ? { ids } : {}) }),
    signal: AbortSignal.timeout(30_000),
  }).catch((e: unknown) => { throw new Error(`no respondió el servicio en ${cfg.http.host}:${cfg.http.port} (¿está \`qb run\` corriendo?) — ${e instanceof Error ? e.message : e}`); });
  const body = await res.json() as { since?: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  print(`✓ reenviando al bot los mensajes desde ${body.since}. Llegan en orden, uno por uno.`);
}

async function folderChatIds(src: GramjsSource, name: string): Promise<Set<string>> {
  const folders = await src.folders();
  const f = findFolder(folders, name);
  if (!f) throw new Error(`no encontré la carpeta "${name}". Tus carpetas: ${folders.map((x) => `"${x.title}"`).join(', ') || '(ninguna)'}`);
  return new Set((f as FolderRule & { chatIds: string[] }).chatIds);
}

async function testCommand(o: Opts, tg: TelegramStore): Promise<void> {
  const app = loadAppConfig();
  const stores = openStores();
  // el proveedor de .env (Gemini gratis, NVIDIA, Qwen o Claude), con su medidor de tokens
  const liveInterpreter = () => buildLlm(app.llm, openStores().llmUsage, (m) => print(c.yellow(m))).interpreter;
  let source: MessageSource;
  let messages: TgMessage[] = [];
  let interpreter: Interpreter | undefined;
  const fixtures = str(o.fixtures);
  if (fixtures) {
    const fx = new FixtureSource(path.resolve(fixtures));
    source = fx;
    const rec = new Map<string, unknown>();
    for (const f of fx.all()) {
      messages.push(...f.messages);
      for (const [k, v] of Object.entries(f.fixture.extractions ?? {})) rec.set(k, v);
    }
    interpreter = o['no-llm'] ? undefined : o.llm ? liveInterpreter() : new RecordedInterpreter(rec);
  } else {
    const chat = str(o.chat);
    const src = await connectReadOnly();
    source = src;
    tg.upsertChats(await src.dialogs());
    const chats = chat ? [tg.chat(chat)].filter(Boolean) : tg.chats({ enabled: true });
    if (!chats.length) throw new Error(chat ? `chat "${chat}" no encontrado (qb telegram chats)` : 'no hay chats monitoreados: --chat <id> o qb telegram enable <id>');
    for (const ch of chats) messages.push(...(await src.history(ch!.chat_id, { limit: num(o.limit, 50), since: sinceArg(str(o.since) ?? '24h') })));
    interpreter = o['no-llm'] ? undefined : liveInterpreter();
  }
  const vision = new VisionOcr();
  const ocr: OcrEngine = vision.available ? vision : new NoOcr();
  let engine: PlaydoitEngine | undefined;
  if (interpreter && !o['no-resolve']) {
    // a plain engine: no recorder, no JSONL metrics — practice never shows up in the real bet log
    engine = new PlaydoitEngine(loadConfig(), { logger: createLogger({ level: 'warn', dir: null }), metrics: new MetricsSink(null) });
    await engine.start({ browser: !!o.slip, index: true });
  }
  print(c.dim(`${messages.length} mensajes · OCR ${ocr.available ? 'Vision (local)' : 'no disponible'} · intérprete ${interpreter instanceof RecordedInterpreter ? 'grabado (fixtures)' : interpreter ? app.llm.provider : 'desactivado'} · Playdoit ${engine ? (o.slip ? 'cupón real (sin colocar)' : 'resolución sin cupón') : 'no'}`));
  const report = await runDryRun({ source, messages, ocr, normalizer: stores.normalizer, interpreter, engine, slip: !!o.slip, onRow: (r) => printRow(r) });
  printSummary(report);
  if (str(o['save-fixtures'])) saveFixtures(report, source, path.resolve(str(o['save-fixtures'])!));
  ocr.close();
  await engine?.stop();
  await source.close();
}

function printRow(r: DryRunRow): void {
  const ctx = r.unit.context;
  const title = `${ctx.chatTitle ?? ctx.chatId} · #${ctx.primaryId} · ${localTime(r.unit.receivedAt)}`;
  const out = [c.bold(`\n━━ ${title} ━━`), c.cyan('MESSAGE')];
  for (const m of ctx.messages) {
    const t = r.traces.find((x) => x.message.messageId === m.message.messageId);
    const img = m.cls.features.photo ? `[imagen${t?.triage ? ` · triaje ${t.triage.verdict}${t.triage.odds.length ? ` · cuotas ${t.triage.odds.join(' ')}` : ''}` : ''}] ` : '';
    out.push(`  ${m.role === 'primary' ? '▶' : ' '} #${m.message.messageId} ${img}${(m.message.text || '').replace(/\s+/g, ' ').slice(0, 110)}`);
  }
  out.push(c.cyan('CLASSIFICATION'), `  ${ctx.messages.map((m) => `#${m.message.messageId} ${m.cls.label}`).join(' · ')}`);
  if (r.extraction) out.push(c.cyan('EXTRACTED BET'), `  ${r.extraction.is_bet ? `${r.extraction.separate_singles ? 'VARIAS SENCILLAS' : r.extraction.bet_type.toUpperCase()} · ${r.extraction.legs.length} selección(es) · confianza ${(r.extraction.overall_confidence * 100).toFixed(0)}%${r.extraction.stake_raw ? ` · ${r.extraction.stake_raw}` : ''}` : 'no es una apuesta'}`);
  for (const b of r.bets) {
    const ib = b.interpreted;
    out.push(c.cyan('NORMALIZED BET'), `  ${ib.status}${ib.bet ? ` · ${ib.bet.type.toUpperCase()}` : ''}`);
    ib.bet?.legs.forEach((l, i) => out.push(`  ${i + 1}. ${l.sport} · ${legLabel(l)}  ${c.dim(`[${l.normalization?.source ?? '?'}]`)}`));
    for (const why of ib.reasons.slice(0, 4)) out.push(c.yellow(`  ⚠ ${why}`));
    const res = b.result;
    if (res) {
      out.push(c.cyan('PLAYDOIT'));
      res.legs.forEach((lg, i) => {
        const rs = lg.resolved;
        if (rs) out.push(`  ✓ ${i + 1}. ${rs.event.name} — ${rs.market.name.replace(/\s+/g, ' ')}: ${rs.selection.name} @ ${am(rs.selection.priceDecimal)}${rs.tip ? c.dim(` · tip ${rs.tip.priceDecimal} (${rs.tip.deltaPct >= 0 ? '+' : ''}${rs.tip.deltaPct}%)`) : ''}`);
        else out.push(c.yellow(`  ✗ ${i + 1}. ${lg.status}: ${lg.error?.message ?? ''}`));
        if (lg.availability) out.push(c.dim(`     disponible: ${lg.availability.available.slice(0, 6).map((a) => `${a.label} @ ${a.priceDecimal.toFixed(2)}`).join(' · ')}`));
      });
      if (res.combined) out.push(`  momio combinado ${am(res.combined.priceDecimal)}${res.combined.tipDecimal ? ` · tip ${res.combined.tipDecimal}` : ''}`);
      const status = res.status === 'READY' ? c.green(res.betslip ? 'READY — EN EL CUPÓN (vaciado al terminar)' : 'READY FOR BET SLIP') : c.yellow(res.status);
      out.push(`${c.cyan('RESULT')}  ${status}`, `${c.cyan('REAL BET')}  NOT EXECUTED`);
    }
  }
  if (r.error) out.push(c.red(`✗ ${r.error}`));
  out.push(c.dim(`TIMES ms  ${Object.entries(r.timings).filter(([k]) => ['classify', 'download', 'ocr', 'context', 'extract', 'normalize', 'resolveEvent', 'resolveMarket', 'snapshot', 'engine'].some((x) => k.startsWith(x))).map(([k, v]) => `${k} ${v}`).join(' · ')}`));
  print(out);
}

const p50 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN);

function printSummary(r: DryRunReport): void {
  const statuses: Record<string, number> = {};
  for (const row of r.rows) for (const b of row.bets) { const k = b.result?.status ?? b.interpreted.status; statuses[k] = (statuses[k] ?? 0) + 1; }
  print([c.bold('\n══ Resumen ══'), `Mensajes ${r.messages} · ${Object.entries(r.labels).map(([k, v]) => `${k} ${v}`).join(' · ')}`, `Imágenes descargadas ${r.imagesDownloaded} · omitidas sin descargar ${r.imagesSkipped}`, `Contextos de apuesta ${r.rows.length} · ${Object.entries(statuses).map(([k, v]) => `${k} ${v}`).join(' · ')}`]);
  const groups: Array<[string, DryRunRow[]]> = [
    ['texto', r.rows.filter((x) => x.kind.media === 'text')], ['imagen', r.rows.filter((x) => x.kind.media === 'image')],
    ['single', r.rows.filter((x) => x.kind.bet === 'single')], ['parlay', r.rows.filter((x) => x.kind.bet === 'parlay')],
  ];
  const stages = ['classify', 'download', 'ocr', 'context', 'extract', 'normalize', 'engine'];
  print(table(groups.filter(([, rows]) => rows.length).map(([k, rows]) => [k, rows.length, ...stages.map((s) => { const v = p50(rows.map((x) => x.timings[s]).filter((x): x is number => typeof x === 'number')); return Number.isNaN(v) ? '—' : Math.round(v * 10) / 10; })]), ['tipo', 'n', ...stages.map((s) => `${s} p50`)]));
}

/** Save practiced contexts as fixtures (messages + images + recorded extraction) — local folder, not the repo. */
function saveFixtures(r: DryRunReport, source: MessageSource, dir: string): void {
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  let n = 0;
  for (const row of r.rows) {
    const ctx = row.unit.context;
    const slug = (ctx.chatTitle ?? ctx.chatId).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 30) || ctx.chatId;
    fs.mkdirSync(path.join(dir, slug), { recursive: true });
    const messages = ctx.messages.map((m, i) => {
      const photo = m.cls.features.photo ? `../images/${ctx.chatId}_${m.message.messageId}.jpg` : undefined;
      if (photo) {
        const img = row.unit.images[Math.min(i, row.unit.images.length - 1)];
        if (img) fs.writeFileSync(path.join(dir, 'images', `${ctx.chatId}_${m.message.messageId}.jpg`), img.data);
      }
      return { id: m.message.messageId, date: m.message.date, text: m.message.text, ...(photo ? { photo } : {}) };
    });
    const file = { name: `${ctx.chatTitle} #${ctx.primaryId}`, chat: { id: ctx.chatId, title: ctx.chatTitle ?? ctx.chatId }, messages, extractions: row.extraction ? { [String(ctx.primaryId)]: row.extraction } : {}, expect: { labels: Object.fromEntries(ctx.messages.map((m) => [String(m.message.messageId), m.cls.label])), contexts: [{ messages: ctx.messages.map((m) => m.message.messageId), status: row.bets[0]?.interpreted.status }] } };
    fs.writeFileSync(path.join(dir, slug, `${ctx.primaryId}.json`), JSON.stringify(file, null, 1));
    n++;
  }
  void source;
  print(c.dim(`${n} fixtures guardados en ${dir} (revisa y copia los útiles a tests/fixtures/telegram/)`));
}
