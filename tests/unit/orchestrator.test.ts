import { describe, expect, it } from 'vitest';
import { parseOddsText } from '../../src/altenar/odds.js';
import { FeedbackStore } from '../../src/app/feedback.js';
import { betSignature, Orchestrator } from '../../src/app/orchestrator.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAppConfig } from '../../src/config/app-config.js';
import { loadConfig } from '../../src/config/config.js';
import { PlaydoitEngine } from '../../src/engine/engine.js';
import { rank, leagueTier } from '../../src/football/ranking.js';
import { InterpretationError, type Interpreter, type TipInput } from '../../src/interpret/interpreter.js';
import type { Extraction, ExtractedLeg } from '../../src/interpret/schema.js';
import { extractionToBet } from '../../src/interpret/to-bet.js';
import { marketSeed } from '../../src/markets/dictionary.js';
import { MarketNormalizer } from '../../src/markets/normalizer.js';
import { BotApiNotifier } from '../../src/notify/bot-api.js';
import { MemoryNotifier } from '../../src/notify/notifier.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MetricsSink } from '../../src/observability/metrics.js';
import { dayLog } from '../../src/present/day-log.js';
import { reviewLines } from '../../src/present/describe.js';
import { parseStake, RiskBlocked, Staking, weekStart } from '../../src/risk/staking.js';
import { TicketFlow } from '../../src/approve/flow.js';
import type { BookQuote } from '../../src/approve/ports.js';
import { AliasStore } from '../../src/store/aliases.js';
import { BetStore } from '../../src/store/bets.js';
import { Store } from '../../src/store/db.js';
import { TicketStore } from '../../src/store/tickets.js';
import { looksLikeBetText } from '../../src/telegram/bet-text.js';
import type { TipUnit } from '../../src/telegram/listener.js';
import { buildSnapshot } from '../../src/betslip/selection-builder.js';
import { FakeDriver } from '../helpers/fake-driver.js';
import { FixtureClient, buildIndex, now } from '../helpers/fixtures.js';

const leg = (l: Partial<ExtractedLeg>): ExtractedLeg => ({
  sport: 'soccer', league: null, home: null, away: null, participants: [], event_text: null, event_time_raw: null, market_text: null, selection_text: null,
  line: null, odds_raw: null, team: null, player: null, suggested_kind: null, suggested_period: null, suggested_side: null, suggested_value: null,
  confidence: 0.97, ambiguity_reasons: [], ...l,
});
const extraction = (legs: ExtractedLeg[], extra: Partial<Extraction> = {}): Extraction => ({ is_bet: true, bet_type: legs.length > 1 ? 'parlay' : 'single', legs, combined_odds_raw: null, stake_raw: null, units: null, separate_singles: false, overall_confidence: 0.96, ambiguity_reasons: [], ...extra });

const MTY = leg({ league: 'Liga MX', home: 'Atlante', away: 'Monterrey', market_text: 'ML', selection_text: 'Monterrey', team: 'Monterrey', odds_raw: '+100', suggested_kind: 'moneyline', suggested_side: 'away' });
const XOL = leg({ home: 'Xolos', away: 'Atlas', market_text: 'Total de goles', selection_text: 'Más de 2.5', line: 2.5, odds_raw: '-125', suggested_kind: 'total', suggested_side: 'over' });
const GB = leg({ sport: 'american_football', league: 'NFL', participants: ['Packers'], market_text: 'Moneyline', selection_text: 'Packers', team: 'Packers', suggested_kind: 'moneyline', suggested_side: 'home' });

class FakeInterpreter implements Interpreter {
  verifyResult = { matches: true, confidence: 0.95, discrepancies: [] as string[] };
  calls: string[] = [];
  inputs: TipInput[] = [];
  constructor(public next: Extraction) {}
  async extract(i: TipInput) { this.calls.push('extract'); this.inputs.push(i); return { extraction: this.next, ms: 900 }; }
  async verify() { this.calls.push('verify'); return { verification: this.verifyResult, ms: 700 }; }
}

function setup(ex: Extraction, env: Record<string, string> = {}, extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) {
  const store = Store.memory();
  const aliases = new AliasStore(store);
  aliases.seed(marketSeed());
  const bets = new BetStore(store);
  const app = loadAppConfig({ QB_VERIFY_MODE: 'parallel', MIN_CONFIDENCE_AUTO: '0.9', ...env });
  const staking = new Staking(store, app.risk);
  const client = new FixtureClient();
  const index = buildIndex();
  const driver = new FakeDriver();
  const orig = client.eventsByOdds.bind(client);
  client.eventsByOdds = async (ids: number[]) => { const p = await orig(ids); for (const id of ids) { try { driver.catalog.set(id, buildSnapshot(p, id).selection); } catch { /* */ } } return p; };
  const engine = new PlaydoitEngine(loadConfig({}, { optimisticAdd: false, slipPollMs: 10, slipHoldMs: 3000 }), {
    client: client.asClient(), index, driver, logger: silentLogger, metrics: new MetricsSink(null), now,
    refresher: { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async () => 0 },
  });
  engine.events.on('result', (r, bet) => bet && bets.recordResult(bet, r));
  const notifier = new MemoryNotifier();
  const interpreter = new FakeInterpreter(ex);
  const o = new Orchestrator({ engine, bets, normalizer: new MarketNormalizer(aliases), staking, notifier, interpreter, cfg: app, log: silentLogger, ...extra });
  const unit = (text: string, id = 100): TipUnit => ({ channelId: '-1001234', channelName: 'Tips VIP', messageIds: [id], text, images: [], imagePaths: [], receivedAt: new Date().toISOString() });
  return { o, engine, driver, bets, notifier, interpreter, staking, aliases, unit, store };
}

describe('Orchestrator — channel and catch-up', () => {
  it('every pick message says which channel it came from', async () => {
    const t = setup(extraction([MTY, XOL, GB], { combined_odds_raw: '+590', stake_raw: '1u' }));
    await t.o.handleUnit(t.unit('PARLAY 🔥 Monterrey ML +100 / Xolos-Atlas over 2.5 -125 / Packers ML @ +590 1u'));
    expect(t.notifier.last()).toMatch(/📢 Tips VIP/);
  });

  it('a pick recovered after downtime is announced for review (never prepared) while recent', async () => {
    const t = setup(extraction([MTY]));
    const old = new Date(Date.now() - 25 * 60_000).toISOString();
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 300), receivedAt: old, stale: true });
    expect(t.driver.state.selections).toHaveLength(0);
    expect(t.notifier.last()).toMatch(/🕒 Pick atrasado/);
    expect(t.notifier.last()).toMatch(/Pick atrasado\nLlegó hace 25 min/);
    expect(t.notifier.last()).toMatch(/📢 Tips VIP/);
    expect(t.notifier.sent.at(-1)!.buttons?.[0]?.map((b) => b.text)).toEqual(['✅ Preparar', '❌ Descartar']);
    const veryOld = new Date(Date.now() - 5 * 3600_000).toISOString();
    const before = t.notifier.sent.length;
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 301), channelId: '-1009999', channelName: 'Otro canal', receivedAt: veryOld, stale: true });
    expect(t.notifier.sent.slice(before).map((x) => x.text)).toEqual([]);
  });
});

describe('Orchestrator — Telegram tip to prepared betslip', () => {
  it('a parlay tip is interpreted, normalized, prepared (verification in parallel) and recorded', async () => {
    const t = setup(extraction([MTY, XOL, GB], { combined_odds_raw: '+590', stake_raw: '1u' }));
    await t.o.handleUnit(t.unit('PARLAY 🔥 Monterrey ML +100 / Xolos-Atlas over 2.5 -125 / Packers ML @ +590 1u'));
    expect(t.interpreter.calls).toEqual(['extract', 'verify']);
    expect(t.driver.state.betType).toBe(1);
    expect(t.driver.state.selections).toHaveLength(3);
    const d = t.bets.day();
    expect(d).toMatchObject({ received: 1, prepared: 1, parlays: 1 });
    const row = d.rows[0]!;
    expect(row.status).toBe('READY');
    expect(row.summary).toBe('Parlay 3 selecciones');
    expect(t.notifier.last()).toMatch(/PARLAY 3 · listo en el cupón/);
    expect(t.notifier.last()).toMatch(/Momio combinado/);
    expect(t.notifier.sent.at(-1)!.buttons?.[0]?.[0]?.data).toBe(`rel:${row.id}`);
    // the human places it → recorded as PLACED
    t.driver.userPlaces();
    await new Promise((r) => setTimeout(r, 60));
    expect(t.bets.get(row.id)!.bet.status).toBe('PLACED');
  });

  it('a failed verification empties the slip and asks for review', async () => {
    const t = setup(extraction([MTY]));
    t.interpreter.verifyResult = { matches: false, confidence: 0.4, discrepancies: ['el momio es -110, no +100'] };
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    await new Promise((r) => setTimeout(r, 40));
    expect(t.driver.state.selections).toEqual([]);
    const row = t.bets.day().rows[0]!;
    expect(row.status).toBe('NEEDS_REVIEW');
    expect(t.notifier.last()).toMatch(/La segunda lectura no coincide en todo · cupón vaciado/);
    // human approves → prepared without re-verifying
    await t.notifier.press(`prep:${row.id}`);
    expect(t.bets.get(row.id)!.bet.status).toBe('READY');
    t.engine.releaseSlip();
  });

  it('an unavailable line is reported with alternatives and never substituted', async () => {
    const t = setup(extraction([{ ...XOL, selection_text: 'Más de 9.5', line: 9.5 }]));
    await t.o.handleUnit(t.unit('Xolos vs Atlas más de 9.5 goles -125'));
    const row = t.bets.day().rows[0]!;
    expect(row.status).toBe('UNAVAILABLE');
    const msg = t.notifier.last();
    expect(msg).toMatch(/NO SE PUDO CONFIGURAR/);
    expect(msg).toMatch(/Solicitado: Over 9.5/);
    expect(msg).toMatch(/Disponible: .*Más de 2.5 @/);
    expect(t.driver.state.selections).toEqual([]);
  });

  it('ambiguous interpretations wait for a human; low confidence too', async () => {
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]));
    await t.o.handleUnit(t.unit('Monterrey ML ¿+100?'));
    expect(t.bets.day().rows[0]!.status).toBe('NEEDS_REVIEW');
    expect(t.notifier.sent.at(-1)!.buttons?.[0]?.map((b) => b.text)).toEqual(['✅ Preparar', '❌ Descartar']);
    expect(t.driver.calls).toEqual([]);
    const low = setup(extraction([MTY], { overall_confidence: 0.7 }));
    await low.o.handleUnit(low.unit('Monterrey ML'));
    expect(low.bets.day().rows[0]!.status).toBe('NEEDS_REVIEW');
  });

  it('non-bet messages are ignored; a follow-up text supplements a bet under review', async () => {
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['falta el momio'] }]));
    await t.o.handleUnit(t.unit('Buenos días familia 🙏', 1));
    expect(t.bets.day().received).toBe(0);
    await t.o.handleUnit(t.unit('Monterrey ML', 2));
    t.interpreter.next = extraction([MTY]);
    await t.o.handleUnit(t.unit('el momio es +100 y va a 1 unidad', 3));
    const rows = t.bets.day().rows.filter((r) => r.status !== 'IGNORED');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('READY');
    t.engine.releaseSlip();
  });

  it('risk gates block preparation (kill switch) and commands work', async () => {
    const t = setup(extraction([MTY]));
    await t.notifier.command('/pausar');
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    expect(t.bets.day().rows[0]!.status).toBe('RISK_BLOCKED');
    expect(t.notifier.last()).toMatch(/Gestión de riesgo/);
    await t.notifier.command('/reanudar');
    await t.notifier.command('/hoy');
    expect(t.notifier.last()).toMatch(/QUANTUMBET — /);
    await t.notifier.command('/estado');
    expect(t.notifier.last()).toMatch(/Banca playdoit/);
  });

  it('unrecognized markets are recorded and reported', async () => {
    const t = setup(extraction([leg({ home: 'Xolos', away: 'Atlas', market_text: 'Zzz raro', selection_text: 'qwerty' })]));
    await t.o.handleUnit(t.unit('Xolos Atlas zzz raro qwerty @ 1.9'));
    expect(t.bets.day().rows[0]!.status).toBe('UNRECOGNIZED');
    expect(t.aliases.list({ status: 'unknown' }).length).toBe(1);
  });
});

describe('extractionToBet', () => {
  it('odds that appear neither in the message nor in the OCR text send the bet to review', () => {
    const n = new MarketNormalizer();
    const r = extractionToBet(extraction([MTY]), n, { requestId: 'x', receivedAt: new Date().toISOString(), sourceText: 'Monterrey ML hoy' });
    expect(r.status).toBe('REVIEW');
    expect(r.reasons.join(' ')).toMatch(/no aparece en el mensaje/);
    const ok = extractionToBet(extraction([MTY]), n, { requestId: 'x', receivedAt: new Date().toISOString(), sourceText: 'Monterrey ML\nOCR: Monterrey 100' });
    expect(ok.status).toBe('OK');
  });

  const n = new MarketNormalizer();
  it('builds a parlay with combined odds and per-leg normalization', () => {
    const r = extractionToBet(extraction([MTY, XOL], { combined_odds_raw: '3.9' }), n, { requestId: 'x', receivedAt: new Date().toISOString() });
    expect(r.status).toBe('OK');
    expect(r.bet?.type).toBe('parlay');
    expect(r.bet?.odds).toEqual({ format: 'decimal', value: 3.9 });
    expect(r.bet?.legs[0]).toMatchObject({ market: { kind: 'moneyline' }, selection: { side: 'away', team: 'Monterrey' }, odds: { format: 'american', value: 100 } });
    expect(r.bet?.legs[1]).toMatchObject({ market: { kind: 'total' }, selection: { side: 'over', line: 2.5 } });
  });
  it('not a bet / missing sport / uninterpretable odds', () => {
    expect(extractionToBet({ ...extraction([]), is_bet: false }, n, { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' }).status).toBe('NOT_A_BET');
    expect(extractionToBet(extraction([{ ...MTY, sport: null }]), n, { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' }).status).toBe('REVIEW');
    expect(extractionToBet(extraction([{ ...MTY, odds_raw: '¿?' }]), n, { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' }).status).toBe('REVIEW');
  });
});

describe('odds text, stake text and bet text', () => {
  it('parses American, decimal and fractional odds; rejects ambiguous ones', () => {
    expect(parseOddsText('-120')?.decimal).toBeCloseTo(1.8333, 3);
    expect(parseOddsText('+105')).toMatchObject({ decimal: 2.05, format: 'american', american: 105 });
    expect(parseOddsText('1,83')).toMatchObject({ decimal: 1.83, format: 'decimal' });
    expect(parseOddsText('5/6')?.decimal).toBeCloseTo(1.8333, 3);
    expect(parseOddsText('@1.90')?.decimal).toBe(1.9);
    expect(parseOddsText('no se ve')).toBeUndefined();
    expect(parseOddsText('1.0')).toBeUndefined();
  });
  it('stakes: units and amounts', () => {
    expect(parseStake('2u')).toEqual({ units: 2 });
    expect(parseStake('Stake 3')).toEqual({ units: 3 });
    expect(parseStake('$200')).toEqual({ amount: 200 });
    expect(parseStake('150 MXN')).toEqual({ amount: 150 });
    expect(parseStake(null, 1.5)).toEqual({ units: 1.5 });
  });
  it('bet-looking text', () => {
    expect(looksLikeBetText('Monterrey ML -110')).toBe(true);
    expect(looksLikeBetText('Over 2.5 goles')).toBe(true);
    expect(looksLikeBetText('Buenos días familia')).toBe(false);
  });
});

describe('Staking (ported from betbot)', () => {
  const cfg = () => loadAppConfig({ STAKE_PCT_PER_BET: '2', MAX_STAKE_ABS: '0', DAILY_STOP_LOSS_PCT: '5', WEEKLY_STOP_LOSS_PCT: '20', CONSECUTIVE_LOSS_PAUSE: '2', UNIT_VALUE: '25' }).risk;
  it('flat stake, caps, units', () => {
    const s = new Staking(Store.memory(), cfg());
    expect(s.stake()).toBe(20);
    expect(s.stake({ units: 2 })).toBe(50);
    expect(s.stake({ units: 10 })).toBe(60); // capped at 3× flat
    expect(s.stake({ amount: 35 })).toBe(35);
  });
  it('daily stop-loss and consecutive losses pause; resume resets', () => {
    const s = new Staking(Store.memory(), cfg());
    s.ensure();
    s.recordResult(-60);
    expect(() => s.checkGates()).toThrow(RiskBlocked);
    expect(s.status().paused).toBe(true);
    s.resume();
    const t = new Staking(Store.memory(), cfg());
    t.recordResult(-1);
    t.recordResult(-1);
    expect(() => t.checkGates()).toThrow(/consecutive/);
  });
  it('fixes betbot: the weekly baseline resets when the week changes', () => {
    let today = '2026-09-21';
    const store = Store.memory();
    const s = new Staking(store, cfg(), () => today);
    s.ensure(undefined, 1000);
    s.recordResult(-100);
    today = '2026-09-28'; // next Monday
    s.ensure();
    const st = s.status();
    expect(st.weekPnlPct).toBe(0);
    expect(st.balance).toBe(900);
    expect(weekStart('2026-09-27')).toBe('2026-09-21');
  });
});

describe('BotApiNotifier', () => {
  it('sends HTML cards with inline buttons and only obeys the admin chat', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const updates = [
      { update_id: 1, message: { message_id: 1, chat: { id: 999, type: 'private' }, text: '/hoy' } },
      { update_id: 2, message: { message_id: 2, chat: { id: 42, type: 'private' }, text: '/hoy' } },
      { update_id: 3, callback_query: { id: 'q', data: 'prep:b1', from: { id: 42 }, message: { chat: { id: 42 } } } },
    ];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init.body ?? '{}'));
      calls.push({ method, body });
      const result: unknown = method === 'getMe' ? { username: 'qb_bot' } : method === 'getUpdates' ? updates.splice(0) : true;
      if (method === 'getUpdates' && !(result as unknown[]).length) await new Promise((r) => setTimeout(r, 50));
      return { json: async () => ({ ok: true, result }) } as Response;
    }) as unknown as typeof fetch;
    const bot = new BotApiNotifier('T', '42', silentLogger, fakeFetch);
    const cmds: string[] = [];
    const btns: string[] = [];
    bot.onCommand((c) => { cmds.push(c.command); });
    bot.onButton((b) => { btns.push(b.data); });
    await bot.start();
    await bot.send('<b>hola</b>', [[{ text: '✅', data: 'prep:x' }]]);
    await new Promise((r) => setTimeout(r, 30));
    await bot.stop();
    expect(cmds).toEqual(['hoy']);
    expect(btns).toEqual(['prep:b1']);
    const sent = calls.find((c) => c.method === 'sendMessage' && c.body.chat_id === '42')!;
    expect(sent.body).toMatchObject({ parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '✅', callback_data: 'prep:x' }]] } });
    expect(calls.some((c) => c.method === 'sendMessage' && c.body.chat_id === 999)).toBe(true); // told its id, ignored
  });
});

describe('football ranking', () => {
  it('uses only observable signals, identifies leagues by country + name', () => {
    expect(leagueTier('Inglaterra', 'Premier League')).toBe(1);
    expect(leagueTier('Arabia Saudita', 'Premier League, Women')).toBeUndefined();
    expect(leagueTier('México', 'U21 Liga MX')).toBeUndefined();
    const big = rank({ id: 1, league: 'Liga MX', category: 'México', champId: 1, marketCount: 316, home: 'Atlante FC', away: 'Monterrey', top: true, highlight: true, favourite: true });
    expect(big.score).toBe(100);
    const small = rank({ id: 2, league: 'China League U20', category: 'China', champId: 2, marketCount: 20, home: 'Qingdao U20', away: 'Ningbo U20', menu: { cat: 30, champ: 1 } });
    expect(small.score).toBeLessThan(15);
    expect(small.flags).toContain('juvenil');
    expect(Object.keys(small.components)).not.toContain('top');
  });
});

describe('day log', () => {
  it('renders the daily summary', () => {
    const lines = dayLog({ day: '2026-09-25', received: 24, prepared: 19, parlays: 15, singles: 9, unavailable: 3, errors: 2, review: 0, placed: 0, rows: [] });
    expect(lines[0]).toBe('QUANTUMBET — 25 SEP 2026');
    expect(lines).toContain('Apuestas recibidas    24');
    expect(lines).toContain('Parlays               15');
  });
});

describe('Orchestrator + /remoto (2026-10-01)', () => {
  function setupRemote(ex: Extraction, quotes: BookQuote[]) {
    const store = Store.memory();
    const aliases = new AliasStore(store);
    aliases.seed(marketSeed());
    const bets = new BetStore(store);
    const tickets = new TicketStore(store);
    const app = loadAppConfig({ QB_VERIFY_MODE: 'off', MIN_CONFIDENCE_AUTO: '0.9' });
    const staking = new Staking(store, app.risk);
    const client = new FixtureClient();
    const index = buildIndex();
    const driver = new FakeDriver();
    const engine = new PlaydoitEngine(loadConfig({}, { optimisticAdd: false }), { client: client.asClient(), index, driver, logger: silentLogger, metrics: new MetricsSink(null), now, refresher: { warmUp: async () => {}, start() {}, stop() {}, ingestChamp: async () => 0 } });
    engine.events.on('result', (r, bet) => bet && bets.recordResult(bet, r));
    const notifier = new MemoryNotifier();
    const interpreter = new FakeInterpreter(ex);
    const resolver = { async resolveAll() { return quotes; } };
    const executor = { async prepareReal() { return quotes[0]!.result; }, async confirmPlacement() { return { placed: true, betResult: quotes[0]!.result }; } };
    const ticketFlow = new TicketFlow({ tickets, resolver, executor, staking, notifier, log: silentLogger });
    const o = new Orchestrator({ engine, bets, normalizer: new MarketNormalizer(aliases), staking, notifier, interpreter, cfg: app, log: silentLogger, ticketFlow, tickets });
    const unit = (text: string, id = 100): TipUnit => ({ channelId: '-1001234', channelName: 'Rey Analista', messageIds: [id], text, images: [], imagePaths: [], receivedAt: new Date().toISOString() });
    return { o, bets, tickets, notifier, unit };
  }

  function quote(price: number): BookQuote {
    return {
      book: 'playdoit',
      result: { requestId: 'r1', type: 'single', status: 'READY', legs: [{ index: 0, status: 'RESOLVED', resolved: { event: { id: 1, name: 'Monterrey vs Atlante', league: '', category: '', sportId: 1, startTime: '', isLive: false, home: 'Atlante', away: 'Monterrey', confidence: 1 }, market: { id: 1, typeId: 1, name: 'moneyline', period: 'full_game' }, selection: { oddId: 1, name: 'Monterrey', side: 'away', priceDecimal: price, priceAmerican: 100, oddStatus: 0 }, source: { event: 'index', market: 'details' } } }], failedLegs: [], warnings: [], timings: { totalMs: 1, stages: {}, breakdown: { networkMs: 0, waitMs: 0, interactionMs: 0, computeMs: 0 } }, attempts: { retries: 0, fallbacks: [] }, finishedAt: new Date().toISOString() },
    };
  }

  it('off by default: a high-confidence tip still auto-prepares as before (zero behaviour change)', async () => {
    const t = setupRemote(extraction([MTY]), [quote(2.0)]);
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    expect(t.bets.day().rows[0]!.status).toBe('READY');
    expect(t.notifier.last()).toMatch(/listo en el cupón/);
  });

  it('/remoto on: the same tip becomes a ticket instead of auto-preparing', async () => {
    const t = setupRemote(extraction([MTY]), [quote(2.0)]);
    await t.o.command('remoto', ['on'], async () => {});
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    expect(t.bets.day().rows[0]!.status).toBe('NEEDS_REVIEW');
    expect(t.notifier.last()).toContain('¿Cuánto apostamos?'); // single book -> straight to amount
    expect(t.notifier.last()).not.toMatch(/listo en el cupón/);
  });

  it('/remoto on, then the amount button routes through Orchestrator.button to TicketFlow and executes', async () => {
    const t = setupRemote(extraction([MTY]), [quote(2.0)]);
    await t.o.command('remoto', ['on'], async () => {});
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    const data = t.notifier.sent.at(-1)!.buttons?.flat().find((b) => b.data.startsWith('tkamt:'))?.data;
    expect(data).toBeTruthy();
    await t.notifier.press(data!); // success replies with a NEW message (the original ticket card is left as-is)
    expect(t.notifier.last()).toMatch(/Apostado de verdad|No se pudo colocar/);
  });

  it('/remoto off again restores normal auto-prepare', async () => {
    const t = setupRemote(extraction([MTY]), [quote(2.0)]);
    await t.o.command('remoto', ['on'], async () => {});
    await t.o.command('remoto', ['off'], async () => {});
    await t.o.handleUnit(t.unit('Monterrey ML +100'));
    expect(t.notifier.last()).toMatch(/listo en el cupón/);
  });
});

describe('picks de pago, incompletos y de deportes que no se apuestan: se registran pero no se avisan (2026-10-21)', () => {
  const n = new MarketNormalizer();
  const ctx = { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' };
  it('gancho de pago → NOT_A_BET «paid»', () => {
    expect(extractionToBet({ ...extraction([MTY]), is_paid_teaser: true }, n, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'paid' });
  });
  it('sin partido (el modelo lo marca y nadie está nombrado, o ninguna pierna lo dice) → «incomplete»', () => {
    const nadie = { ...MTY, home: null, away: null, participants: [], team: null, player: null };
    expect(extractionToBet({ ...extraction([nadie]), missing: ['event'] }, n, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete' });
    const sinPartido = { ...MTY, home: null, away: null, participants: [], team: null, player: null, event_text: null };
    expect(extractionToBet(extraction([sinPartido]), n, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'incomplete' });
  });
  it('esports / F1 sin deporte soportado → «unsupported»; un equipo de fútbol sin deporte sigue a revisión', () => {
    const lol = { ...MTY, sport: null, league: 'LoL LCS', home: 'Maryville University', away: 'Zeu5 Esports', market_text: 'Total de inhibidores' };
    expect(extractionToBet(extraction([lol]), n, ctx)).toMatchObject({ status: 'NOT_A_BET', ignore: 'unsupported' });
    expect(extractionToBet(extraction([{ ...MTY, sport: null }]), n, ctx).status).toBe('REVIEW');
  });
});

describe('ajustes tras medir con Gemini gratis (2026-10-21)', () => {
  const n = new MarketNormalizer();
  const ctx = { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' };
  it('un equipo nombrado sin rival NO es incompleto aunque el modelo diga missing: event', () => {
    const solo = { ...MTY, home: null, away: null, participants: [], team: 'Monterrey' };
    expect(extractionToBet({ ...extraction([solo]), missing: ['event'] }, n, ctx).status).not.toBe('NOT_A_BET');
  });
  it('una pierna de pádel/esports tumba la combinada; el 🎮 del mensaje también lo delata', () => {
    const padel = { ...MTY, sport: null, home: null, away: null, team: 'Fran Guerrero y Javi Leal' };
    expect(extractionToBet(extraction([MTY, padel]), n, { ...ctx, sourceText: 'Gana Monterrey + gana Fran Guerrero y Javi Leal, pádel' })).toMatchObject({ ignore: 'unsupported' });
    expect(extractionToBet(extraction([{ ...MTY, sport: null, team: 'Lyon' }]), n, { ...ctx, sourceText: 'GANA LYON STAKE 100. 🎮' })).toMatchObject({ ignore: 'unsupported' });
  });
});

describe('los avisos «No se reconoció» de las capturas del usuario (2026-10-21) ya no llegan', () => {
  const n = new MarketNormalizer();
  const ctx = { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' };
  const vacio = { ...MTY, home: null, away: null, participants: [], team: null, player: null, event_text: null };
  it('SISTEMA DE FÚTBOL: una pierna sin partido + otra «Liverpool» → incompleto, sin aviso', () => {
    expect(extractionToBet(extraction([vacio, { ...MTY, home: null, away: null, participants: ['Liverpool'], team: 'Liverpool' }]), n, ctx)).toMatchObject({ ignore: 'incomplete' });
  });
  it('«Aurora vs 9z» sin deporte ni liga (esports) → no se avisa', () => {
    expect(extractionToBet(extraction([{ ...MTY, sport: null, league: null, home: 'Aurora', away: '9z', team: 'Aurora' }]), n, ctx)).toMatchObject({ ignore: 'unsupported' });
  });
  it('rival vacío («Real Madrid» vs «») ya no rompe la validación', () => {
    const r = extractionToBet(extraction([{ ...MTY, home: 'Real Madrid', away: '', team: 'Real Madrid', selection_text: 'Real Madrid' }]), n, ctx);
    expect(r.reasons.join(' ')).not.toMatch(/String must contain/);
  });
});

describe('aprende por canal: sugiere silenciar el que casi nunca trae picks apostables (2026-10-21)', () => {
  it('10 ganchos de pago seguidos → una sola sugerencia con botón; el botón lo silencia en el plan del día', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { readPlan } = await import('../../src/config/day-plan.js');
    const t = setup({ ...extraction([MTY]), is_paid_teaser: true });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-mute-'));
    const app = loadAppConfig({});
    const o = new Orchestrator({ engine: t.engine, bets: t.bets, normalizer: new MarketNormalizer(t.aliases), staking: t.staking, notifier: t.notifier, interpreter: t.interpreter, cfg: app, log: silentLogger, plan: { dataDir, chats: () => [{ chat_id: '-1001234', title: 'Tips VIP', username: null, enabled: 1 }] } });
    for (let i = 0; i < 10; i++) await o.handleUnit({ ...t.unit(`STAKAZO ${i} en el VIP, plazas cerradas 🔒`, 500 + i), classified: true });
    const asks = t.notifier.sent.filter((m) => /¿Lo silencio\?/.test(m.text));
    expect(asks).toHaveLength(1);
    expect(asks[0]!.text).toMatch(/Tips VIP.*de pago/);
    const answers: string[] = [];
    await o.button('mute:-1001234', async (x) => { answers.push(x); }, async () => {});
    expect(answers[0]).toMatch(/silenciado/);
    expect(readPlan(dataDir).silenciados).toEqual(['-1001234']);
  });
});

describe('stakazos gratis, tratos y links de pago (LADY DOBLE LL, S.P.R.T.S APSTS — 2026-10-21)', () => {
  const n = new MarketNormalizer();
  const ctx = { requestId: 'x', receivedAt: '2026-01-01T00:00:00Z' };
  it('trato con el pick a la vista: se avisa (no es gancho) y la apuesta lleva deal «trato»', () => {
    const r = extractionToBet({ ...extraction([MTY]), is_paid_teaser: true, is_trato: true }, n, ctx);
    expect(r.status).not.toBe('NOT_A_BET');
    expect(r.bet?.meta?.deal).toBe('trato');
  });
  it('solo explica el trato o manda al link (sin pick) → pago, sin aviso', () => {
    expect(extractionToBet({ ...extraction([MTY]), is_paid_teaser: true }, n, ctx)).toMatchObject({ ignore: 'paid' });
  });
  it('la tarjeta de revisión dice que es trato', () => {
    const r = extractionToBet({ ...extraction([MTY]), is_trato: true }, n, ctx);
    expect(reviewLines(r.bet, []).join('\n')).toMatch(/🤝 Trato: gratis; si gana, piden pagar la siguiente/);
  });
});

describe('Orchestrator — the original pick above the alert, and the 👍/👎 training loop (2026-10-22)', () => {
  it('re-sends the channel message first, hangs the alert from it, and offers 👍/👎', async () => {
    const feedback = new FeedbackStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qb-fb-')), 'feedback.jsonl'));
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]), {}, { feedback });
    await t.o.handleUnit({ ...t.unit('Monterrey ML ¿+100?'), original: { text: 'Monterrey ML ¿+100? 🔥', photos: [] } });
    const [src, alert] = t.notifier.sent;
    expect(src!.text).toMatch(/^📨 Tips VIP\nMonterrey ML ¿\+100\? 🔥/);
    expect(alert!.replyTo).toBe(src!.id);
    expect(alert!.buttons!.at(-1)!.map((b) => b.text)).toEqual(['👍 Bien leído', '👎 Mal leído']);
    const id = alert!.buttons!.at(-1)![1]!.data.split(':')[2]!;

    await t.notifier.press(`ev:bad:${id}`);
    expect(t.notifier.last()).toMatch(/¿Qué estuvo mal\?/);
    await t.notifier.text('era Monterrey hándicap +0.5, no ganador');
    expect(t.notifier.last()).toMatch(/Corrección guardada/);
    expect(feedback.stats()).toEqual({ ok: 0, bad: 1 });
    expect(feedback.lessons()).toMatch(/Correcto \(según el usuario\): era Monterrey hándicap \+0\.5, no ganador/);

    // the next pick is read with that correction in the prompt
    await t.o.handleUnit({ ...t.unit('Otro pick', 101), original: { text: 'Otro pick', photos: [] } });
    expect(t.interpreter.inputs.at(-1)?.lessons).toMatch(/hándicap \+0\.5/);
  });

  it('without the store nothing changes: no 👍/👎 row', async () => {
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]));
    await t.o.handleUnit(t.unit('Monterrey ML ¿+100?'));
    expect(t.notifier.sent.at(-1)!.buttons!.flat().map((b) => b.text)).not.toContain('👍 Bien leído');
  });
});

describe('Orchestrator — /practicar (2026-10-22)', () => {
  it('replays today’s picks with the original above, stores them as pr-… and keeps them out of the day log', async () => {
    const feedback = new FeedbackStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qb-fb-')), 'feedback.jsonl'));
    const fetched: Array<[string, number]> = [];
    const practiceSource = { fetch: async (chatId: string, id: number) => { fetched.push([chatId, id]); return { text: 'Monterrey ML ¿+100? 🔥', photos: [] }; } };
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]), {}, { feedback, practiceSource });
    await t.o.handleUnit(t.unit('Monterrey ML ¿+100?', 555));
    const before = t.notifier.sent.length;
    await t.o.practice(5, async (x) => { await t.notifier.send(x); });
    expect(fetched).toEqual([['-1001234', 555]]);
    const replay = t.notifier.sent.slice(before);
    expect(replay[0]!.text).toMatch(/🎯 Práctica: repito 1 pick/);
    expect(replay[1]!.text).toMatch(/^📨 Tips VIP/);
    expect(replay[2]!.replyTo).toBe(replay[1]!.id);
    expect(replay[2]!.buttons!.at(-1)!.map((b) => b.data)).toEqual(['ev:ok:pr-tg1234-555', 'ev:bad:pr-tg1234-555']);
    expect(t.bets.get('pr-tg1234-555')).toBeTruthy();
    expect(t.bets.day().rows.map((r) => r.id)).toEqual(['tg1234-555']);
  });

  it('a specific pick by id (of any day): /practicar tg…-…', async () => {
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]), {}, { practiceSource: { fetch: async () => ({ text: 'Monterrey ML', photos: [] }) } });
    await t.o.handleUnit(t.unit('Monterrey ML ¿+100?', 777));
    await t.o.handleUnit(t.unit('Otro pick', 778));
    const before = t.notifier.sent.length;
    await t.o.practice(['tg1234-777'], async (x) => { await t.notifier.send(x); });
    expect(t.notifier.sent[before]!.text).toMatch(/repito 1 pick/);
    expect(t.bets.get('pr-tg1234-777')).toBeTruthy();
    expect(t.bets.get('pr-tg1234-778')).toBeUndefined();
  });

  it('in practice, what would be silenced is shown too (🔕), so the filter can be rated', async () => {
    const t = setup(extraction([], { is_bet: false }), {}, { practiceSource: { fetch: async () => ({ text: 'Buenos días', photos: [] }) } });
    t.bets.upsertRaw('tg1234-9', { status: 'IGNORED', summary: 'Pick de pago (no se avisa)', rawText: 'STAKAZO en el VIP', channel: 'Tips VIP', receivedAt: new Date().toISOString() });
    await t.o.practice(3, async (x) => { await t.notifier.send(x); });
    expect(t.notifier.sent.map((m) => m.text).join('\n')).toMatch(/🔕 No te avisaría/);
  });
});

describe('Orchestrator — bets armed from the page / API (2026-10-22)', () => {
  it('quiet: prepares and records, but sends no Telegram card (they do not come from a channel)', async () => {
    const t = setup(extraction([MTY]));
    const bet = extractionToBet(extraction([MTY]), new MarketNormalizer(t.aliases), { requestId: 'ui-1', receivedAt: new Date().toISOString() }).bet!;
    const before = t.notifier.sent.length;
    await t.o.prepare(bet, undefined, { quiet: true });
    expect(t.notifier.sent.length).toBe(before);
    expect(t.bets.get('ui-1')).toBeTruthy();
  });
});

describe('Orchestrator — the same pick twice (capture + text) is alerted once (audit 2026-10-22)', () => {
  it('second message with the same legs from the same channel within minutes: stored as repeated, no alert', async () => {
    const t = setup(extraction([{ ...MTY, ambiguity_reasons: ['momio ilegible'] }]));
    await t.o.handleUnit({ ...t.unit('Monterrey ML ¿+100?', 900), classified: true });
    const after1 = t.notifier.sent.length;
    await t.o.handleUnit({ ...t.unit('Monterrey ML ¿+100? (texto)', 901), classified: true });
    expect(t.notifier.sent.length).toBe(after1);
    expect(t.bets.get('tg1234-901')?.bet.summary).toMatch(/Repetido de tg1234-900/);
  });
});

describe('betSignature (repeated picks)', () => {
  it('«1X2 Real Madrid» in «Real Madrid vs RB Leipzig» = «Ganador Real Madrid» in «Real Madrid vs Leipzig»', () => {
    const mk = (away: string, kind: string) => ({ legs: [{ sport: 'soccer', event: { home: 'Real Madrid', away }, market: { kind, period: 'full_game' }, selection: { side: 'home' } }] }) as never;
    expect(betSignature(mk('RB Leipzig', 'match_result'))).toBe(betSignature(mk('Leipzig', 'moneyline')));
    expect(betSignature(mk('Leipzig', 'moneyline'))).not.toBe(betSignature({ legs: [{ sport: 'soccer', event: { home: 'Real Madrid', away: 'Leipzig' }, market: { kind: 'moneyline', period: 'full_game' }, selection: { side: 'away' } }] } as never));
  });
});

describe('toques repetidos (2026-11-09: «Reintentar» tocado varias veces → 3 tarjetas iguales)', () => {
  it('el mismo botón dentro de 20 s no repite la acción; los de patas del parlay sí alternan', async () => {
    const t = setup(extraction([MTY]));
    const o = new Orchestrator({ engine: t.engine, bets: t.bets, normalizer: new MarketNormalizer(t.aliases), staking: t.staking, notifier: t.notifier, interpreter: t.interpreter, cfg: loadAppConfig({}), log: silentLogger });
    const answers: string[] = [];
    const ans = async (x: string) => { answers.push(x); };
    await o.button('retry:nada', ans, async () => {});
    await o.button('retry:nada', ans, async () => {});
    expect(answers).toEqual(['No encontré esa apuesta', 'Ya lo estoy haciendo…']);
    await o.button('dlt:1:nada', ans, async () => {});
    await o.button('dlt:1:nada', ans, async () => {});
    expect(answers.filter((a) => a === 'Ya lo estoy haciendo…')).toHaveLength(1);
  });
});

describe('ráfaga de picks (MK BETS 3 en 1 min, 2026-11-09): con tarjeta de decisión solo se cotiza al llegar', () => {
  it('no se aparta el cupón (dryRun) y la tarjeta sale', async () => {
    const opts: Array<Record<string, unknown> | undefined> = [];
    const proposed: string[] = [];
    const decision = { propose: async (b: { requestId: string }) => { proposed.push(b.requestId); return true; }, button: async () => false };
    const t = setup(extraction([MTY]), {}, { decision: decision as never });
    const orig = t.engine.prepareBet.bind(t.engine);
    t.engine.prepareBet = (async (b: never, o?: Record<string, unknown>) => { opts.push(o); return orig(b, o as never); }) as never;
    await t.o.handleUnit({ ...t.unit('Monterrey gana +100', 701), classified: true });
    expect(opts[0]).toMatchObject({ dryRun: true });
    expect(proposed).toHaveLength(1);
  });
});

describe('BotApiNotifier: el mismo original no se manda dos veces', () => {
  it('dos envíos iguales (aunque vayan a la par) → una sola foto', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => { calls.push(url.split('/').pop()!); await new Promise((r) => setTimeout(r, 20)); return { json: async () => ({ ok: true, result: { message_id: 7 } }) } as Response; }) as unknown as typeof fetch;
    const bot = new BotApiNotifier('T', '42', silentLogger, fakeFetch);
    const src = { channel: 'MK BETS', text: undefined, photos: [{ data: Buffer.from('foto'), mediaType: 'image/jpeg' }] };
    const [a, b] = await Promise.all([bot.sendSource(src as never), bot.sendSource(src as never)]);
    expect(a).toBe('7');
    expect(b).toBe('7');
    expect(calls.filter((c) => c === 'sendPhoto')).toHaveLength(1);
    await bot.sendSource({ ...src, photos: [{ data: Buffer.from('otra'), mediaType: 'image/jpeg' }] } as never);
    expect(calls.filter((c) => c === 'sendPhoto')).toHaveLength(2);
  });
});

describe('Orchestrator — IA saturada y picks atorados (16–17 nov 2026)', () => {
  const saturated = () => new InterpretationError('Gemini API 503: {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}', 'api', { transient: true });
  /** El intérprete falla con 503 mientras `down` sea true. */
  function flaky(t: ReturnType<typeof setup>) {
    const ctl = { down: true, extracts: 0 };
    const real = t.interpreter.extract.bind(t.interpreter);
    t.interpreter.extract = async (i: TipInput) => { ctl.extracts++; if (ctl.down) throw saturated(); return real(i); };
    return ctl;
  }
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();

  it('con la IA saturada, los picks quedan en la cola (RECEIVED, no FAILED) con UN solo aviso para todos; al volver, se leen', async () => {
    const t = setup(extraction([MTY]));
    const ctl = flaky(t);
    for (const [n, id] of [[1, 501], [2, 502], [3, 503]] as const) await t.o.handleUnit({ ...t.unit(`Monterrey ML +100 1u #${n}`, id), classified: true });
    for (const id of [501, 502, 503]) {
      const row = t.bets.get(`tg1234-${id}`)!.bet;
      expect(row.status).toBe('RECEIVED');
      expect(row.error_code).toBe('LLM_RETRY');
      expect(row.summary).toMatch(/^IA saturada: reintento a las \d{2}:\d{2}$/);
    }
    expect(t.notifier.sent).toEqual([]); // ni un aviso por pick
    await t.o.flushLlmNotice();
    await t.o.flushLlmNotice();
    expect(t.notifier.sent).toHaveLength(1);
    expect(t.notifier.last()).toMatch(/3 picks sin leer por la IA saturada, reintento a las \d{2}:\d{2}/);
    // todavía no les toca
    expect(await t.o.retryLlmDue()).toBe(0);
    ctl.down = false;
    expect(await t.o.retryLlmDue(Date.now() + 3 * 60_000)).toBe(3);
    for (const id of [501, 502, 503]) expect(t.bets.get(`tg1234-${id}`)!.bet.status).not.toBe('RECEIVED');
    expect(t.o.llmPending).toBe(0);
    // todos leídos: no hay aviso de cierre (cada pick llegó con su alerta)
    expect(t.notifier.sent.filter((m) => /La IA volvió/.test(m.text))).toEqual([]);
  });

  it('si sigue saturada tras todas las rondas, queda como fallido y el cierre lo dice en un solo mensaje', async () => {
    const t = setup(extraction([MTY]), {}, { llmRetry: { delaysMs: [60_000] } });
    flaky(t);
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 510), classified: true });
    await t.o.flushLlmNotice();
    await t.o.retryLlmDue(Date.now() + 2 * 60_000);
    const row = t.bets.get('tg1234-510')!.bet;
    expect(row.status).toBe('FAILED');
    expect(row.error_code).toBe('INTERPRETATION');
    expect(t.notifier.sent.map((m) => m.text)).toEqual([expect.stringMatching(/1 pick sin leer/), expect.stringMatching(/La IA volvió a responder: 0 leídos; 1 sin poder leer/)]);
  });

  it('un pick que ya estaría atrasado (>90 min) para el reintento se marca STALE en vez de reintentarse', async () => {
    const t = setup(extraction([MTY]));
    const ctl = flaky(t);
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 520), classified: true, receivedAt: at(89) });
    const row = t.bets.get('tg1234-520')!.bet;
    expect(row).toMatchObject({ status: 'FAILED', error_code: 'STALE' });
    expect(t.o.llmPending).toBe(0);
    expect(ctl.extracts).toBe(1);
  });

  it('un reintento leído pasados 15 min llega como «Pick atrasado» (no se prepara solo)', async () => {
    const t = setup(extraction([MTY]));
    const ctl = flaky(t);
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 530), classified: true, receivedAt: at(14) });
    ctl.down = false;
    await t.o.retryLlmDue(Date.now() + 5 * 60_000);
    expect(t.driver.state.selections).toHaveLength(0);
    expect(t.bets.get('tg1234-530')!.bet).toMatchObject({ status: 'NEEDS_REVIEW', error_code: 'STALE' });
    expect(t.notifier.last()).toMatch(/🕒 Pick atrasado/);
  });

  it('un error de la API que NO es pasajero (400) sigue como antes: fallido, sin cola', async () => {
    const t = setup(extraction([MTY]));
    t.interpreter.extract = async () => { throw new InterpretationError('Gemini API 400: bad request', 'api'); };
    await t.o.handleUnit({ ...t.unit('Monterrey ML +100 1u', 540), classified: true });
    expect(t.bets.get('tg1234-540')!.bet).toMatchObject({ status: 'FAILED', error_code: 'INTERPRETATION' });
    expect(t.o.llmPending).toBe(0);
  });

  it('recupera los atorados en «Interpretando…» (una sola vez cada uno); los de más de 90 min quedan STALE sin gastar IA', async () => {
    const t = setup(extraction([MTY]));
    t.bets.upsertRaw('tg1234-601', { status: 'RECEIVED', summary: 'Interpretando…', rawText: 'Monterrey ML +100 1u', channel: 'Tips VIP', receivedAt: at(30) });
    t.bets.upsertRaw('tg1234-602', { status: 'RECEIVED', summary: 'Interpretando…', rawText: 'Monterrey ML +100 1u', channel: 'Tips VIP', receivedAt: at(5 * 60) });
    // recién recibido: todavía no está atorado
    expect(await t.o.recoverStuck()).toEqual({ reprocessed: 0, stale: 0 });
    const later = Date.now() + 11 * 60_000;
    expect(await t.o.recoverStuck({ now: later })).toEqual({ reprocessed: 1, stale: 1 });
    expect(t.interpreter.inputs.at(-1)!.transcript).toBe('Monterrey ML +100 1u');
    expect(t.interpreter.calls.filter((c) => c === 'extract')).toHaveLength(1);
    expect(t.bets.get('tg1234-601')!.bet).toMatchObject({ status: 'NEEDS_REVIEW', error_code: 'STALE' });
    expect(t.notifier.last()).toMatch(/🕒 Pick atrasado/);
    expect(t.driver.state.selections).toHaveLength(0);
    expect(t.bets.get('tg1234-602')!.bet).toMatchObject({ status: 'FAILED', error_code: 'STALE' });
    // se vuelve a atorar: no se insiste
    t.bets.upsertRaw('tg1234-601', { status: 'RECEIVED', summary: 'Interpretando…', rawText: 'Monterrey ML +100 1u', channel: 'Tips VIP', receivedAt: at(30) });
    await t.o.recoverStuck({ now: later + 11 * 60_000 });
    expect(t.interpreter.calls.filter((c) => c === 'extract')).toHaveLength(1);
    expect(t.bets.get('tg1234-601')!.bet).toMatchObject({ status: 'FAILED', error_code: 'STUCK' });
  });

  it('con límite por pasada: los demás esperan a la siguiente', async () => {
    const t = setup(extraction([MTY]));
    for (const id of [611, 612, 613]) t.bets.upsertRaw(`tg1234-${id}`, { status: 'RECEIVED', summary: 'Interpretando…', rawText: `Monterrey ML +100 1u #${id}`, channel: 'Tips VIP', receivedAt: at(20) });
    expect(await t.o.recoverStuck({ now: Date.now() + 11 * 60_000, limit: 2 })).toEqual({ reprocessed: 2, stale: 0 });
    expect(await t.o.recoverStuck({ now: Date.now() + 11 * 60_000, limit: 2 })).toEqual({ reprocessed: 1, stale: 0 });
  });

  it('un pick ya leído que se quedó a medio preparar pasa a revisión con su tarjeta, sin volver a llamar a la IA', async () => {
    const t = setup(extraction([MTY]));
    await t.o.handleUnit(t.unit('Monterrey ML +100 1u', 620));
    const extracts = t.interpreter.calls.filter((c) => c === 'extract').length;
    t.bets.setStatus('tg1234-620', 'RECEIVED');
    expect(await t.o.recoverStuck({ now: Date.now() + 11 * 60_000 })).toEqual({ reprocessed: 1, stale: 0 });
    expect(t.interpreter.calls.filter((c) => c === 'extract')).toHaveLength(extracts);
    expect(t.bets.get('tg1234-620')!.bet).toMatchObject({ status: 'NEEDS_REVIEW', error_code: 'STALE' });
    expect(t.notifier.last()).toMatch(/🕒 Pick atrasado/);
  });
});
