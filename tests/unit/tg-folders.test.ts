import { describe, expect, it } from 'vitest';
import { findFolder, folderSyncPlan, inFolder, type FolderRule } from '../../src/telegram/folders.js';
import { isAllowed } from '../../src/telegram/safety.js';

const rule = (r: Partial<FolderRule>): FolderRule => ({ id: 2, title: 'Principal', include: [], exclude: [], flags: {}, ...r });

describe('telegram folders (read-only)', () => {
  it('reading folder definitions is allowed, editing them is not', () => {
    expect(isAllowed('messages.GetDialogFilters', 'read')).toBe(true);
    expect(isAllowed('messages.UpdateDialogFilter', 'read')).toBe(false);
  });

  it('explicit peers win over exclusions and type rules', () => {
    const f = rule({ include: ['-1001'], exclude: ['-1002'], flags: { broadcasts: true } });
    expect(inFolder(f, { chatId: '-1001', type: 'channel' })).toBe(true);
    expect(inFolder(f, { chatId: '-1002', type: 'channel' })).toBe(false);
    expect(inFolder(f, { chatId: '-1003', type: 'channel' })).toBe(true);
    expect(inFolder(f, { chatId: '-1004', type: 'group' })).toBe(false);
  });

  it('applies archived / muted / read exclusions to rule-based members only', () => {
    const f = rule({ include: ['-1009'], flags: { broadcasts: true, excludeArchived: true, excludeMuted: true, excludeRead: true } });
    expect(inFolder(f, { chatId: '-1001', type: 'channel', archived: true, unread: true })).toBe(false);
    expect(inFolder(f, { chatId: '-1001', type: 'channel', muted: true, unread: true })).toBe(false);
    expect(inFolder(f, { chatId: '-1001', type: 'channel', unread: false })).toBe(false);
    expect(inFolder(f, { chatId: '-1001', type: 'channel', unread: true })).toBe(true);
    expect(inFolder(f, { chatId: '-1009', type: 'channel', archived: true })).toBe(true);
  });

  it('finds a folder by name ignoring accents and case, or by unique prefix', () => {
    const fs = [rule({ id: 1, title: 'Principal' }), rule({ id: 2, title: 'Fútbol' }), rule({ id: 3, title: 'Fútbol 2' })];
    expect(findFolder(fs, 'principal')?.id).toBe(1);
    expect(findFolder(fs, 'futbol')?.id).toBe(2);
    expect(findFolder(fs, 'prin')?.id).toBe(1);
    expect(findFolder(fs, 'fut')).toBeUndefined(); // ambiguous prefix: never guess a folder
  });
});

describe('TG_FOLDER sync plan', () => {
  const chats = [
    { chat_id: '-1001', type: 'channel', enabled: 1 },              // stays (in folder)
    { chat_id: '-1002', type: 'channel', enabled: 0 },              // added to the folder → enable
    { chat_id: '-1003', type: 'channel', enabled: 1 },              // removed from the folder → disable
    { chat_id: '-1004', type: 'channel', enabled: 1, username: 'fijo' }, // pinned by TG_CHANNELS → kept
    { chat_id: '42', type: 'user', enabled: 0 },                    // private chat in the folder → never enabled
  ];

  it('enables what was added and disables what was removed', () => {
    expect(folderSyncPlan(['-1001', '-1002', '42'], chats, ['@fijo'])).toEqual({ enable: ['-1002'], disable: ['-1003'] });
  });

  it('is a no-op when nothing changed', () => {
    expect(folderSyncPlan(['-1001', '-1003', '-1004'], chats)).toEqual({ enable: [], disable: [] });
  });
});
