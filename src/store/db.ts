import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './migrations.js';
import { openDatabase, type Database, type Statement } from './sqlite.js';

/**
 * Single SQLite database for the whole system (WAL: the CLI reads while `qb run` writes).
 * Statements are cached; `defer()` queues writes that must stay off the critical path and flushes
 * them in one transaction on the next macrotask.
 */
export class Store {
  readonly db: Database;
  readonly file: string;
  private readonly stmts = new Map<string, Statement>();
  private queue: Array<() => void> = [];
  private scheduled = false;
  private closed = false;

  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = openDatabase(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  /** Open an in-memory store (tests). */
  static memory(): Store {
    return new Store(':memory:');
  }

  get version(): number {
    return Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  }

  private migrate(): void {
    const v = this.version;
    for (let i = v; i < MIGRATIONS.length; i++) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[i]!);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  }

  stmt(sql: string): Statement {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  run(sql: string, ...params: unknown[]) {
    return this.stmt(sql).run(...params.map(bind));
  }

  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.stmt(sql).get(...params.map(bind)) as T | undefined;
  }

  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.stmt(sql).all(...params.map(bind)) as T[];
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Queue a write to run later in a batched transaction (never blocks the caller). */
  defer(fn: () => void): void {
    if (this.closed) return;
    this.queue.push(fn);
    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => this.flush());
    }
  }

  /** Run every queued write now (also used before reads that must see them, and on shutdown). */
  flush(): void {
    this.scheduled = false;
    if (!this.queue.length || this.closed) return;
    const q = this.queue;
    this.queue = [];
    try {
      this.tx(() => { for (const fn of q) fn(); });
    } catch {
      // one bad write must not lose the batch: retry one by one, skipping failures
      for (const fn of q) { try { fn(); } catch { /* dropped */ } }
    }
  }

  close(): void {
    this.flush();
    this.closed = true;
    this.db.close();
  }
}

/** node:sqlite binds only null/number/bigint/string/Uint8Array. */
function bind(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}

/** Local calendar day (YYYY-MM-DD) in the operator's time zone. */
export function localDay(d: Date | number | string = new Date(), timeZone = process.env.QB_TIMEZONE || 'America/Mexico_City'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
}

/** Local HH:MM in the operator's time zone. */
export function localTime(d: Date | number | string, timeZone = process.env.QB_TIMEZONE || 'America/Mexico_City'): string {
  return new Intl.DateTimeFormat('es-MX', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
}

export const nowIso = () => new Date().toISOString();
