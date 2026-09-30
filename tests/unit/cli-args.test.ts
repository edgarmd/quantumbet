import { describe, expect, it } from 'vitest';
import { parseCliArgs } from '../../src/cli/args.js';

describe('parseCliArgs', () => {
  it('keeps negative Telegram channel ids as positionals (not short flags)', () => {
    const r = parseCliArgs(['enable', '-1001234567890', '-1009876543210', '@tipster']);
    expect(r.positionals).toEqual(['enable', '-1001234567890', '-1009876543210', '@tipster']);
    expect(Object.keys(r.values)).toEqual([]);
  });

  it('accepts a negative id as the value of a string option', () => {
    expect(parseCliArgs(['test', '--chat', '-1001234567890', '--since', '2d']).values).toMatchObject({ chat: '-1001234567890', since: '2d' });
  });

  it('parses --buscar and ordinary flags', () => {
    const r = parseCliArgs(['chats', '--buscar', 'Picks VIP', '--all']);
    expect(r.positionals).toEqual(['chats']);
    expect(r.values).toMatchObject({ buscar: 'Picks VIP', all: true });
  });
});
