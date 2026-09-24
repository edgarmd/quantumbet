import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function clock(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
  /** Raw pre-formatted line (used by Trace). */
  line(text: string): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  dir?: string | null;
  console?: boolean;
}

/** Minimal dependency-free logger: human console lines + JSONL file per day. */
export function createLogger(opts: LoggerOptions = {}): Logger {
  const level = opts.level ?? 'info';
  const toConsole = opts.console ?? true;
  const dir = opts.dir ?? null;
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const file = () => (dir ? path.join(dir, `engine-${new Date().toISOString().slice(0, 10)}.log`) : null);

  const emit = (lvl: LogLevel, msg: string, data?: Record<string, unknown>) => {
    if (ORDER[lvl] < ORDER[level]) return;
    const now = new Date();
    if (toConsole) {
      const extra = data && Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
      const tag = lvl === 'info' ? '' : ` ${lvl.toUpperCase()}`;
      (lvl === 'error' ? console.error : console.log)(`[${clock(now)}]${tag} ${msg}${extra}`);
    }
    const f = file();
    if (f) fs.appendFile(f, JSON.stringify({ ts: now.toISOString(), level: lvl, msg, ...data }) + '\n', () => {});
  };

  return {
    debug: (m, d) => emit('debug', m, d),
    info: (m, d) => emit('info', m, d),
    warn: (m, d) => emit('warn', m, d),
    error: (m, d) => emit('error', m, d),
    line: (text) => {
      if (toConsole) console.log(text);
    },
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {}, line() {} };
