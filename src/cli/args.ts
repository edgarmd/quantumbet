/** Argument parsing for `qb` (kept apart from qb.ts so it can be tested without running the CLI). */
import { parseArgs } from 'node:util';

const OPTIONS = {
  date: { type: 'string' }, days: { type: 'string' }, league: { type: 'string' }, top: { type: 'string' }, all: { type: 'boolean' },
  explain: { type: 'boolean' }, json: { type: 'boolean' }, csv: { type: 'boolean' }, ids: { type: 'boolean' }, text: { type: 'string' },
  dry: { type: 'boolean' }, 'keep-open': { type: 'boolean' }, sport: { type: 'string' }, home: { type: 'string' }, away: { type: 'string' },
  market: { type: 'string' }, parlay: { type: 'string' }, scope: { type: 'string' }, target: { type: 'string' }, live: { type: 'boolean' },
  limit: { type: 'string' }, 'no-telegram': { type: 'boolean' }, 'no-browser': { type: 'boolean' },
  chat: { type: 'string' }, since: { type: 'string' }, fixtures: { type: 'string' }, 'no-llm': { type: 'boolean' }, llm: { type: 'boolean' }, 'no-resolve': { type: 'boolean' }, slip: { type: 'boolean' }, 'save-fixtures': { type: 'string' },
  buscar: { type: 'string' }, search: { type: 'string' }, carpeta: { type: 'string' },
  casa: { type: 'string' }, monto: { type: 'string' },
  dia: { type: 'string' }, siempre: { type: 'boolean' }, force: { type: 'boolean' }, desde: { type: 'string' }, canal: { type: 'string' },
} as const;

// Telegram channel ids are negative numbers (-100…): parseArgs would read them as short flags and drop them
const NEG = '\u0000neg:';
const unneg = (v: unknown) => (typeof v === 'string' && v.startsWith(NEG) ? v.slice(NEG.length) : v);

export function parseCliArgs(args: string[]): { positionals: string[]; values: Record<string, string | boolean | undefined> } {
  const parsed = parseArgs({ args: args.map((a) => (/^-\d+$/.test(a) ? NEG + a : a)), allowPositionals: true, strict: false, options: OPTIONS });
  return {
    positionals: parsed.positionals.map((p) => unneg(p) as string),
    values: Object.fromEntries(Object.entries(parsed.values).map(([k, v]) => [k, unneg(v)])) as Record<string, string | boolean | undefined>,
  };
}
