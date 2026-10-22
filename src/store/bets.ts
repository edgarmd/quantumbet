import { legEventText, type Bet } from '../model/bet.js';
import { selectionLabel, KIND_LABEL, type MarketKind } from '../model/market.js';
import type { BetResult } from '../model/result.js';
import type { Store } from './db.js';
import { localDay, nowIso } from './db.js';

/**
 * Bet lifecycle as recorded:
 *   RECEIVED → (NEEDS_REVIEW | UNRECOGNIZED | IGNORED | RISK_BLOCKED)
 *            → READY | UNAVAILABLE | REJECTED | FAILED
 *   READY    → PLACED (human placed it) | DISMISSED | EXPIRED | CHANGED | RELEASED
 */
export type BetRecordStatus =
  | 'RECEIVED' | 'NEEDS_REVIEW' | 'UNRECOGNIZED' | 'IGNORED' | 'RISK_BLOCKED'
  | 'READY' | 'UNAVAILABLE' | 'REJECTED' | 'FAILED'
  | 'PLACED' | 'DISMISSED' | 'EXPIRED' | 'CHANGED' | 'RELEASED'
  /** Pick leído DESPUÉS (relectura del historial para la trazabilidad): nunca se ofreció ni se armó. */
  | 'HISTORIC';

export interface BetRow {
  id: string;
  created_at: string;
  updated_at: string;
  day: string;
  status: BetRecordStatus;
  type: 'single' | 'parlay';
  legs_count: number;
  source_channel: string | null;
  source_message_ids: string | null;
  raw_text: string | null;
  image_paths: string | null;
  confidence: number | null;
  stake: number | null;
  tip_odds: number | null;
  combined_odds: number | null;
  error_code: string | null;
  error_message: string | null;
  error_leg: number | null;
  prepare_ms: number | null;
  e2e_ms: number | null;
  ready_at: string | null;
  closed_at: string | null;
  summary: string | null;
  data_json: string;
  placed_book: string | null;
  result: string | null;
  result_source: string | null;
  settled_at: string | null;
  starts_at: string | null;
}

/** One bet as the `apuestas` listado shows it. */
export interface BetListRow {
  id: string;
  channel: string;
  title: string;
  price: number | null;
  startsAt: string | null;
  status: BetRecordStatus;
  placedBook: string | null;
  result: 'won' | 'lost' | 'void' | null;
}

export interface LegRow {
  bet_id: string;
  idx: number;
  sport: string;
  league: string | null;
  event_text: string | null;
  market_kind: string | null;
  period: string | null;
  side: string | null;
  line: number | null;
  team: string | null;
  player: string | null;
  value: string | null;
  raw_market: string | null;
  raw_selection: string | null;
  tip_odds: number | null;
  status: string | null;
  event_id: number | null;
  event_name: string | null;
  market_type_id: number | null;
  market_name: string | null;
  odd_id: number | null;
  odd_name: string | null;
  price: number | null;
  error_code: string | null;
  error_message: string | null;
  availability_json: string | null;
  normalization_source: string | null;
}

export interface DaySummary {
  day: string;
  received: number;
  prepared: number;
  parlays: number;
  singles: number;
  unavailable: number;
  errors: number;
  review: number;
  placed: number;
  rows: BetRow[];
}

const PREPARED: BetRecordStatus[] = ['READY', 'PLACED', 'DISMISSED', 'EXPIRED', 'CHANGED', 'RELEASED'];

/** One-line description used by the daily log: "Parlay 3 selecciones" / "Single — Over 2.5". */
export function betSummary(bet: Pick<Bet, 'type' | 'legs'>): string {
  if (bet.type === 'parlay') return `Parlay ${bet.legs.length} selecciones`;
  const l = bet.legs[0]!;
  const sel = selectionLabel(l.market.kind, l.selection) || KIND_LABEL[l.market.kind as MarketKind];
  return `Single — ${sel}`;
}

/** Short title of a bet for the listados: the resolved event when we have it, else the tipster text. */
export function betTitle(b: Pick<BetRow, 'summary' | 'type' | 'legs_count'>, legEvent?: string | null): string {
  if (legEvent) return b.type === 'parlay' ? `Parlay ${b.legs_count} — ${legEvent}…` : legEvent;
  return b.summary ?? 'Apuesta';
}

export class BetStore {
  constructor(private readonly store: Store) {}

  /** Insert or refresh a bet as received/interpreted (before the engine runs). */
  upsert(bet: Bet, status: BetRecordStatus, extra: Partial<Pick<BetRow, 'error_code' | 'error_message' | 'confidence' | 'source_channel'>> = {}): void {
    const now = nowIso();
    const createdAt = bet.receivedAt ?? now;
    this.store.run(
      `INSERT INTO bets (id, created_at, updated_at, day, status, type, legs_count, source_channel, source_message_ids, raw_text, image_paths, confidence, stake, tip_odds, error_code, error_message, summary, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, status = excluded.status, type = excluded.type, legs_count = excluded.legs_count,
         confidence = COALESCE(excluded.confidence, confidence), stake = COALESCE(excluded.stake, stake), tip_odds = COALESCE(excluded.tip_odds, tip_odds),
         error_code = excluded.error_code, error_message = excluded.error_message, summary = excluded.summary, data_json = excluded.data_json,
         raw_text = COALESCE(excluded.raw_text, raw_text), image_paths = COALESCE(excluded.image_paths, image_paths)`,
      bet.requestId, createdAt, now, localDay(createdAt), status, bet.type, bet.legs.length, extra.source_channel ?? bet.source?.channel ?? null,
      bet.source?.messageIds ?? null, bet.source?.rawText ?? null, bet.source?.imagePaths ?? null, extra.confidence ?? bet.meta?.confidence ?? null,
      bet.stake?.amount ?? null, bet.odds ? oddsDecimal(bet.odds) : null, extra.error_code ?? null, extra.error_message ?? null, betSummary(bet), JSON.stringify({ bet }),
    );
    this.writeLegs(bet, undefined);
  }

  /** Record an unparseable / ignored message too, so the day log shows everything that arrived. */
  upsertRaw(id: string, e: { status: BetRecordStatus; type?: 'single' | 'parlay'; legs?: number; summary: string; rawText?: string; channel?: string; error?: { code: string; message: string }; receivedAt?: string; data?: unknown }): void {
    const now = nowIso();
    const createdAt = e.receivedAt ?? now;
    this.store.run(
      `INSERT INTO bets (id, created_at, updated_at, day, status, type, legs_count, source_channel, raw_text, error_code, error_message, summary, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, status = excluded.status, error_code = excluded.error_code, error_message = excluded.error_message, summary = excluded.summary, data_json = excluded.data_json`,
      id, createdAt, now, localDay(createdAt), e.status, e.type ?? 'single', e.legs ?? 0, e.channel ?? null, e.rawText ?? null, e.error?.code ?? null, e.error?.message ?? null, e.summary, JSON.stringify(e.data ?? {}),
    );
  }

  /** Record the engine outcome (BetResult) for a bet. */
  recordResult(bet: Bet, r: BetResult): void {
    const now = nowIso();
    const status: BetRecordStatus = r.status;
    const e2e = r.timings.receivedToReadyMs ?? null;
    const prev = this.store.get<{ data_json: string }>('SELECT data_json FROM bets WHERE id = ?', bet.requestId);
    const data = { ...(prev ? JSON.parse(prev.data_json) : {}), bet, result: r };
    if (!prev) this.upsert(bet, status);
    this.store.run(
      `UPDATE bets SET status = ?, updated_at = ?, combined_odds = ?, error_code = ?, error_message = ?, error_leg = ?, prepare_ms = ?, e2e_ms = ?,
         ready_at = CASE WHEN ? = 'READY' THEN ? ELSE ready_at END, stake = COALESCE(?, stake), data_json = ? WHERE id = ?`,
      status, now, r.combined?.priceDecimal ?? (r.legs.length === 1 ? r.legs[0]?.resolved?.selection.priceDecimal ?? null : null),
      r.error?.code ?? null, r.error?.message ?? null, r.error?.leg ?? (r.failedLegs.length === 1 && r.legs.length > 1 ? r.failedLegs[0] : null),
      r.timings.totalMs, e2e, status, now, r.stake ?? null, JSON.stringify(data), bet.requestId,
    );
    const start = r.legs.map((l) => l.resolved?.event.startTime).find((x) => x && Date.parse(x) > 0);
    if (start) this.store.run('UPDATE bets SET starts_at = COALESCE(starts_at, ?) WHERE id = ?', start, bet.requestId);
    this.writeLegs(bet, r);
  }

  private writeLegs(bet: Bet, r: BetResult | undefined): void {
    this.store.run('DELETE FROM bet_legs WHERE bet_id = ?', bet.requestId);
    bet.legs.forEach((l, i) => {
      const o = r?.legs[i];
      const res = o?.resolved;
      this.store.run(
        `INSERT INTO bet_legs (bet_id, idx, sport, league, event_text, market_kind, period, side, line, team, player, value, raw_market, raw_selection, tip_odds, status,
           event_id, event_name, market_type_id, market_name, odd_id, odd_name, price, error_code, error_message, availability_json, normalization_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bet.requestId, i, l.sport, l.league ?? null, legEventText(l), l.market.kind, l.market.period, l.selection.side ?? null, l.selection.line ?? null,
        l.selection.team ?? null, l.selection.player ?? l.market.player ?? null, l.selection.value ?? null, l.raw?.market ?? null, l.raw?.selection ?? null,
        l.odds ? oddsDecimal(l.odds) : null, o?.status ?? null, res?.event.id ?? o?.event?.id ?? null, res?.event.name ?? o?.event?.name ?? null,
        res?.market.typeId ?? null, res?.market.name ?? null, res?.selection.oddId ?? null, res?.selection.name ?? null, res?.selection.priceDecimal ?? null,
        o?.error?.code ?? null, o?.error?.message ?? null, o?.availability ? JSON.stringify(o.availability) : null, l.normalization?.source ?? null,
      );
    });
  }

  setStatus(id: string, status: BetRecordStatus, note?: string): void {
    const now = nowIso();
    const closing = ['PLACED', 'DISMISSED', 'EXPIRED', 'CHANGED', 'RELEASED'].includes(status);
    this.store.run(`UPDATE bets SET status = ?, updated_at = ?${closing ? ', closed_at = ?' : ''} WHERE id = ?`, ...(closing ? [status, now, now, id] : [status, now, id]));
    if (note) this.log(id, `status:${status}`, { note });
  }

  log(betId: string | null, stage: string, detail: unknown): void {
    this.store.defer(() => this.store.run('INSERT INTO actions_log (bet_id, ts, stage, detail_json) VALUES (?, ?, ?, ?)', betId, nowIso(), stage, JSON.stringify(detail ?? null)));
  }

  /** Exact id; `allowPrefix` (CLI convenience) accepts an unambiguous id prefix. */
  get(id: string, opts: { allowPrefix?: boolean } = {}): { bet: BetRow; legs: LegRow[]; actions: Array<{ ts: string; stage: string; detail_json: string }> } | undefined {
    this.store.flush();
    let bet = this.store.get<BetRow>('SELECT * FROM bets WHERE id = ?', id);
    if (!bet && opts.allowPrefix) {
      const rows = this.store.all<BetRow>('SELECT * FROM bets WHERE id LIKE ? ORDER BY created_at DESC LIMIT 2', `${id.replace(/[%_]/g, '')}%`);
      if (rows.length === 1) bet = rows[0];
    }
    if (!bet) return undefined;
    return {
      bet,
      legs: this.store.all<LegRow>('SELECT * FROM bet_legs WHERE bet_id = ? ORDER BY idx', bet.id),
      actions: this.store.all('SELECT ts, stage, detail_json FROM actions_log WHERE bet_id = ? ORDER BY id', bet.id),
    };
  }

  /** Everything the day log needs in one indexed query. */
  day(day = localDay()): DaySummary {
    this.store.flush();
    const rows = this.store.all<BetRow>(`SELECT * FROM bets WHERE day = ? AND id NOT LIKE 'pr-%' ORDER BY created_at`, day);
    const bets = rows.filter((r) => r.status !== 'IGNORED');
    const s: DaySummary = { day, received: bets.length, prepared: 0, parlays: 0, singles: 0, unavailable: 0, errors: 0, review: 0, placed: 0, rows };
    for (const r of bets) {
      if (r.type === 'parlay') s.parlays++;
      else if (r.legs_count > 0) s.singles++;
      if (PREPARED.includes(r.status)) s.prepared++;
      if (r.status === 'PLACED') s.placed++;
      if (r.status === 'UNAVAILABLE' || r.status === 'REJECTED') s.unavailable++;
      if (r.status === 'FAILED' || r.status === 'UNRECOGNIZED' || r.status === 'RISK_BLOCKED') s.errors++;
      if (r.status === 'NEEDS_REVIEW') s.review++;
    }
    return s;
  }

  failed(day = localDay()): Array<{ bet: BetRow; legs: LegRow[] }> {
    this.store.flush();
    const bets = this.store.all<BetRow>("SELECT * FROM bets WHERE day = ? AND id NOT LIKE 'pr-%' AND status IN ('UNAVAILABLE','REJECTED','FAILED','UNRECOGNIZED','NEEDS_REVIEW','RISK_BLOCKED') ORDER BY created_at", day);
    return bets.map((bet) => ({ bet, legs: this.store.all<LegRow>('SELECT * FROM bet_legs WHERE bet_id = ? ORDER BY idx', bet.id) }));
  }

  /** Bets between two local days (inclusive), ordered by channel then time — for the listados. */
  listView(fromDay: string, toDay: string = fromDay): BetListRow[] {
    this.store.flush();
    const rows = this.store.all<BetRow & { leg_event: string | null; leg_price: number | null; leg_start: string | null }>(
      `SELECT b.*, l.event_name AS leg_event, l.price AS leg_price, e.start_time AS leg_start
         FROM bets b
         LEFT JOIN bet_legs l ON l.bet_id = b.id AND l.idx = 0
         LEFT JOIN events e ON e.event_id = l.event_id
        WHERE b.day >= ? AND b.day <= ? AND b.status != 'IGNORED' AND b.id NOT LIKE 'pr-%'
        ORDER BY COALESCE(b.source_channel, ''), b.created_at`,
      fromDay, toDay,
    );
    return rows.map((r) => ({
      id: r.id,
      channel: r.source_channel ?? 'sin canal',
      title: betTitle(r, r.leg_event),
      price: r.combined_odds ?? r.leg_price ?? r.tip_odds ?? null,
      startsAt: r.starts_at ?? r.leg_start ?? null,
      status: r.status,
      placedBook: r.placed_book ?? (r.status === 'PLACED' ? 'playdoit' : null),
      result: (r.result as BetListRow['result']) ?? null,
    }));
  }

  /** Mark a bet as really placed by the bot in a book (idempotent). */
  setPlaced(id: string, book: string): void {
    this.store.run('UPDATE bets SET placed_book = ?, status = ?, updated_at = ?, closed_at = COALESCE(closed_at, ?) WHERE id = ?', book, 'PLACED', nowIso(), nowIso(), id);
  }

  /** Record a settled result (won/lost/void) and where it came from (e.g. "web"). */
  setResult(id: string, result: 'won' | 'lost' | 'void', source: string): void {
    this.store.run('UPDATE bets SET result = ?, result_source = ?, settled_at = ? WHERE id = ?', result, source, nowIso(), id);
  }

  setStartsAt(id: string, startsAt: string): void {
    this.store.run('UPDATE bets SET starts_at = COALESCE(starts_at, ?) WHERE id = ?', startsAt, id);
  }

  /** Bets whose event already ended, not placed by the bot and not yet settled — to verify externally. */
  pendingVerification(beforeIso: string, limit = 50): BetListRow[] {
    this.store.flush();
    const rows = this.store.all<BetRow & { leg_event: string | null; leg_price: number | null; leg_start: string | null }>(
      `SELECT b.*, l.event_name AS leg_event, l.price AS leg_price, e.start_time AS leg_start
         FROM bets b
         LEFT JOIN bet_legs l ON l.bet_id = b.id AND l.idx = 0
         LEFT JOIN events e ON e.event_id = l.event_id
        WHERE b.status != 'IGNORED' AND b.id NOT LIKE 'pr-%' AND b.result IS NULL AND b.placed_book IS NULL
          AND COALESCE(b.starts_at, e.start_time) IS NOT NULL AND COALESCE(b.starts_at, e.start_time) < ?
        ORDER BY COALESCE(b.starts_at, e.start_time) DESC LIMIT ?`,
      beforeIso, limit,
    );
    return rows.map((r) => ({ id: r.id, channel: r.source_channel ?? 'sin canal', title: betTitle(r, r.leg_event), price: r.combined_odds ?? r.leg_price ?? null, startsAt: r.starts_at ?? r.leg_start ?? null, status: r.status, placedBook: null, result: null }));
  }

  /** Los últimos picks de un día que vale la pena repasar en `/practicar` (sin los mensajes que no eran pick ni las prácticas). */
  practiceCandidates(day: string, limit: number): BetRow[] {
    this.store.flush();
    return this.store.all<BetRow>(`SELECT * FROM bets WHERE day = ? AND id NOT LIKE 'pr-%' AND status != 'RECEIVED' AND COALESCE(summary, '') != 'Mensaje sin apuesta' AND raw_text IS NOT NULL ORDER BY created_at DESC LIMIT ?`, day, limit).reverse();
  }

  /** Picks puntuales para `/practicar <id>` (sin prácticas). */
  practiceByIds(ids: string[]): BetRow[] {
    this.store.flush();
    return ids.flatMap((id) => this.store.all<BetRow>(`SELECT * FROM bets WHERE id = ? AND raw_text IS NOT NULL`, id));
  }

  /** Últimos picks interpretados de un canal (sin los que siguen «Interpretando…»), para medir si el canal vale la pena. */
  channelRecent(channel: string, limit = 12): Array<Pick<BetRow, 'status' | 'summary' | 'error_code'>> {
    this.store.flush();
    return this.store.all(`SELECT status, summary, error_code FROM bets WHERE source_channel = ? AND status != 'RECEIVED' AND id NOT LIKE 'pr-%' ORDER BY created_at DESC LIMIT ?`, channel, limit);
  }

  recent(limit = 20): BetRow[] {
    this.store.flush();
    return this.store.all<BetRow>('SELECT * FROM bets ORDER BY created_at DESC LIMIT ?', limit);
  }
}

function oddsDecimal(o: { format: 'american' | 'decimal'; value: number }): number {
  return o.format === 'decimal' ? o.value : o.value > 0 ? 1 + o.value / 100 : 1 + 100 / Math.abs(o.value);
}
