/**
 * Builds the whole system in ONE process: storage, normalization, odds memory, engine, and — when
 * configured — Telegram listener, interpreter, notifier, orchestrator and the local HTTP service.
 * One process means the orchestrator calls the engine in memory and everything shares the warm
 * index, the details cache and the odds memory.
 */
import http from 'node:http';
import { BooksAdapter } from '../approve/adapter.js';
import { TicketFlow } from '../approve/flow.js';
import { activeBookIds } from '../books/registry.js';
import type { BookEngine, BookId } from '../books/types.js';
import { IvibetEngine } from '../books/ivibet/engine.js';
import { registerTeamAliases } from '../catalog/aliases.js';
import { loadAppConfig, type AppConfig } from '../config/app-config.js';
import { loadConfig, type EngineConfig } from '../config/config.js';
import { PlaydoitEngine } from '../engine/engine.js';
import { ClaudeInterpreter, type Interpreter } from '../interpret/interpreter.js';
import { marketSeed } from '../markets/dictionary.js';
import { MarketNormalizer } from '../markets/normalizer.js';
import { OddsMemory } from '../memory/odds-memory.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { BotApiNotifier } from '../notify/bot-api.js';
import { ConsoleNotifier, type Notifier } from '../notify/notifier.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { Staking } from '../risk/staking.js';
import { startHttpServer } from '../service/http-server.js';
import { AliasStore } from '../store/aliases.js';
import { BetStore } from '../store/bets.js';
import { Store } from '../store/db.js';
import { EventStore } from '../store/events.js';
import { TelegramStore } from '../store/telegram.js';
import { TicketStore } from '../store/tickets.js';
import { readSession } from '../telegram/listener.js';
import { DEFAULT_PIPELINE, TelegramPipeline } from '../telegram/pipeline.js';
import { GramjsSource } from '../telegram/source.js';
import { NoOcr, VisionOcr, type OcrEngine } from '../ocr/vision.js';
import { Orchestrator } from './orchestrator.js';

export interface SystemOptions {
  engine?: boolean;
  browser?: boolean;
  index?: boolean;
  telegram?: boolean;
  http?: boolean;
  log?: Logger;
  engineConfig?: Partial<EngineConfig>;
}

/** Storage-only pieces (CLI queries need nothing else). */
export function openStores(app: AppConfig = loadAppConfig()) {
  process.env.QB_TIMEZONE ??= app.timeZone;
  const store = new Store(app.dbPath);
  const aliases = new AliasStore(store);
  aliases.seed(marketSeed());
  registerTeamAliases(aliases.validated('team').map((r) => ({ phrase: r.phrase_norm, target: String((r.target as { name?: string }).name ?? '') })).filter((x) => x.target));
  const events = new EventStore(store);
  return { app, store, aliases, events, bets: new BetStore(store), memory: new OddsMemory(store, events, { historySampleMs: app.oddsHistorySampleMs }), staking: new Staking(store, app.risk), normalizer: new MarketNormalizer(aliases) };
}

export type Stores = ReturnType<typeof openStores>;

export interface System extends Stores {
  cfg: EngineConfig;
  log: Logger;
  engine?: PlaydoitEngine;
  interpreter?: Interpreter;
  notifier: Notifier;
  telegram?: GramjsSource;
  pipeline?: TelegramPipeline;
  orchestrator?: Orchestrator;
  server?: http.Server;
  statusLines(): Promise<string[]>;
  stop(): Promise<void>;
}

export async function buildSystem(opts: SystemOptions = {}): Promise<System> {
  const stores = openStores();
  const { app, bets, memory } = stores;
  const cfg = loadConfig(process.env, opts.engineConfig ?? {});
  const log = opts.log ?? createLogger({ level: cfg.logLevel, dir: cfg.logDir });

  let engine: PlaydoitEngine | undefined;
  if (opts.engine !== false) {
    engine = new PlaydoitEngine(cfg, {
      logger: log,
      observer: { list: (p, s) => memory.observeList(p, s), details: (d) => memory.observeDetails(d) },
      lastKnown: memory.lastKnown,
    });
    // every prepared bet is recorded, whatever the entry point (Telegram, HTTP, CLI)
    engine.events.on('result', (r: BetResult, bet?: Bet) => {
      if (!bet) return;
      try { bets.recordResult(bet, r); } catch (e) { log.warn(`recording ${r.requestId} failed: ${e}`); }
    });
    engine.events.on('slip', (e: { type: string; requestId: string; reason?: string }) => {
      if (e.type === 'released' && e.reason) bets.log(e.requestId, `slip:${e.reason}`, {});
    });
  }

  let interpreter: Interpreter | undefined;
  if (opts.telegram) {
    try { interpreter = new ClaudeInterpreter(app.llm); } catch (e) { log.warn(`interpreter disabled: ${e instanceof Error ? e.message : e}`); }
  }

  let telegram: GramjsSource | undefined;
  let pipeline: TelegramPipeline | undefined;
  let orchestrator: Orchestrator | undefined;
  let ocr: OcrEngine | undefined;
  // admin notifications ONLY through a bot (a separate identity): the user account never writes
  let notifier: Notifier = new ConsoleNotifier((s) => log.info(s.replace(/\n/g, ' | ')));
  const tgStore = new TelegramStore(stores.store);
  if (opts.telegram) {
    if (!app.telegram.apiId || !app.telegram.apiHash) throw new Error('TG_API_ID / TG_API_HASH not configured');
    const session = readSession(app.telegram.sessionFile);
    if (!session) throw new Error(`no Telegram session in ${app.telegram.sessionFile} — run \`qb telegram login\``);
    telegram = new GramjsSource(session, app.telegram.apiId, app.telegram.apiHash, log);
    ocr = new VisionOcr();
    if (!ocr.available) { ocr = new NoOcr(); log.warn('[telegram] local OCR not available: image triage uses caption/context only'); }
    if (app.telegram.botToken) notifier = new BotApiNotifier(app.telegram.botToken, app.telegram.adminChatId, log);
    else log.warn('[telegram] TG_BOT_TOKEN not set: notifications only on the console (the user account never sends messages)');
  }

  const statusLines = async (): Promise<string[]> => {
    const h = engine ? await engine.health() : undefined;
    const page = h?.page as { ready?: boolean; loggedIn?: boolean; blocked?: boolean; error?: string } | null | undefined;
    const out = [
      `Motor: ${engine ? (h?.started ? 'activo' : 'detenido') : 'no iniciado'} · índice ${h?.index.events ?? 0} eventos · cola ${h?.queue ?? 0}`,
      `Navegador: ${page ? (page.error ? `error (${page.error})` : `${page.ready ? 'listo' : 'no listo'} · sesión ${page.loggedIn === true ? 'iniciada' : page.loggedIn === false ? 'NO iniciada' : '?'}${page.blocked ? ' · BLOQUEADO' : ''}`) : 'no iniciado'}`,
      `Cupón: ${h?.held ? `retenido por ${h.held.requestId} hasta ${h.held.until.slice(11, 19)}` : 'libre'} · colocación ${cfg.blockPlacement ? 'BLOQUEADA en la ventana del motor (QB_BLOCK_PLACEMENT=1)' : 'manual permitida'}`,
    ];
    if (opts.telegram) {
      const refused = Object.values(telegram?.guard.refused ?? {}).reduce((x, y) => x + y, 0);
      out.push(`Telegram: ${telegram?.client.connected ? 'conectado (solo lectura)' : 'desconectado'} · ${tgStore.chats({ enabled: true }).length} canales · ${pipeline?.stats.messages ?? 0} mensajes · avisos por ${notifier.kind} · intérprete ${interpreter ? app.llm.model : 'NO configurado'}${refused ? ` · ⛔ ${refused} escrituras bloqueadas` : ''}`);
    }
    return out;
  };

  // Remote confirmation tickets (Fase 2, 2026-10-01) — books beyond Playdoit (QB_BOOKS=playdoit,ivibet)
  // compare in dryRun only; Fase 3 (the real click) stays unimplemented per book until its exact
  // placement endpoint is identified, see docs/casas-de-apuestas.md §1.1.1 and PROGRESO.md.
  const tickets = new TicketStore(stores.store);
  let ticketFlow: TicketFlow | undefined;
  if (engine) {
    const books = new Map<BookId, BookEngine>();
    for (const id of activeBookIds()) {
      if (id === 'playdoit') books.set('playdoit', engine);
      else if (id === 'ivibet') books.set('ivibet', new IvibetEngine({}, log));
    }
    const adapter = new BooksAdapter(books);
    ticketFlow = new TicketFlow({ tickets, resolver: adapter, executor: adapter, staking: stores.staking, notifier, log });
  }

  if (engine && telegram && ocr) {
    const o = (orchestrator = new Orchestrator({ engine, bets, normalizer: stores.normalizer, staking: stores.staking, notifier, interpreter, cfg: app, log, status: statusLines, ticketFlow, tickets }));
    const p: TelegramPipeline = (pipeline = new TelegramPipeline(telegram, tgStore, ocr, async (u) => {
      // every revision of a context (new fragments) re-interprets the SAME bet
      const betId = Orchestrator.betId({ channelId: u.channelId, messageIds: [u.context.primaryId] });
      const status = await o.handleUnit({ ...u, betId });
      if (status === 'OK' || status === 'REVIEW') { tgStore.markBet(u.channelId); p.learnPattern(u.context); }
    }, { ...DEFAULT_PIPELINE, albumDebounceMs: app.telegram.albumDebounceMs }, log));
  }

  const tasks: Promise<unknown>[] = [];
  if (engine) tasks.push(engine.start({ browser: opts.browser !== false, index: opts.index !== false }));
  if (telegram && pipeline) tasks.push(startTelegram(telegram, pipeline, tgStore, app, log));
  await Promise.all(tasks);
  await notifier.start().catch((e) => log.warn(`notifier not started: ${e instanceof Error ? e.message : e}`));

  let ticketSweep: ReturnType<typeof setInterval> | undefined;
  if (ticketFlow) {
    const flow = ticketFlow;
    await flow.sweepExpired().catch((e) => log.warn(`ticket sweep (boot) failed: ${e}`)); // tickets that expired while the process was down
    ticketSweep = setInterval(() => void flow.sweepExpired().catch((e) => log.warn(`ticket sweep failed: ${e}`)), 30_000);
    ticketSweep.unref();
  }

  let server: http.Server | undefined;
  if (engine && opts.http !== false) {
    server = await startHttpServer(engine, {
      ...cfg.http,
      prepare: (body, o) => (orchestrator && (body as { version?: number })?.version === 2 ? prepareViaOrchestrator(orchestrator, engine!, body, o.hold) : engine!.prepareBet(body, o)),
      status: async () => ({ lines: await statusLines(), day: bets.day() }),
    });
    log.info(`HTTP on http://${cfg.http.host}:${cfg.http.port}  (POST /v2/bets/prepare · /v1/bets/prepare · GET /v1/health)`);
  }
  if (opts.telegram) await notifier.send('🟢 <b>QuantumBet</b> conectado y monitoreando. /ayuda').catch(() => undefined);

  return {
    ...stores, cfg, log, engine, interpreter, notifier, telegram, pipeline, orchestrator, server, statusLines,
    async stop() {
      if (ticketSweep) clearInterval(ticketSweep);
      server?.close();
      await notifier.stop().catch(() => undefined);
      await pipeline?.drain().catch(() => undefined);
      await telegram?.close();
      ocr?.close();
      await engine?.stop();
      memory.drain();
      stores.store.close();
    },
  };
}

/** API bets through the orchestrator get the same notifications as Telegram tips. */
async function prepareViaOrchestrator(o: Orchestrator, engine: PlaydoitEngine, body: unknown, hold: boolean): Promise<BetResult> {
  const { parseAnyBet } = await import('../model/bet.js');
  try {
    const bet = parseAnyBet(body);
    return hold ? await o.prepare(bet) : await engine.prepareBet(bet);
  } catch {
    return engine.prepareBet(body, { hold });
  }
}

/**
 * Connect read-only, refresh the chat list (local), catch up each monitored chat INCREMENTALLY from
 * the last processed message id, then subscribe to server-pushed updates.
 */
async function startTelegram(tg: GramjsSource, pipeline: TelegramPipeline, store: TelegramStore, app: AppConfig, log: Logger): Promise<void> {
  await tg.connect();
  log.info(`[telegram] connected (read-only) as ${await tg.me()}`);
  store.upsertChats(await tg.dialogs());
  for (const c of app.telegram.channels) if (!store.setEnabled(c, true)) log.warn(`[telegram] TG_CHANNELS entry "${c}" is not one of your chats (chats are never joined automatically)`);
  const chats = store.chats({ enabled: true });
  if (!chats.length) log.warn('[telegram] no monitored chats: `qb telegram chats` then `qb telegram enable <id>`');
  for (const c of chats) {
    const last = store.lastMessageId(c.chat_id);
    // first run: only the latest few (context cache); afterwards: only what is newer than the last one
    const msgs = await tg.history(c.chat_id, { limit: last ? 100 : 20, minId: last }).catch((e) => { log.warn(`[telegram] history of ${c.title} failed: ${e}`); return []; });
    for (const m of msgs) await pipeline.push(m);
    log.info(`[telegram] watching "${c.title}" (${c.chat_id}) · caught up ${msgs.length} messages`);
  }
  await tg.subscribe(chats.map((c) => c.chat_id), (m, edited) => void pipeline.push(m, edited));
}
