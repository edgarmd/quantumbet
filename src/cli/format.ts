/** Minimal terminal formatting (no dependencies). Colors only on a TTY and when NO_COLOR is unset. */
const on = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code: number) => (s: string) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);

export const c = {
  bold: wrap(1),
  dim: wrap(2),
  red: wrap(31),
  green: wrap(32),
  yellow: wrap(33),
  blue: wrap(34),
  cyan: wrap(36),
};

/** Color the status glyph at the start of a log line. */
export function colorLine(line: string): string {
  if (line.startsWith('✓')) return c.green('✓') + line.slice(1);
  if (line.startsWith('⚠') || line.startsWith('?')) return c.yellow(line[0]!) + line.slice(1);
  if (line.startsWith('✗') || line.startsWith('⛔')) return c.red(line.slice(0, 1)) + line.slice(1);
  if (line.startsWith('QUANTUMBET')) return c.bold(line);
  return line;
}

export function print(lines: string[] | string): void {
  for (const l of Array.isArray(lines) ? lines : [lines]) process.stdout.write(`${colorLine(l)}\n`);
}

/** Fixed-width table. */
export function table(rows: Array<Array<string | number | undefined>>, header?: string[]): string[] {
  const all = header ? [header, ...rows] : rows;
  const w = all[0]?.map((_, i) => Math.max(...all.map((r) => String(r[i] ?? '').length))) ?? [];
  const fmt = (r: Array<string | number | undefined>) => r.map((x, i) => (typeof x === 'number' ? String(x).padStart(w[i]!) : String(x ?? '').padEnd(w[i]!))).join('  ').trimEnd();
  const out = all.map(fmt);
  if (header) out.splice(1, 0, c.dim(w.map((n) => '─'.repeat(n)).join('  ')));
  if (header) out[0] = c.bold(out[0]!);
  return out;
}
