/**
 * Builds the whole system in ONE process: storage, normalization, odds memory, engine, and — when
 * configured — Telegram listener, interpreter, notifier, orchestrator and the local HTTP service.
 * One process means the orchestrator calls the engine in memory and everything shares the warm
 * index, the details cache and the odds memory.
 */
import http from 'node:http';
import { BooksAdapter } from '../approve/adapter.js';
import { TicketFlow } from '../approve/flow.js';
import { SPORT_IDS } from '../altenar/enums.js';
import { DayPlanReader } from '../config/day-plan.js';
import { channelRecords, recordLines, suggestStake, type ChannelRecord } from '../risk/channel-stakes.js';
import { listPicks, parseVerdict, pickLine, verifyPicks } from '../verify/pick-ledger.js';
import { openSofaScore } from '../verify/sofascore-reader.js';
import type { BookEngine, BookId } from '../books/types.js';
import { IvibetEngine } from '../books/ivibet/engine.js';
import { BetwayEngine } from '../books/betway/engine.js';
import { BetwaySlip } from '../books/betway/slip.js';
import { NovibetEngine } from '../books/novibet/engine.js';
import { FeedbackStore } from './feedback.js';
import { NovibetSlip } from '../books/novibet/slip.js';
import { NovibetBuilderPricer } from '../books/novibet/pricer.js';
import { OneXBetEngine } from '../books/onexbet/engine.js';
import { registerTeamAliases } from '../catalog/aliases.js';
import { loadAppConfig, type AppConfig } from '../config/app-config.js';
import { loadConfig, type EngineConfig } from '../config/config.js';
import { PlaydoitEngine } from '../engine/engine.js';
import { buildLlm, llmConfigured, type LlmWiring } from '../interpret/factory.js';
import type { Interpreter } from '../interpret/interpreter.js';
import { marketSeed } from '../markets/dictionary.js';
import { MarketNormalizer } from '../markets/normalizer.js';
import { OddsMemory } from '../memory/odds-memory.js';
import type { Bet } from '../model/bet.js';
import type { BetResult } from '../model/result.js';
import { BotApiNotifier } from '../notify/bot-api.js';
import { hostLabel, underLaunchd } from '../service/leader.js';
import { ConsoleNotifier, escapeHtml, type Notifier } from '../notify/notifier.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { Staking } from '../risk/staking.js';
import { startHttpServer } from '../service/http-server.js';
import { prepareTicketHttp } from '../service/ticket-route.js';
import type { PlaydoitHandle } from '../cli/ticket-resolve.js';
import { AliasStore } from '../store/aliases.js';
import { BetStore } from '../store/bets.js';
import { Store } from '../store/db.js';
import { LlmUsageStore } from '../store/llm-usage.js';
import { EventStore } from '../store/events.js';
import { TelegramStore } from '../store/telegram.js';
import { TicketStore } from '../store/tickets.js';
import { readSession } from '../telegram/listener.js';
import { DEFAULT_PIPELINE, TelegramPipeline, type PipelineUnit } from '../telegram/pipeline.js';
import { findFolder, folderSyncPlan } from '../telegram/folders.js';
import { TelegramPoller } from '../telegram/poller.js';
import { localTime } from '../store/db.js';
import { PickDecision } from './decision.js';
import { ResultVerifier } from '../verify/results.js';
import { loadTotpSecret } from './totp-store.js';
import { IvibetSlip } from '../books/ivibet/slip.js';
import { formatUptime, heartbeatHeader, plainCause, Watchdog, type HealthIssue, type WatchProbe } from './watchdog.js';
import { writePulse } from '../service/guard.js';
import { GramjsSource } from '../telegram/source.js';
import { photosOf, type TgMessage } from '../telegram/model.js';
import type { TipImage } from '../interpret/interpreter.js';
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
  return { app, store, aliases, events, llmUsage: new LlmUsageStore(store, app.timeZone), bets: new BetStore(store), memory: new OddsMemory(store, events, { historySampleMs: app.oddsHistorySampleMs }), staking: new Staking(store, app.risk), normalizer: new MarketNormalizer(aliases) };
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

/**
 * Vigila la sesión de cada casa: al pasar de iniciada (o desconocida al arrancar) a NO iniciada avisa una vez; al volver,
 * avisa que ya quedó. `undefined` = no se sabe (ventana cerrada): no cambia nada. Pure-ish (tests/unit/keep-login.test.ts).
 */
export function watchLogins(checks: Partial<Record<'playdoit' | 'novibet', () => Promise<boolean | undefined>>>, say: (t: string) => Promise<void>, log: Logger) {
  const last = new Map<string, boolean>();
  const name = { playdoit: 'Playdoit', novibet: 'Novibet' } as const;
  return async (): Promise<void> => {
    for (const [book, check] of Object.entries(checks) as Array<['playdoit' | 'novibet', () => Promise<boolean | undefined>]>) {
      const now = await check().catch(() => undefined);
      if (now === undefined) continue;
      const before = last.get(book);
      last.set(book, now);
      if (now === before) continue;
      if (!now) {
        log.warn(`[login] ${name[book]}: sesión NO iniciada`);
        await say(`⚠️ <b>${name[book]}: no hay sesión iniciada</b> en su ventana de la Mac. Inicia sesión ahí (una vez; ya se guarda aunque se reinicie) para que el bot pueda apostar cuando no estés.`).catch(() => undefined);
      } else if (before === false) {
        log.info(`[login] ${name[book]}: sesión iniciada`);
        await say(`✅ ${name[book]}: sesión iniciada otra vez.`).catch(() => undefined);
      }
    }
  };
}

/** Lo que se le dice al usuario por cada resultado del clic en Novibet. */
const NOVIBET_OUTCOME: Record<import('../books/novibet/slip.js').NovibetPlaceOutcome['outcome'], string> = {
  accepted: 'apuesta aceptada',
  rejected: 'Novibet la rechazó',
  odds_changed: 'cambió la cuota (no se aceptan cambios solos): vuelve a armarla',
  insufficient: 'saldo insuficiente',
  not_logged_in: 'no hay sesión iniciada en la ventana de Novibet',
  mismatch: 'el cupón no coincide con lo aprobado; no se dio el clic',
  not_held: 'no se dio el clic',
  unknown: '⚠ no pude confirmar si quedó: revisa «Mis apuestas» en Novibet ANTES de reintentar',
};

/** `/practicar`: el mensaje original (texto y fotos) vuelto a leer de Telegram, porque las fotos solo viven en memoria. */
function practiceSourceFor(tg: GramjsSource) {
  return {
    async fetch(chatId: string, messageId: number) {
      const [m] = await tg.messages(chatId, [messageId]);
      if (!m) return undefined;
      const photos: TipImage[] = [];
      for (const p of photosOf(m)) {
        const data = await tg.image(m, p.messageId).catch(() => undefined);
        if (data) photos.push({ data, mediaType: 'image/jpeg' });
      }
      return { text: m.text || undefined, photos };
    },
  };
}

/**
 * `/reenviar`: vuelve a leer de Telegram TODOS los mensajes del día (desde `sinceIso`) de los canales monitoreados y los pasa
 * otra vez por el pipeline completo (álbumes, foto + texto, contexto, OCR, lector) como práctica: cada pick llega al bot con
 * su original, la cotización de las casas, los botones de casa/monto/«🔄 Regenerar» y 👍/👎. Sirve para meter los que aún
 * no empiezan (o siguen en vivo) y para calificar la lectura. Se guardan como `pr-…` (fuera de las estadísticas); el cupón
 * real solo se arma cuando eliges casa y monto. Uno por uno, en orden, para no saturar al lector ni al chat.
 */
function replayFor(tg: GramjsSource, tgStore: TelegramStore, ocr: OcrEngine, orchestrator: () => Orchestrator, isMuted: (chatId: string) => boolean, log: Logger) {
  let running = false;
  /** `only`: ids «tg<chat>-<msg>» (o «pr-…»): se lee el día completo (contexto y álbumes bien armados) pero solo se mandan los picks que tocan esos mensajes. */
  return async (sinceIso: string, say: (t: string) => Promise<void>, only?: string[]): Promise<{ messages: number; picks: number }> => {
    const wanted = only?.length ? new Set(only.map((x) => x.replace(/^pr-/, '').match(/^tg(\d+)-(\d+)/)).filter((m): m is RegExpMatchArray => !!m).flatMap((m) => [`-100${m[1]}:${m[2]}`, `-${m[1]}:${m[2]}`])) : undefined;
    if (running) { await say('Ya estoy reenviando; espera a que termine.'); return { messages: 0, picks: 0 }; }
    running = true;
    try {
      const chats = tgStore.chats({ enabled: true }).map((c) => c.chat_id).filter((id) => !isMuted(id));
      const msgs: TgMessage[] = [];
      for (const [chatId, ids] of tgStore.idsSince(sinceIso, chats)) {
        for (let i = 0; i < ids.length; i += 100) msgs.push(...await tg.messages(chatId, ids.slice(i, i + 100)).catch((e: unknown) => { log.warn(`[replay] ${chatId}: ${e}`); return []; }));
      }
      msgs.sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.messageId - b.messageId);
      // la base real (patrones validados, OCR ya leído) pero sin el filtro de duplicados: son mensajes ya guardados
      const store = Object.assign(Object.create(tgStore) as TelegramStore, { saveMessage: () => true });
      const units: PipelineUnit[] = [];
      const p = new TelegramPipeline(tg, store, ocr, (u) => { units.push(u); }, { ...DEFAULT_PIPELINE, historical: true, albumDebounceMs: 0, context: { ...DEFAULT_PIPELINE.context, settleMs: 0 } }, log);
      for (const m of msgs) await p.push(m);
      await p.drain();
      // un contexto que recibe fragmentos se emite varias veces: solo cuenta su última versión
      const latest = new Map<string, PipelineUnit>();
      for (const u of units) { latest.delete(u.context.id); latest.set(u.context.id, u); }
      const list = [...latest.values()]
        .filter((u) => !wanted || u.context.messages.some((m) => wanted.has(`${m.message.chatId}:${m.message.messageId}`) || (m.message.parts ?? []).some((id) => wanted.has(`${m.message.chatId}:${id}`))))
        .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
      await say(`🔁 <b>Reenvío</b>: ${msgs.length} mensajes leídos otra vez → ${list.length} posibles picks. Te los mando en orden; califica cada uno con 👍 o 👎.`);
      for (const u of list) {
        const betId = `pr-${Orchestrator.betId({ channelId: u.channelId, messageIds: [u.context.primaryId] })}`;
        await orchestrator().handleUnit({ ...u, betId, practice: true, stale: false });
      }
      await say(`✅ Reenvío terminado: ${list.length} picks.`);
      return { messages: msgs.length, picks: list.length };
    } finally {
      running = false;
    }
  };
}

export async function buildSystem(opts: SystemOptions = {}): Promise<System> {
  const stores = openStores();
  const { app, bets, memory } = stores;
  // cuotas de más de 30 días: se borran al arrancar y una vez al día (la base no vuelve a crecer sin límite)
  const pruneOdds = () => { try { const r = memory.prune(30); if (r.history || r.latest) log.info(`[memoria] cuotas viejas borradas: ${r.history} de historial, ${r.latest} últimas (>30 días)`); } catch (e) { log.warn(`[memoria] no pude borrar cuotas viejas: ${e instanceof Error ? e.message : e}`); } };
  setTimeout(pruneOdds, 60_000).unref();
  setInterval(pruneOdds, 24 * 3_600_000).unref();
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
    // la ventana de Playdoit se reabrió sola (o no pudo): avisar, porque sin ella no hay cuotas de Playdoit (notifier: late-bound)
    let reopenFailWarnedAt = 0;
    engine.events.on('browser', (e: { type: string; error?: string; retryInMin?: number }) => {
      let text: string | undefined;
      if (e.type === 'reopened') text = '🔄 <b>Reabrí la ventana de Playdoit</b> (estaba cerrada). Ya vuelvo a leer sus cuotas. Si quieres apostar desde aquí, inicia sesión en esa ventana.';
      else if (e.type === 'reopen_failed' && Date.now() - reopenFailWarnedAt > 3 * 3_600_000) {
        reopenFailWarnedAt = Date.now();
        text = `⚠️ <b>No pude reabrir la ventana de Playdoit</b>: ${escapeHtml(e.error ?? 'error desconocido').slice(0, 160)}. Reintento en ${e.retryInMin ?? '?'} min. Sin esa ventana no hay cuotas de Playdoit.`;
      }
      if (text) void notifier.send(text).catch(() => undefined);
    });
  }

  let interpreter: Interpreter | undefined;
  let llm: LlmWiring | undefined;
  if (opts.telegram) {
    // budget alerts go out through the notifier, which is created below (late-bound on purpose)
    const alert = (m: string) => { log.warn(m); void notifier.send(escapeHtml(m)).catch(() => undefined); };
    try { llm = buildLlm(app.llm, stores.llmUsage, alert); interpreter = llm.interpreter; } catch (e) { log.warn(`interpreter disabled: ${e instanceof Error ? e.message : e}`); }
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

  const startedAt = Date.now();
  let poller: TelegramPoller | undefined;
  let replayDay: ReturnType<typeof replayFor> | undefined;
  let verifier: ResultVerifier | undefined;
  const statusLines = async (): Promise<string[]> => {
    const h = engine ? await engine.health() : undefined;
    const page = h?.page as { ready?: boolean; loggedIn?: boolean; blocked?: boolean; error?: string } | null | undefined;
    const out = [
      `Motor: ${engine ? (h?.started ? 'activo' : 'detenido') : 'no iniciado'} · índice ${h?.index.events ?? 0} eventos · cola ${h?.queue ?? 0}`,
      `Navegador: ${page ? (page.error ? `error (${page.error})` : `${page.ready ? 'listo' : 'no listo'} · sesión ${page.loggedIn === true ? 'iniciada' : page.loggedIn === false ? 'NO iniciada' : '?'}${page.blocked ? ' · BLOQUEADO' : ''}`) : 'no iniciado'}`,
      `Cupón: ${h?.held ? `retenido por ${h.held.requestId} hasta ${h.held.until.slice(11, 19)}` : 'libre'} · colocación ${cfg.blockPlacement ? 'BLOQUEADA en la ventana del motor (QB_BLOCK_PLACEMENT=1)' : 'manual permitida'}`,
    ];
    out.push(`Encendido hace ${formatUptime(Date.now() - startedAt)}`);
    if (opts.telegram) {
      const ps = poller?.stats;
      out.push(`Lectura de canales: cada ${Math.round(app.telegram.pollMs / 1000)} s · ${ps?.lastOkAt ? `última ${localTime(ps.lastOkAt)}` : 'aún sin completar'} · ${ps?.fetched ?? 0} leídos${ps?.errors ? ` · ${ps.errors} errores` : ''}`);
      const refused = Object.values(telegram?.guard.refused ?? {}).reduce((x, y) => x + y, 0);
      out.push(`Telegram: ${telegram?.client.connected ? 'conectado (solo lectura)' : 'desconectado'} · ${tgStore.chats({ enabled: true }).length} canales · ${pipeline?.stats.messages ?? 0} mensajes · avisos por ${notifier.kind} · intérprete ${interpreter ? `${llm?.label ?? app.llm.model}${llm?.guard ? ` · gasto del mes ~${llm.guard.spentMxn().toFixed(2)}${app.llm.budgetMxn > 0 ? ` de ${app.llm.budgetMxn}` : ''} MXN` : ''}` : 'NO configurado'}${refused ? ` · ⛔ ${refused} escrituras bloqueadas` : ''}`);
    }
    return out;
  };

  // Remote confirmation tickets (Fase 2, 2026-10-01) — books beyond Playdoit (QB_BOOKS=playdoit,ivibet)
  // compare in dryRun only; Fase 3 (the real click) stays unimplemented per book until its exact
  // placement endpoint is identified, see docs/casas-de-apuestas.md §1.1.1 and docs/archivo/PROGRESO-hasta-2026-10-02.md.
  // plan del día (data/plan.json, `qb plan`): casas, carpeta de Telegram y canales silenciados, sin tocar .env
  const planReader = new DayPlanReader(app.dataDir);
  const tickets = new TicketStore(stores.store);
  let ticketFlow: TicketFlow | undefined;
  const otherBooks = new Map<BookId, BookEngine>();
  /** Casas a pedido (modo ligero): no se cotizan solas en cada pick. */
  const lazyBooks = new Set<BookId>();
  let ivibetSlip: IvibetSlip | undefined;
  let betwaySlip: BetwaySlip | undefined;
  let novibetSlip: NovibetSlip | undefined;
  let novibetPricer: NovibetBuilderPricer | undefined;
  if (engine) {
    const books = new Map<BookId, BookEngine>();
    const casas = planReader.current();
    log.info(`[plan] casas del día ${casas.day}: ${casas.casas.join(', ')} (${casas.origen.casas}) — se cambian con \`qb plan casas …\``);
    for (const id of casas.casas) {
      if (id === 'playdoit') books.set('playdoit', engine);
      else if (id === 'ivibet') {
        // REST only (no browser): the index of upcoming events is pre-loaded in the background
        const iv = new IvibetEngine({}, log);
        void iv.start();
        books.set('ivibet', iv);
        ivibetSlip = new IvibetSlip({ log });
        if (ivibetSlip.configured()) log.info('[ivibet] cupón automático disponible (perfil dedicado con sesión)');
        else { log.warn('[ivibet] cupón automático NO disponible: falta `npx tsx tools/ivibet-session.ts` (login una vez)'); ivibetSlip = undefined; }
      }
      else if (id === 'onexbet') {
        // 1xBet México (draft only): public REST feed, the event index is pre-loaded in the background
        const ob = new OneXBetEngine({}, log);
        void ob.start();
        books.set('onexbet', ob);
      }
      else if (id === 'betway') {
        // Betway México (draft only): public content API, the event index is pre-loaded in the background
        const bw = new BetwayEngine({}, log);
        void bw.start();
        books.set('betway', bw);
        // the cupón is armed in a visible browser window on this Mac (selections only, never placed); lazy: nothing opens until used
        if (process.env.QB_BETWAY_SLIP !== '0') betwaySlip = new BetwaySlip({ log });
      }
      else if (id === 'novibet') {
        // Novibet México: una ventana propia (perfil .profile-novibet) lee el feed y arma el cupón (selecciones, Bet Builder y monto,
        // nunca colocado). Atiende el ticket HTTP / la CLI y, desde 2026-10-22, también los avisos de Telegram: se cotiza por la
        // MISMA ventana (Cloudflare solo confía en un navegador real). Desde 2026-11-17 se abre al arrancar para tener la lista lista.
        // modo ligero (QB_NOVIBET_LIGHT=0 lo apaga): Cloudflare la bloqueó con ~1 300 peticiones/día; ahora solo cuando la usas
        const light = process.env.QB_NOVIBET_LIGHT !== '0';
        if (light) lazyBooks.add('novibet');
        novibetSlip = new NovibetSlip({
          log,
          light,
          onPaused: (until, why) => void notifier.send(`⏸ <b>Novibet en pausa hasta ${until.toLocaleString('es-MX', { timeZone: app.timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit' })}</b>: Cloudflare volvió a retar la ventana (${escapeHtml(why)}). No le mando nada en ese tiempo; Playdoit sigue normal.`).catch(() => undefined),
        });
        // la lista se carga al arrancar (antes: con el primer pick, que esperaba 25–48 s a que abriera la ventana y leyera el feed)
        // ligera: sin lista al arrancar ni recarga cada 20 min; se lee al cotizar/preparar (la lista se reusa hasta 2 h)
        const nv = new NovibetEngine({ session: novibetSlip, ...(light ? { warmSports: [], refreshMs: 0 } : { warmSports: ['soccer', 'basketball'] }) }, log);
        void nv.start();
        books.set('novibet', nv);
        // cuota real del Bet Builder (piernas del mismo partido) en un cupón aparte y oculto, nunca en tu ventana
        novibetPricer = new NovibetBuilderPricer({ log });
        log.info('[novibet] activa en los avisos y el ticket: ventana propia, se abre al arrancar y carga la lista de fútbol y básquet');
      }
    }
    for (const [id, b] of books) if (id !== 'playdoit') otherBooks.set(id, b);
    if (otherBooks.size) log.info(`[books] comparación de cuotas activa: playdoit + ${[...otherBooks.keys()].join(', ')} (solo lectura)`);
    const adapter = new BooksAdapter(books);
    ticketFlow = new TicketFlow({ tickets, resolver: adapter, executor: adapter, staking: stores.staking, notifier, log });
  }

  if (engine && telegram && ocr) {
    const totpSecret = loadTotpSecret(app.dataDir);
    const placeBet = process.env.QB_ALLOW_PLACEMENT === '1'
      ? async ({ book, bet, amount }: { book: BookId; bet: Bet; amount: number }): Promise<{ placed: boolean; detail?: string }> => {
          if (book === 'novibet') {
            if (!novibetSlip) return { placed: false, detail: 'Novibet no está activo' };
            const nv = await novibetSlip.place(bet.requestId, { amount, legs: bet.legs.length });
            if (nv.outcome === 'accepted') bets.setPlaced(bet.requestId, 'novibet');
            return { placed: nv.outcome === 'accepted', detail: NOVIBET_OUTCOME[nv.outcome] + (nv.detail ? ` — ${nv.detail}` : '') };
          }
          if (book !== 'playdoit') return { placed: false, detail: 'solo Playdoit y Novibet por ahora' };
          const out = await engine.placeHeld(bet.requestId);
          const placed = out.outcome === 'accepted';
          if (placed) bets.setPlaced(bet.requestId, 'playdoit');
          return { placed, detail: out.detail ?? out.outcome };
        }
      : undefined;
    const decision = process.env.QB_DECISION_FLOW === '0' ? undefined : new PickDecision({ engine, otherBooks, lazyBooks, ivibetSlip, betwaySlip, novibetSlip, novibetPricer, totpSecret, placeBet, notifier, bets, log });
    verifier = llm?.lookup && llmConfigured(app.llm) ? new ResultVerifier(bets, llm.lookup, log) : undefined;
    const o = (orchestrator = new Orchestrator({ engine, bets, normalizer: stores.normalizer, staking: stores.staking, notifier, interpreter, cfg: app, log, status: statusLines, ticketFlow, tickets, otherBooks, lazyBooks, decision, verifier, plan: { dataDir: app.dataDir, chats: () => tgStore.chats() }, channelStakes: channelStakesFor(stores.store, planReader), picks: pickLedgerFor(stores, log), feedback: FeedbackStore.in(app.dataDir), practiceSource: telegram ? practiceSourceFor(telegram) : undefined, replay: (replayDay = telegram && ocr ? replayFor(telegram, tgStore, ocr, (): Orchestrator => orchestrator!, (chatId) => planReader.isMuted(chatId), log) : undefined) }));
    // picks atorados («Interpretando…» o a medio preparar) y la cola de reintento de la IA: al arrancar (a los 30 s) y cada 5 min
    o.startRecovery();
    // QB_PRACTICE_AT_START=n: al arrancar repite los últimos n picks del día para calificarlos (como `/practicar n`)
    const practiceN = Number(process.env.QB_PRACTICE_AT_START ?? 0);
    if (practiceN > 0) setTimeout(() => void o.practice(Math.min(practiceN, 15), (t) => notifier.send(t).then(() => undefined)).catch((e: unknown) => log.warn(`[practice] ${e instanceof Error ? e.message : e}`)), 20_000).unref();
    const p: TelegramPipeline = (pipeline = new TelegramPipeline(telegram, tgStore, ocr, async (u) => {
      // every revision of a context (new fragments) re-interprets the SAME bet
      const betId = Orchestrator.betId({ channelId: u.channelId, messageIds: [u.context.primaryId] });
      const status = await o.handleUnit({ ...u, betId });
      if (status === 'OK' || status === 'REVIEW') { tgStore.markBet(u.channelId); p.learnPattern(u.context); }
    }, { ...DEFAULT_PIPELINE, albumDebounceMs: app.telegram.albumDebounceMs, isMuted: (chatId) => planReader.isMuted(chatId) }, log));
  }

  const tasks: Promise<unknown>[] = [];
  if (engine) tasks.push(engine.start({ browser: opts.browser !== false, index: opts.index !== false }));
  if (telegram && pipeline) tasks.push(startTelegram(telegram, pipeline, tgStore, app, log, planReader).then((p) => (poller = p)));
  await Promise.all(tasks);
  await notifier.start().catch((e) => log.warn(`notifier not started: ${e instanceof Error ? e.message : e}`));
  // se cerró la sesión de una casa: avisar YA por el bot (para loguearse antes de alejarse de la Mac), y otra vez cuando vuelve
  if (telegram) {
    const loginWatch = watchLogins({
      playdoit: async () => (engine ? ((await engine.health().catch(() => undefined))?.page as { loggedIn?: boolean } | null | undefined)?.loggedIn : undefined),
      ...(novibetSlip ? { novibet: () => novibetSlip!.loggedIn() } : {}),
    }, (t) => notifier.send(t).then(() => undefined), log);
    const t = setInterval(() => void loginWatch(), 120_000);
    t.unref();
    setTimeout(() => void loginWatch(), 60_000).unref();
  }

  let ticketSweep: ReturnType<typeof setInterval> | undefined;
  if (ticketFlow) {
    const flow = ticketFlow;
    await flow.sweepExpired().catch((e) => log.warn(`ticket sweep (boot) failed: ${e}`)); // tickets that expired while the process was down
    ticketSweep = setInterval(() => void flow.sweepExpired().catch((e) => log.warn(`ticket sweep failed: ${e}`)), 30_000);
    ticketSweep.unref();
  }

  let server: http.Server | undefined;
  if (engine && opts.http !== false) {
    // la ventana de Playdoit es la del propio servicio (24/7): "armar" aquí es el mismo prepareBet de
    // siempre (con el orquestador si hay Telegram), no uno efímero — por eso no hay que mantener nada vivo.
    const playdoitHandle: PlaydoitHandle = {
      label: 'servicio',
      events: async (sport) => engine!.index.bySport(SPORT_IDS[sport]),
      dryRun: (bet) => engine!.prepareBet(bet, { dryRun: true }),
      arm: (bet) => (orchestrator ? prepareViaOrchestrator(orchestrator, engine!, bet, true) : engine!.prepareBet(bet, { hold: true })),
    };
    server = await startHttpServer(engine, {
      ...cfg.http,
      prepare: (body, o) => (orchestrator && (body as { version?: number })?.version === 2 ? prepareViaOrchestrator(orchestrator, engine!, body, o.hold) : engine!.prepareBet(body, o)),
      status: async () => ({ lines: await statusLines(), day: bets.day() }),
      // mismo núcleo que `bet`/`qb apostar` (src/cli/ticket-resolve.ts), reusando el motor y los cupones ya
      // vivos de este proceso — Ivibet/Betway quedan sin armar automático si sus cupones no están disponibles.
      prepareTicket: (body) => prepareTicketHttp({ stores, playdoit: playdoitHandle, ivibetSlip, betwaySlip, novibetSlip, log }, body),
      practice: orchestrator ? (ids) => orchestrator!.practice(ids, (t) => notifier.send(t).then(() => undefined)).catch((e: unknown) => log.warn(`[practice] ${e instanceof Error ? e.message : e}`)) : undefined,
      replay: replayDay ? (since, ids) => replayDay!(since, (t) => notifier.send(t).then(() => undefined), ids).then(() => undefined).catch((e: unknown) => log.warn(`[replay] ${e instanceof Error ? e.message : e}`)) : undefined,
      botChat: telegram && 'username' in notifier
        ? async (limit) => (await telegram!.history(`@${(notifier as BotApiNotifier).username}`, { limit })).map((m) => ({ id: m.messageId, date: m.date, from: m.senderId, replyTo: m.replyToId, media: m.media?.kind, album: m.groupedId, text: (m.text ?? '').slice(0, 200) }))
        : undefined,
      simulateTip: orchestrator
        ? async (text, channel) => ({
            status: await orchestrator!.handleUnit({
              channelId: 'cli-manual',
              channelName: channel ?? 'Prueba manual (CLI)',
              messageIds: [Date.now()],
              text,
              transcript: text,
              images: [],
              imagePaths: [],
              receivedAt: new Date().toISOString(),
              classified: true,
            }),
          })
        : undefined,
    });
    log.info(`HTTP on http://${cfg.http.host}:${cfg.http.port}  (POST /v2/bets/prepare · /v1/bets/prepare · GET /v1/health · GET / · POST /v2/ticket/prepare)`);
  }
  if (opts.telegram) await notifier.send('🟢 <b>QuantumBet</b> conectado y monitoreando. /ayuda').catch(() => undefined);

  // settle finished non-bot bets in the background (web lookup), hourly; QB_VERIFY_MS=0 turns it off
  let verifySweep: ReturnType<typeof setInterval> | undefined;
  if (verifier && opts.telegram) {
    const v = verifier;
    const everyMs = process.env.QB_VERIFY_MS ? Number(process.env.QB_VERIFY_MS) : 60 * 60_000;
    if (everyMs > 0) {
      const tick = () => void v.run({ limit: 30 }).catch((e) => log.warn(`[verify] ${e instanceof Error ? e.message : e}`));
      setTimeout(tick, 5 * 60_000).unref(); // first pass a few minutes after boot
      verifySweep = setInterval(tick, everyMs);
      verifySweep.unref();
    }
  }

  // 24/7: alert through the bot when something stays broken (reminding every few hours while it lasts), and say "still alive" once a
  // day — 🟢 only when nothing is failing. A Mac asleep (lid closed on battery) is detected by the watchdog: one 💤, no ⚠️/✅.
  let watchdog: Watchdog | undefined;
  if (opts.telegram) {
    const minute = 60_000;
    const repeatMs = (Number(process.env.QB_ALERT_REPEAT_H) || 3) * 3600_000;
    const telegramCheck = () => {
      if (!telegram?.client.connected) return 'desconectado de Telegram';
      const ok = poller?.stats.lastOkAt;
      if (!ok) return Date.now() - startedAt > 3 * minute ? 'todavía no completa una lectura de los canales' : undefined;
      return Date.now() - ok > 3 * app.telegram.pollMs + minute ? `sin leer canales desde ${localTime(ok)}${poller?.stats.lastError ? ` (${escapeHtml(plainCause(poller.stats.lastError))})` : ''}` : undefined;
    };
    const browserCheck = async () => {
      const pg = (await engine!.health()).page as { ready?: boolean; error?: string } | null | undefined;
      return !pg ? 'no iniciado' : pg.error ? escapeHtml(plainCause(pg.error)) : pg.ready ? undefined : 'la página no está lista';
    };
    // índice de Playdoit (lista de partidos en memoria): desde 2026-11-10 un 403 constante lo dejó congelado sin una sola línea en el log
    const indexCheck = () => {
      const st = (engine?.refresher as Partial<{ status(): import('../catalog/index-refresher.js').RefreshStatus }> | undefined)?.status?.();
      if (!st) return undefined;
      const since = st.lastSuccessAt ?? startedAt;
      const h = (Date.now() - since) / 3600_000;
      return h > 2 ? `índice de Playdoit sin actualizar desde hace ${h >= 48 ? `${Math.floor(h / 24)} días` : `${Math.floor(h)} h`}${st.lastSuccessAt ? ` (${localTime(st.lastSuccessAt)})` : ''} (causa: ${escapeHtml(plainCause(st.lastError))}) — no encontrará partidos nuevos` : undefined;
    };
    // Novibet: su lista por deporte (health() del motor: eventos y edad). 0 eventos = casi siempre Cloudflare (403 en cada día del feed)
    const novibet = otherBooks.get('novibet');
    const novibetCheck = async () => {
      const idx = ((await novibet!.health()).index ?? {}) as Record<string, { events: number; ageS: number }>;
      const ES: Record<string, string> = { soccer: 'fútbol', basketball: 'básquetbol', tennis: 'tenis', baseball: 'béisbol', american_football: 'americano', ice_hockey: 'hockey' };
      const empty = Object.entries(idx).filter(([, v]) => v.events === 0).map(([k]) => ES[k] ?? k);
      const old = Object.entries(idx).filter(([, v]) => v.ageS > 70 * 60).map(([k]) => ES[k] ?? k);
      if (empty.length) return `Novibet con 0 eventos en ${empty.join(', ')}: casi siempre es Cloudflare bloqueando la lectura (403)`;
      if (old.length) return `la lista de Novibet de ${old.join(', ')} no se actualiza desde hace más de una hora`;
      return undefined;
    };
    const probes: WatchProbe[] = [{ key: 'telegram', label: 'Lectura de Telegram', graceMs: 2 * minute, repeatMs, check: telegramCheck }];
    if (engine && opts.browser !== false) probes.push({ key: 'playdoit', label: 'Navegador de Playdoit', graceMs: 10 * minute, repeatMs, check: browserCheck });
    if (engine && opts.index !== false) probes.push({ key: 'playdoit-index', label: 'Lista de partidos de Playdoit', graceMs: 0, repeatMs, check: indexCheck });
    if (novibet) probes.push({ key: 'novibet', label: 'Novibet', graceMs: 15 * minute, repeatMs, check: novibetCheck });
    /** Lo mismo que vigilan los avisos, para el resumen diario (🔴/🟡 diciendo qué, no un 🟢 engañoso). */
    const issues = async (): Promise<HealthIssue[]> => {
      const out: HealthIssue[] = [];
      const add = async (level: HealthIssue['level'], label: string, f: () => Promise<string | undefined> | string | undefined) => {
        const p = await Promise.resolve().then(f).catch((e: unknown) => escapeHtml(plainCause(e instanceof Error ? e.message : String(e))));
        if (p) out.push({ level, text: `${label}: ${p}` });
      };
      await add('red', 'Lectura de Telegram', telegramCheck);
      if (engine && opts.index !== false) await add('red', 'Playdoit', indexCheck);
      if (novibet) await add('red', 'Novibet', novibetCheck);
      if (engine && opts.browser !== false) await add('yellow', 'Navegador de Playdoit', browserCheck);
      return out;
    };
    watchdog = new Watchdog({
      probes,
      send: (t) => notifier.send(t),
      heartbeat: async () => [...heartbeatHeader(await issues()), ...(await statusLines())],
      heartbeatHour: Number.isFinite(Number(process.env.QB_HEARTBEAT_HOUR)) && process.env.QB_HEARTBEAT_HOUR !== '' && process.env.QB_HEARTBEAT_HOUR !== undefined ? Number(process.env.QB_HEARTBEAT_HOUR) : 9,
      timeZone: app.timeZone,
      // picks que llegaron mientras la Mac dormía (se leyeron tarde): para el «💤» al despertar
      backlog: (from, to) => bets.recent(500).filter((r) => !r.id.startsWith('pr-') && Date.parse(r.created_at) >= from && Date.parse(r.created_at) <= to).length,
    });
    watchdog.start();
  }

  // señal de vida para la guardia externa (src/service/guard.ts, cada 7 h): si el proceso se cuelga deja de escribirse y la guardia
  // lo reinicia. Un archivo chico cada minuto.
  const writeLife = () => {
    try {
      writePulse(app.dataDir, { host: hostLabel(), pid: process.pid, at: Date.now(), startedAt, problems: watchdog?.problems() ?? [] });
    } catch (e) {
      log.warn(`[guardia] no pude escribir la señal de vida: ${e instanceof Error ? e.message : e}`);
    }
  };
  writeLife();
  const lifeTimer = setInterval(writeLife, 60_000);
  lifeTimer.unref();

  // carpeta del plan del día (o TG_FOLDER): se sigue mientras corre — canales añadidos empiezan a leerse, los quitados no; si el
  // plan cambia de carpeta (otro día, o `qb plan carpeta X`), la siguiente sincronización ya usa la nueva
  let folderSync: ReturnType<typeof setInterval> | undefined;
  if (telegram) {
    const tg = telegram;
    let lastFolder = planReader.current().carpeta;
    folderSync = setInterval(() => void (async () => {
      const folder = planReader.current().carpeta;
      if (!folder) return;
      const changed = folder !== lastFolder;
      lastFolder = folder;
      const plan = await syncFolder(tg, tgStore, app, log, true, folder);
      if (!plan || (!plan.enable.length && !plan.disable.length)) return;
      tg.setWatched(tgStore.chats({ enabled: true }).map((c) => c.chat_id));
      const title = (id: string) => escapeHtml(tgStore.chat(id)?.title ?? id);
      log.info(`[telegram] carpeta "${folder}": +${plan.enable.length} −${plan.disable.length}`, { enable: plan.enable, disable: plan.disable });
      await notifier.send([`📁 Carpeta <b>${escapeHtml(folder)}</b> ${changed ? 'activada (plan del día)' : 'actualizada'}`, ...plan.enable.map((id) => `+ ${title(id)}`), ...plan.disable.map((id) => `− ${title(id)}`)].join('\n')).catch(() => undefined);
    })().catch((e) => log.warn(`[telegram] folder sync failed: ${e}`)), app.telegram.folderSyncMs);
    folderSync.unref();
  }

  // trazabilidad: cada madrugada (4 a. m., QB_VERIFY_HOUR) se califican con SofaScore los picks del día anterior, sin apretar nada
  const ledger = orchestrator ? pickLedgerFor(stores, log) : undefined;
  let verifiedDay = '';
  const nightlyVerify = setInterval(() => {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: app.timeZone, hour: '2-digit', hour12: false }).format(new Date()));
    const day = planReader.current().day;
    if (!ledger || verifiedDay === day || hour !== Number(process.env.QB_VERIFY_HOUR ?? 4)) return;
    verifiedDay = day;
    // texto plano («/resultado <id> …»): sin escapar, Telegram lo rechazaba siempre («Unsupported start tag "id"»); /picks ya lo escapa
    void ledger.verify().then((msg) => { log.info(`[picks] ${msg}`); return notifier.send(escapeHtml(msg)); }).catch((e) => log.warn(`[picks] verificación nocturna falló: ${e}`));
  }, 10 * 60_000);
  nightlyVerify.unref();

  // las casas se arman al arrancar: si el plan cambia de casas (otro día, o `qb plan casas …`), se avisa una vez para reiniciar
  const bootBooks = planReader.current().casas.join(',');
  let warnedBooks = bootBooks;
  const booksWatch = setInterval(() => {
    const now = planReader.current();
    const want = now.casas.join(',');
    if (want === warnedBooks) return;
    warnedBooks = want;
    if (want === bootBooks) return;
    // bajo launchd se reinicia solo (p. ej. Novibet programada para volver un día): launchd lo levanta en ~30 s con las casas nuevas
    if (underLaunchd()) {
      log.warn(`[plan] las casas del día cambiaron a ${want} (corriendo con ${bootBooks}): me reinicio para aplicarlas`);
      void notifier.send(`🏦 Casas del plan (${now.day}): <b>${escapeHtml(want)}</b>. Me reinicio solo para aplicarlas (≈30 s).`).catch(() => undefined).finally(() => setTimeout(() => process.kill(process.pid, 'SIGTERM'), 5_000));
      return;
    }
    log.warn(`[plan] las casas del día cambiaron a ${want} (corriendo con ${bootBooks}): reinicia para aplicarlas`);
    void notifier.send(`🏦 Casas del plan (${now.day}): <b>${escapeHtml(want)}</b>. Ahora corro con ${escapeHtml(bootBooks)}: reinicia el servicio para aplicarlas (<code>tools/service.sh restart</code>).`).catch(() => undefined);
  }, 60_000);
  booksWatch.unref();

  return {
    ...stores, cfg, log, engine, interpreter, notifier, telegram, pipeline, orchestrator, server, statusLines,
    async stop() {
      if (ticketSweep) clearInterval(ticketSweep);
      if (folderSync) clearInterval(folderSync);
      clearInterval(booksWatch);
      clearInterval(nightlyVerify);
      poller?.stop();
      watchdog?.stop();
      clearInterval(lifeTimer);
      if (verifySweep) clearInterval(verifySweep);
      await ivibetSlip?.close().catch(() => undefined);
      await betwaySlip?.close().catch(() => undefined);
      for (const b of otherBooks.values()) await b.stop().catch(() => undefined);
      await novibetSlip?.close().catch(() => undefined);
      await novibetPricer?.close().catch(() => undefined);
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
    // por HTTP (página «Meter apuestas», CLI): se arma y se registra, sin tarjeta de Telegram — no viene de un canal
    return hold ? await o.prepare(bet, undefined, { quiet: true }) : await engine.prepareBet(bet);
  } catch {
    return engine.prepareBet(body, { hold });
  }
}

/**
 * Connect read-only, refresh the chat list (local), catch up each monitored chat INCREMENTALLY from
 * the last processed message id, then subscribe to server-pushed updates.
 */
async function startTelegram(tg: GramjsSource, pipeline: TelegramPipeline, store: TelegramStore, app: AppConfig, log: Logger, planReader: DayPlanReader): Promise<TelegramPoller> {
  await tg.connect();
  log.info(`[telegram] connected (read-only) as ${await tg.me()}`);
  store.upsertChats(await tg.dialogs());
  for (const c of app.telegram.channels) if (!store.setEnabled(c, true)) log.warn(`[telegram] TG_CHANNELS entry "${c}" is not one of your chats (chats are never joined automatically)`);
  const folder = planReader.current().carpeta;
  const plan = await syncFolder(tg, store, app, log, false, folder).catch((e) => { log.warn(`[telegram] folder sync failed: ${e}`); return undefined; });
  if (plan) log.info(`[telegram] carpeta "${folder}": ${plan.enable.length} añadidos, ${plan.disable.length} quitados`);
  const muted = planReader.current().silenciados;
  if (muted.size) log.info(`[plan] canales silenciados: ${[...muted].map((id) => store.chat(id)?.title ?? id).join(' · ')}`);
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
  // pushed updates for channels are not guaranteed: poll every monitored chat as well (read-only, deduplicated)
  const poller = new TelegramPoller({ history: (c, o) => tg.history(c, o), chats: () => tg.watchedIds().filter((id) => !planReader.isMuted(id)), lastId: (c) => store.lastMessageId(c), push: (m) => pipeline.push(m), intervalMs: app.telegram.pollMs, log });
  poller.start();
  log.info(`[telegram] poll every ${Math.round(app.telegram.pollMs / 1000)} s over ${chats.length} chats (safety net for push)`);
  return poller;
}

/**
 * TG_FOLDER: make the monitored chats equal to the Telegram folder (local flags only; READ requests:
 * GetDialogs + GetDialogFilters). Returns the changes, or undefined when TG_FOLDER is not set/found.
 */
async function syncFolder(tg: GramjsSource, store: TelegramStore, app: AppConfig, log: Logger, refresh = true, folder = app.telegram.folder): Promise<{ enable: string[]; disable: string[] } | undefined> {
  if (!folder) return undefined;
  if (refresh) store.upsertChats(await tg.dialogs());
  const folders = await tg.folders();
  const f = findFolder(folders, folder);
  if (!f) {
    log.warn(`[telegram] carpeta "${folder}" no existe; tus carpetas: ${folders.map((x) => `"${x.title}"`).join(', ') || '(ninguna)'}`);
    return undefined;
  }
  const plan = folderSyncPlan((f as typeof f & { chatIds: string[] }).chatIds, store.chats(), app.telegram.channels);
  for (const id of plan.enable) store.setEnabled(id, true);
  for (const id of plan.disable) store.setEnabled(id, false);
  return plan;
}

/** Récord por canal (cacheado 10 min: se lee de todo el historial guardado) + montos del plan del día. */
function channelStakesFor(store: Stores['store'], plan: DayPlanReader) {
  let cache: { at: number; records: ChannelRecord[] } | undefined;
  const records = () => {
    if (!cache || Date.now() - cache.at > 10 * 60_000) cache = { at: Date.now(), records: channelRecords(store) };
    return cache.records;
  };
  const cfg = () => { const p = plan.current(); return { base: p.monto, stakazo: p.stakazo }; };
  return {
    suggest: (channel: string, text: string, stakeRaw: string | null | undefined) => suggestStake(text, stakeRaw, records().find((r) => r.channel === channel), cfg()),
    lines: () => recordLines(records(), cfg()),
  };
}

/** /picks del bot: lista con resultado, verificación con SofaScore (navegador sin ventana del scout, se cierra al terminar) y marcado a mano. */
function pickLedgerFor(stores: Stores, log: Logger) {
  let running = false;
  return {
    lines: (limit: number) => {
      const rows = listPicks(stores.store);
      const done = rows.filter((r) => r.result);
      return [...rows.slice(-limit).map((r) => pickLine(r, true)), '', `${rows.length} picks · ${done.filter((r) => r.result === 'won').length} ✅ · ${done.filter((r) => r.result === 'lost').length} ❌ · ${rows.length - done.length} ⏳`];
    },
    async verify() {
      if (running) return 'Ya hay una verificación en curso.';
      running = true;
      try {
        const ss = await openSofaScore(log);
        try {
          const r = await verifyPicks(ss.get, stores.store, stores.bets, { limit: 150 });
          return `🔎 ${r.settled} picks calificados con el marcador real · ${r.unknown} sin poder calificar solos (/resultado <id> ganada|perdida) · ${r.checked} revisados. Mira /picks y /canales.`;
        } finally {
          await ss.close();
        }
      } finally {
        running = false;
      }
    },
    rows: () => listPicks(stores.store),
    setResult(id: string, v: 'won' | 'lost' | 'void') { stores.bets.setResult(id, v, 'manual'); },
    mark(id: string, verdict: string) {
      const v = parseVerdict(verdict);
      if (!id || !v) return 'Uso: /resultado <id> ganada|perdida|nula (el id sale en qb picks --csv)';
      stores.bets.setResult(id, v, 'manual');
      return `${id} → ${v === 'won' ? '✅ ganada' : v === 'lost' ? '❌ perdida' : '↩️ nula'}`;
    },
  };
}
