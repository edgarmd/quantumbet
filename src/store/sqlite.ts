/**
 * Loads node:sqlite (built into Node ≥ 22.5) lazily and without the ExperimentalWarning noise.
 * Isolated here on purpose: if node:sqlite ever becomes a problem, this is the only file that changes
 * (better-sqlite3 exposes the same synchronous prepare/run/get/all shape).
 */
import { createRequire } from 'node:module';

export interface Statement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

let ctor: (new (path: string) => Database) | undefined;

export function openDatabase(file: string): Database {
  if (!ctor) {
    const orig = process.emitWarning;
    process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
      if (String((w as Error)?.message ?? w).includes('SQLite')) return;
      return (orig as (...a: unknown[]) => void).call(process, w, ...rest);
    }) as typeof process.emitWarning;
    try {
      ctor = (createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => Database }).DatabaseSync;
    } finally {
      process.emitWarning = orig;
    }
  }
  return new ctor(file);
}
