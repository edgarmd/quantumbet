/**
 * Bankroll and risk limits (ported from betbot/staking.py).
 *
 * Deliberately flat staking: a fixed % of the bankroll (or the tip's units × unit value), always
 * under hard caps — never martingale / loss chasing. Gates (manual pause, daily/weekly stop-loss,
 * consecutive losses) decide whether a bet may be prepared at all.
 *
 * Fix vs betbot: the weekly baseline now really resets when the ISO week changes.
 */
import type { AppConfig } from '../config/app-config.js';
import type { Store } from '../store/db.js';
import { localDay } from '../store/db.js';

export class RiskBlocked extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Row {
  bookmaker: string;
  date: string;
  week_start_date: string;
  day_start_balance: number;
  week_start_balance: number;
  current_balance: number;
  consecutive_losses: number;
  paused: number;
  paused_reason: string | null;
}

/** Monday (YYYY-MM-DD) of the week containing `day`. */
export function weekStart(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export class Staking {
  constructor(private readonly store: Store, private readonly cfg: AppConfig['risk'], private readonly today: () => string = () => localDay()) {}

  private row(bookmaker: string): Row | undefined {
    return this.store.get<Row>('SELECT * FROM bankroll_ledger WHERE bookmaker = ?', bookmaker);
  }

  private update(bookmaker: string, fields: Partial<Row>): void {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.store.run(`UPDATE bankroll_ledger SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE bookmaker = ?`, ...keys.map((k) => (fields as Record<string, unknown>)[k]), bookmaker);
  }

  /** Initialize / roll over day and week; sync with the live balance when known. Returns the bankroll. */
  ensure(bookmaker = this.cfg.bookmaker, liveBalance?: number): number {
    const today = this.today();
    let r = this.row(bookmaker);
    if (!r) {
      const start = liveBalance ?? this.cfg.bankrollFallback;
      this.store.run(
        'INSERT INTO bankroll_ledger (bookmaker, date, week_start_date, day_start_balance, week_start_balance, current_balance, consecutive_losses, paused) VALUES (?, ?, ?, ?, ?, ?, 0, 0)',
        bookmaker, today, weekStart(today), start, start, start,
      );
      r = this.row(bookmaker)!;
    }
    if (r.date !== today) {
      const cur = liveBalance ?? r.current_balance;
      const fields: Partial<Row> = { date: today, day_start_balance: cur, current_balance: cur };
      if (weekStart(today) !== r.week_start_date) Object.assign(fields, { week_start_date: weekStart(today), week_start_balance: cur });
      this.update(bookmaker, fields);
      r = this.row(bookmaker)!;
    }
    if (liveBalance !== undefined && Math.abs(liveBalance - r.current_balance) > 0.01) {
      this.update(bookmaker, { current_balance: liveBalance });
      r = this.row(bookmaker)!;
    }
    return r.current_balance;
  }

  /** Throws RiskBlocked when no new bet should be prepared. */
  checkGates(bookmaker = this.cfg.bookmaker): void {
    this.ensure(bookmaker);
    const r = this.row(bookmaker)!;
    if (r.paused) throw new RiskBlocked(`paused: ${r.paused_reason ?? 'manual'}`);
    const dayPct = ((r.current_balance - r.day_start_balance) / r.day_start_balance) * 100;
    const weekPct = ((r.current_balance - r.week_start_balance) / r.week_start_balance) * 100;
    if (dayPct <= -this.cfg.dailyStopLossPct) this.block(bookmaker, `daily stop-loss reached (${dayPct.toFixed(1)}%)`);
    if (weekPct <= -this.cfg.weeklyStopLossPct) this.block(bookmaker, `weekly stop-loss reached (${weekPct.toFixed(1)}%)`);
    if (r.consecutive_losses >= this.cfg.consecutiveLossPause) this.block(bookmaker, `${r.consecutive_losses} consecutive losses — paused for human review`);
  }

  private block(bookmaker: string, reason: string): never {
    this.pause(bookmaker, reason);
    throw new RiskBlocked(reason);
  }

  /**
   * Stake for a bet: explicit amount from the tip, or units × unit value, or flat % of the bankroll;
   * always capped by MAX_STAKE_ABS and by the flat % × 3 (a tip cannot size itself out of limits).
   */
  stake(opts: { amount?: number; units?: number; bookmaker?: string; liveBalance?: number } = {}): number {
    const bm = opts.bookmaker ?? this.cfg.bookmaker;
    const bankroll = this.ensure(bm, opts.liveBalance);
    this.checkGates(bm);
    const flat = (bankroll * this.cfg.stakePctPerBet) / 100;
    let s = flat;
    if (opts.amount && opts.amount > 0) s = opts.amount;
    else if (opts.units && opts.units > 0 && this.cfg.unitValue > 0) s = opts.units * this.cfg.unitValue;
    s = Math.min(s, flat * 3);
    if (this.cfg.maxStakeAbs > 0) s = Math.min(s, this.cfg.maxStakeAbs);
    s = Math.round(s * 100) / 100;
    if (s <= 0) throw new RiskBlocked('computed stake is ≤ 0 (bankroll exhausted or misconfigured)');
    return s;
  }

  pause(bookmaker = this.cfg.bookmaker, reason = 'paused manually (qb pause / /pausar)'): void {
    this.ensure(bookmaker);
    this.update(bookmaker, { paused: 1, paused_reason: reason });
  }

  resume(bookmaker = this.cfg.bookmaker): void {
    this.ensure(bookmaker);
    this.update(bookmaker, { paused: 0, paused_reason: null, consecutive_losses: 0 });
  }

  /** Settled result (manual or future results checker). */
  recordResult(pnl: number, bookmaker = this.cfg.bookmaker): void {
    this.ensure(bookmaker);
    const r = this.row(bookmaker)!;
    const consecutive = pnl < 0 ? r.consecutive_losses + 1 : 0;
    this.update(bookmaker, { current_balance: r.current_balance + pnl, consecutive_losses: consecutive });
    if (consecutive >= this.cfg.consecutiveLossPause) this.pause(bookmaker, `${consecutive} consecutive losses`);
  }

  status(bookmaker = this.cfg.bookmaker) {
    this.ensure(bookmaker);
    const r = this.row(bookmaker)!;
    return {
      bookmaker,
      balance: r.current_balance,
      dayPnlPct: ((r.current_balance - r.day_start_balance) / r.day_start_balance) * 100,
      weekPnlPct: ((r.current_balance - r.week_start_balance) / r.week_start_balance) * 100,
      consecutiveLosses: r.consecutive_losses,
      paused: !!r.paused,
      pausedReason: r.paused_reason,
    };
  }
}

/** "$200", "200 MXN", "stake 2u", "2 unidades" → amount / units. */
export function parseStake(raw: string | null | undefined, units?: number | null): { amount?: number; units?: number } {
  if (units && units > 0) return { units };
  if (!raw) return {};
  const s = raw.toLowerCase().replace(',', '.');
  const u = s.match(/(\d+(?:\.\d+)?)\s*(u|unidad|unidades|units?|stake)\b/) ?? s.match(/\bstake\s*(\d+(?:\.\d+)?)/);
  if (u) return { units: Number(u[1]) };
  const a = s.match(/\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(mxn|pesos)/);
  if (a) return { amount: Number(a[1] ?? a[2]) };
  return {};
}
