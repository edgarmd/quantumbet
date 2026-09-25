/**
 * Builds the whole system in ONE process: storage, normalization, odds memory, engine, and — when
 * configured — Telegram listener, interpreter, notifier, orchestrator and the local HTTP service.
 * One process means the orchestrator calls the engine in memory and everything shares the warm
 * index, the details cache and the odds memory.
 */
import http from 'node:http';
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
import { SavedMessagesNotifier } from '../notify/saved-messages.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { Staking } from '../risk/staking.js';
import { startHttpServer } from '../service/http-server.js';
import { AliasStore } from '../store/aliases.js';
import { BetStore } from '../store/bets.js';
import { Store } from '../store/db.js';
import { EventStore } from '../store/events.js';
import { MessageStore } from '../store/messages.js';
import { TelegramListener } from '../telegram/listener.js';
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
  listener?: TelegramListener;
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

  let listener: TelegramListener | undefined;
  let orchestrator: Orchestrator | undefined;
  let notifier: Notifier = new ConsoleNotifier((s) => log.info(s.replace(/\n/g, ' | ')));
  const unitQueue: Array<Parameters<Orchestrator['handleUnit']>[0]> = [];
  if (opts.telegram) {
    listener = new TelegramListener(app.telegram, app.imagesDir, new MessageStore(stores.store), (u) => {
      if (orchestrator) void orchestrator.handleUnit(u);
      else unitQueue.push(u);
    }, log);
    notifier = app.telegram.botToken ? new BotApiNotifier(app.telegram.botToken, app.telegram.adminChatId, log) : new SavedMessagesNotifier(listener.client, app.telegram.adminChat);
  }

  const statusLines = async (): Promise<string[]> => {
    const h = engine ? await engine.health() : undefined;
    const page = h?.page as { ready?: boolean; loggedIn?: boolean; blocked?: boolean; error?: string } | null | undefined;
    const out = [
      `Motor: ${engine ? (h?.started ? 'activo' : 'detenido') : 'no iniciado'} · índice ${h?.index.events ?? 0} eventos · cola ${h?.queue ?? 0}`,
      `Navegador: ${page ? (page.error ? `error (${page.error})` : `${page.ready ? 'listo' : 'no listo'} · sesión ${page.loggedIn === true ? 'iniciada' : page.loggedIn === false ? 'NO iniciada' : '?'}${page.blocked ? ' · BLOQUEADO' : ''}`) : 'no iniciado'}`,
      `Cupón: ${h?.held ? `retenido por ${h.held.requestId} hasta ${h.held.until.slice(11, 19)}` : 'libre'} · colocación ${cfg.blockPlacement ? 'BLOQUEADA en la ventana del motor (QB_BLOCK_PLACEMENT=1)' : 'manual permitida'}`,
    ];
    if (opts.telegram) out.push(`Telegram: ${listener?.isConnected ? 'conectado' : 'desconectado'}${listener?.lastMessageAt ? ` · último mensaje ${listener.lastMessageAt.slice(11, 19)}` : ''} · avisos por ${notifier.kind} · intérprete ${interpreter ? app.llm.model : 'NO configurado'}`);
    return out;
  };

  if (engine && opts.telegram) {
    orchestrator = new Orchestrator({ engine, bets, normalizer: stores.normalizer, staking: stores.staking, notifier, interpreter, cfg: app, log, status: statusLines });
  }

  const tasks: Promise<unknown>[] = [];
  if (engine) tasks.push(engine.start({ browser: opts.browser !== false, index: opts.index !== false }));
  if (listener) tasks.push(listener.start());
  await Promise.all(tasks);
  await notifier.start().catch((e) => log.warn(`notifier not started: ${e instanceof Error ? e.message : e}`));
  for (const u of unitQueue.splice(0)) void orchestrator?.handleUnit(u);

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
    ...stores, cfg, log, engine, interpreter, notifier, listener, orchestrator, server, statusLines,
    async stop() {
      server?.close();
      await notifier.stop().catch(() => undefined);
      await listener?.stop();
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
