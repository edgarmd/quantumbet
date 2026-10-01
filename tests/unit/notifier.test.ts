import { describe, expect, it } from 'vitest';
import { MemoryNotifier } from '../../src/notify/notifier.js';

describe('MemoryNotifier', () => {
  it('send() returns an id that edit() can target', async () => {
    const n = new MemoryNotifier();
    const id = await n.send('hello');
    expect(id).toBeTruthy();
    await n.edit(id!, 'hello (editado)');
    expect(n.byId(id!)?.text).toBe('hello (editado)');
    expect(n.last()).toBe('hello (editado)');
  });

  it('edit() updates buttons too', async () => {
    const n = new MemoryNotifier();
    const id = await n.send('ticket', [[{ text: 'A', data: 'a:1' }]]);
    await n.edit(id!, 'ticket (expirado)', [[{ text: '🔄 Regenerar', data: 'tkregen:1' }]]);
    expect(n.byId(id!)?.buttons?.[0]?.[0]?.data).toBe('tkregen:1');
  });

  it('onText() only fires when a handler is registered', async () => {
    const n = new MemoryNotifier();
    await n.text('45'); // no handler yet: must not throw
    let seen: string | undefined;
    n.onText((t) => { seen = t.text; });
    await n.text('45');
    expect(seen).toBe('45');
  });

  it('press()/command() still work as before (no regression)', async () => {
    const n = new MemoryNotifier();
    const calls: string[] = [];
    n.onButton((b) => { calls.push(`btn:${b.data}`); });
    n.onCommand((c) => { calls.push(`cmd:${c.command}`); });
    await n.press('prep:1');
    await n.command('/estado');
    expect(calls).toEqual(['btn:prep:1', 'cmd:estado']);
  });
});
