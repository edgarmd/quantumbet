import fs from 'node:fs';
import path from 'node:path';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { describe, expect, it } from 'vitest';
import { assertBoundaryIntegrity, FORBIDDEN_EXAMPLES, guardTelegramClient, isAllowed, READ_ONLY_REQUESTS, TelegramSafetyViolation } from '../../src/telegram/safety.js';

function guardedClient(mode: 'read' | 'login' = 'read') {
  const client = new TelegramClient(new StringSession(''), 1, 'x', { connectionRetries: 0 });
  const sent: string[] = [];
  // the network: record what would have been sent
  (client as unknown as { invoke: (r: { className: string }) => Promise<unknown> }).invoke = async (r) => { sent.push(r.className); return {}; };
  const stats = guardTelegramClient(client, mode);
  return { client, sent, stats };
}

describe('Telegram Safety Boundary', () => {
  it('the allow-list is consistent: no known write inside, every name is a real TL request', () => {
    expect(() => assertBoundaryIntegrity()).not.toThrow();
    for (const f of FORBIDDEN_EXAMPLES) expect(isAllowed(f, 'read'), f).toBe(false);
    for (const f of FORBIDDEN_EXAMPLES) expect(isAllowed(f, 'login'), f).toBe(false);
  });

  it('leave / delete / send / edit / forward / read-mark / join / block / logout are refused BEFORE reaching the network', async () => {
    const { client, sent, stats } = guardedClient();
    const peer = new Api.InputPeerSelf();
    const channel = new Api.InputChannel({ channelId: 1n as never, accessHash: 1n as never });
    const writes = [
      new Api.channels.LeaveChannel({ channel }),
      new Api.channels.JoinChannel({ channel }),
      new Api.messages.ImportChatInvite({ hash: 'abc' }),
      new Api.messages.DeleteHistory({ peer, maxId: 0 }),
      new Api.channels.DeleteMessages({ channel, id: [1] }),
      new Api.messages.SendMessage({ peer, message: 'x', randomId: 1n as never }),
      new Api.messages.EditMessage({ peer, id: 1, message: 'y' }),
      new Api.messages.ForwardMessages({ fromPeer: peer, toPeer: peer, id: [1], randomId: [1n as never] }),
      new Api.messages.ReadHistory({ peer, maxId: 1 }),
      new Api.channels.ReadHistory({ channel, maxId: 1 }),
      new Api.messages.GetMessagesViews({ peer, id: [1], increment: true }),
      new Api.contacts.Block({ id: peer }),
      new Api.auth.LogOut(),
      new Api.account.UpdateStatus({ offline: true }),
    ];
    for (const w of writes) await expect(client.invoke(w as never)).rejects.toBeInstanceOf(TelegramSafetyViolation);
    expect(sent).toEqual([]);
    expect(Object.values(stats.refused).reduce((a, b) => a + b, 0)).toBe(writes.length);
  });

  it('high-level GramJS helpers that write are refused too (they all go through invoke)', async () => {
    const { client, sent } = guardedClient();
    const peer = new Api.InputPeerChannel({ channelId: 1n as never, accessHash: 1n as never });
    await expect(client.sendMessage(peer, { message: 'hola' })).rejects.toBeInstanceOf(TelegramSafetyViolation);
    await expect(client.deleteMessages(peer, [1], { revoke: true })).rejects.toBeInstanceOf(TelegramSafetyViolation);
    await expect(client.markAsRead(peer)).rejects.toBeInstanceOf(TelegramSafetyViolation);
    await expect(client.kickParticipant(peer, 'me')).rejects.toBeTruthy();
    expect(sent.filter((s) => !READ_ONLY_REQUESTS.has(s))).toEqual([]);
  });

  it('reads pass; login requests pass only in login mode', async () => {
    const { client, sent } = guardedClient();
    await client.invoke(new Api.messages.GetHistory({ peer: new Api.InputPeerSelf(), limit: 10, offsetId: 0, offsetDate: 0, addOffset: 0, maxId: 0, minId: 0, hash: 0n as never }));
    await client.invoke(new Api.messages.GetDialogs({ offsetDate: 0, offsetId: 0, offsetPeer: new Api.InputPeerEmpty(), limit: 10, hash: 0n as never }));
    expect(sent).toEqual(['messages.GetHistory', 'messages.GetDialogs']);
    await expect(client.invoke(new Api.auth.SendCode({ phoneNumber: '+1', apiId: 1, apiHash: 'x', settings: new Api.CodeSettings({}) }))).rejects.toBeInstanceOf(TelegramSafetyViolation);
    const login = guardedClient('login');
    await login.client.invoke(new Api.auth.SendCode({ phoneNumber: '+1', apiId: 1, apiHash: 'x', settings: new Api.CodeSettings({}) }));
    expect(login.sent).toEqual(['auth.SendCode']);
    await expect(login.client.invoke(new Api.channels.LeaveChannel({ channel: new Api.InputChannelEmpty() }))).rejects.toBeInstanceOf(TelegramSafetyViolation);
  });

  it('static check: the code base never calls Telegram write APIs on the user client', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
    walk(path.resolve('src'));
    const forbidden = /\.(sendMessage|sendFile|forwardMessages|editMessage|deleteMessages|deleteDialog|markAsRead|kickParticipant|editAdmin|editBanned|pinMessage|unpinMessage|logOut)\s*\(|Api\.(channels\.(LeaveChannel|JoinChannel|DeleteHistory|DeleteMessages|EditBanned|ReadHistory)|messages\.(ImportChatInvite|DeleteHistory|DeleteMessages|SendMessage|SendMedia|ForwardMessages|EditMessage|ReadHistory|DeleteChatUser)|auth\.LogOut|contacts\.Block)\b/;
    const offenders: string[] = [];
    for (const f of files) {
      // the Bot API notifier talks HTTP to the bot's own chat (a different identity), and safety.ts lists the forbidden names
      if (f.endsWith(path.join('notify', 'bot-api.ts')) || f.endsWith(path.join('telegram', 'safety.ts'))) continue;
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (forbidden.test(line)) offenders.push(`${path.relative(process.cwd(), f)}:${i + 1}: ${line.trim()}`); });
    }
    expect(offenders).toEqual([]);
  });
});
