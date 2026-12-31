import { describe, expect, it } from 'vitest';
import type { DcsCommandPayload } from '../src/commandBridge.js';
import { CommandDatabase } from '../src/database.js';
import {
  ServerMessagesConfig,
  ServerMessenger,
  chatLines,
  fillTemplate,
  validateServerMessages,
} from '../src/serverMessages.js';
import { WorldStateManager } from '../src/worldState.js';

describe('templates and lines', () => {
  it('fills known placeholders and leaves others alone', () => {
    expect(
      fillTemplate('Hi {name}, welcome to {Server}. {players} flying. Type {prefix}help. {other}', {
        name: 'Ghost',
        server: 'Foothold',
        players: 4,
        prefix: '-',
      })
    ).toBe('Hi Ghost, welcome to Foothold. 4 flying. Type -help. {other}');
    expect(fillTemplate('Mission: {mission}', {})).toBe('Mission: {mission}');
  });

  it('splits into at most 6 chat lines of at most 200 characters', () => {
    const text = ['one', '', '  two  ', 'x'.repeat(250), 'a', 'b', 'c', 'd'].join('\n');
    const lines = chatLines(text);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('one');
    expect(lines[1]).toBe('two');
    expect(lines[2]).toHaveLength(200);
  });
});

describe('validateServerMessages', () => {
  it('cleans a good config', () => {
    const r = validateServerMessages({
      welcome: { enabled: true, text: 'Hi {name}\r\n\r\n\r\nSRS 251', serverIds: ['afg', 'afg'] },
      announcements: [{ id: 'srs', text: 'SRS on 251', everyMinutes: 30, onScreen: true }],
    });
    expect(r).toEqual({
      ok: true,
      value: {
        welcome: { enabled: true, text: 'Hi {name}\n\nSRS 251', firstVisitText: '', serverIds: ['afg'] },
        announcements: [{ id: 'srs', text: 'SRS on 251', everyMinutes: 30, onScreen: true, serverIds: [], enabled: true }],
      },
    });
  });

  it('refuses bad input', () => {
    expect(validateServerMessages({ welcome: { enabled: true, text: '' } }).ok).toBe(false);
    expect(validateServerMessages({ announcements: [{ text: 'x', everyMinutes: 2 }] }).ok).toBe(false);
    expect(validateServerMessages({ announcements: [{ text: '', everyMinutes: 30 }] }).ok).toBe(false);
    expect(
      validateServerMessages({ announcements: Array.from({ length: 11 }, () => ({ text: 'x', everyMinutes: 30 })) }).ok
    ).toBe(false);
  });
});

function setup(config: ServerMessagesConfig, opts: { players?: number; firstSeen?: number | null } = {}) {
  let now = 1_000_000_000;
  const sent: Array<{ serverId: string; cmd: DcsCommandPayload }> = [];
  const info = { online: true, name: 'Foothold AFG', mission: 'Foothold 6', players: opts.players ?? 3 };
  const messenger = new ServerMessenger({
    getConfig: () => config,
    send: (serverId, cmd) => sent.push({ serverId, cmd }),
    serverInfo: () => info,
    serverIds: () => ['afg', 'syria'],
    firstSeen: () => (opts.firstSeen === undefined ? now - 86_400_000 : opts.firstSeen),
    chatPrefix: '-',
    now: () => now,
  });
  return { messenger, sent, info, advance: (ms: number) => (now += ms) };
}

const EMPTY: ServerMessagesConfig = {
  welcome: { enabled: false, text: '', firstVisitText: '', serverIds: [] },
  announcements: [],
};

describe('ServerMessenger welcome', () => {
  const welcome = { enabled: true, text: 'Welcome back {name}\nServer: {server}', firstVisitText: 'First time, {name}? Type {prefix}help', serverIds: [] };

  it('welcomes a returning pilot in chat, once per half hour per server', () => {
    const { messenger, sent, advance } = setup({ ...EMPTY, welcome });
    messenger.playerReady('afg', { name: 'Ghost', ucid: 'ABC' });
    expect(sent).toEqual([
      { serverId: 'afg', cmd: { action: 'send_chat_to', targetUcid: 'abc', message: 'Welcome back Ghost' } },
      { serverId: 'afg', cmd: { action: 'send_chat_to', targetUcid: 'abc', message: 'Server: Foothold AFG' } },
    ]);
    messenger.playerReady('afg', { name: 'Ghost', ucid: 'abc' });
    expect(sent).toHaveLength(2);
    advance(31 * 60_000);
    messenger.playerReady('afg', { name: 'Ghost', ucid: 'abc' });
    expect(sent).toHaveLength(4);
  });

  it('uses the first-visit text for a new pilot, only once', () => {
    const { messenger, sent, advance } = setup({ ...EMPTY, welcome }, { firstSeen: null });
    messenger.playerReady('afg', { name: 'Rookie', ucid: 'new1' });
    expect(sent.map((s) => s.cmd.message)).toEqual(['First time, Rookie? Type -help']);
    advance(31 * 60_000);
    messenger.playerReady('afg', { name: 'Rookie', ucid: 'new1' });
    expect(sent.at(-1)?.cmd.message).toBe('Server: Foothold AFG');
  });

  it('does nothing when off or not for this server', () => {
    const off = setup({ ...EMPTY, welcome: { ...welcome, enabled: false } });
    off.messenger.playerReady('afg', { name: 'Ghost', ucid: 'abc' });
    const other = setup({ ...EMPTY, welcome: { ...welcome, serverIds: ['syria'] } });
    other.messenger.playerReady('afg', { name: 'Ghost', ucid: 'abc' });
    expect(off.sent).toEqual([]);
    expect(other.sent).toEqual([]);
  });
});

describe('ServerMessenger announcements', () => {
  const config: ServerMessagesConfig = {
    ...EMPTY,
    announcements: [
      { id: 'srs', text: 'SRS: 251 AM\nDiscord: example', everyMinutes: 30, onScreen: false, serverIds: ['afg'], enabled: true },
      { id: 'map', text: '{players} pilots on {server}', everyMinutes: 10, onScreen: true, serverIds: [], enabled: true },
      { id: 'off', text: 'never', everyMinutes: 5, onScreen: false, serverIds: [], enabled: false },
    ],
  };

  it('waits a full interval, then repeats on schedule', () => {
    const { messenger, sent, advance } = setup(config);
    messenger.tick();
    expect(sent).toEqual([]);
    advance(10 * 60_000);
    messenger.tick();
    expect(sent).toEqual([
      { serverId: 'afg', cmd: { action: 'broadcast', message: '3 pilots on Foothold AFG', duration: 15 } },
      { serverId: 'syria', cmd: { action: 'broadcast', message: '3 pilots on Foothold AFG', duration: 15 } },
    ]);
    advance(20 * 60_000);
    messenger.tick();
    expect(sent.slice(2).map((s) => `${s.serverId}:${s.cmd.action}:${s.cmd.message}`)).toEqual([
      'afg:send_chat:SRS: 251 AM',
      'afg:send_chat:Discord: example',
      'afg:broadcast:3 pilots on Foothold AFG',
      'syria:broadcast:3 pilots on Foothold AFG',
    ]);
  });

  it('skips empty servers and restarts their clock', () => {
    const { messenger, sent, info, advance } = setup(config, { players: 0 });
    messenger.tick();
    advance(60 * 60_000);
    messenger.tick();
    expect(sent).toEqual([]);
    info.players = 1;
    messenger.tick();
    expect(sent).toEqual([]);
    advance(10 * 60_000);
    messenger.tick();
    expect(sent.length).toBeGreaterThan(0);
  });
});

describe('storage and the player_ready packet', () => {
  it('stores settings and first-seen times', () => {
    const db = new CommandDatabase(':memory:');
    expect(db.getSetting('serverMessages')).toBeNull();
    db.setSetting('serverMessages', { a: 1 });
    db.setSetting('serverMessages', { a: 2 });
    expect(db.getSetting('serverMessages')).toEqual({ a: 2 });
    expect(db.getFirstSeen('U1')).toBeNull();
    db.upsertPlayerSeen('u1', 'Ghost', 0);
    expect(db.getFirstSeen('U1')).toBeGreaterThan(0);
    db.close();
  });

  it('passes player_ready on only for a server that is online', () => {
    const state = new WorldStateManager();
    const ready: unknown[] = [];
    state.setHooks({ onPlayerReady: (serverId, p) => ready.push({ serverId, ...p }) });
    const pkt = { v: 2, serverId: 'afg', type: 'player_ready', id: 7, name: 'Ghost', ucid: 'abc' };
    state.ingestPacket(pkt as never);
    expect(ready).toEqual([]);
    state.ingestPacket({ v: 2, serverId: 'afg', type: 'meta', serverName: 'AFG', players: [] } as never);
    state.ingestPacket(pkt as never);
    expect(ready).toEqual([{ serverId: 'afg', id: 7, name: 'Ghost', ucid: 'abc' }]);
  });
});
