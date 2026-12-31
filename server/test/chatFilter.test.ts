import { describe, expect, it } from 'vitest';
import type { DcsCommandPayload } from '../src/commandBridge.js';
import {
  ChatFilterConfig,
  ChatFilterEnforcer,
  DEFAULT_CHAT_FILTER,
  buildFilterParts,
  validateChatFilter,
} from '../src/chatFilter.js';
import { WorldStateManager } from '../src/worldState.js';

describe('validateChatFilter', () => {
  it('cleans words and settings', () => {
    const r = validateChatFilter({
      enabled: true,
      mode: 'block',
      words: ' Heck \n darn*,  Big   Meanie \nheck',
      warn: '  Keep   it clean ',
      kickAfter: 3.4,
      banAfter: -2,
      banHours: 0,
    });
    expect(r).toEqual({
      ok: true,
      value: {
        enabled: true,
        mode: 'block',
        words: ['heck', 'darn*', 'big meanie'],
        warn: 'Keep it clean',
        kickAfter: 3,
        banAfter: 0,
        banHours: 1,
      },
    });
  });

  it('refuses words the hook could not match, and an empty list when on', () => {
    expect(validateChatFilter({ words: 'héck' }).ok).toBe(false);
    expect(validateChatFilter({ words: 'a' }).ok).toBe(false);
    expect(validateChatFilter({ words: 'he*ck' }).ok).toBe(false);
    expect(validateChatFilter({ words: 'bad;word' }).ok).toBe(false);
    expect(validateChatFilter({ enabled: true, words: '' }).ok).toBe(false);
    expect(validateChatFilter({ enabled: false, words: '' }).ok).toBe(true);
  });
});

describe('buildFilterParts', () => {
  it('sends no words while off, and splits long lists under the datagram limit', () => {
    expect(buildFilterParts({ ...DEFAULT_CHAT_FILTER, words: ['heck'] })).toEqual([
      { enabled: false, mode: 'censor', warn: DEFAULT_CHAT_FILTER.warn, words: [] },
    ]);
    const words = Array.from({ length: 500 }, (_, i) => `word${i}${'x'.repeat(30)}`);
    const parts = buildFilterParts({ ...DEFAULT_CHAT_FILTER, enabled: true, words, warn: 'w'.repeat(150) });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.words)).toEqual(words);
    for (const p of parts) {
      const wire = JSON.stringify({ action: 'sync_chat_filter', ...p, syncId: 123456789, part: 9, parts: 9, token: 'x'.repeat(64) });
      expect(Buffer.byteLength(wire)).toBeLessThan(8192);
    }
  });
});

describe('ChatFilterEnforcer', () => {
  function setup(cfg: Partial<ChatFilterConfig>) {
    let now = 1_000_000_000;
    const sent: Array<{ serverId: string; cmd: DcsCommandPayload }> = [];
    const broadcasts: DcsCommandPayload[] = [];
    const bans: unknown[] = [];
    const infractions: Array<{ detail: string }> = [];
    const alerts: string[] = [];
    const enforcer = new ChatFilterEnforcer({
      getConfig: () => ({ ...DEFAULT_CHAT_FILTER, enabled: true, words: ['heck'], ...cfg }),
      send: (serverId, cmd) => sent.push({ serverId, cmd }),
      broadcast: (cmd) => broadcasts.push(cmd),
      addBan: (...a) => bans.push(a),
      recordInfraction: (e) => infractions.push(e),
      alert: (t) => alerts.push(t),
      now: () => now,
    });
    return { enforcer, sent, broadcasts, bans, infractions, alerts, advance: (ms: number) => (now += ms) };
  }
  const ghost = { name: 'Ghost', ucid: 'ABC' };

  it('only logs while no limits are set', () => {
    const t = setup({});
    for (let i = 0; i < 10; i++) expect(t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor')).toBe('warned');
    expect(t.sent).toEqual([]);
    expect(t.infractions).toHaveLength(10);
    expect(t.infractions[9].detail).toBe('Message censored (10 in the last hour, 10 today)');
  });

  it('kicks after the hourly limit, counting only the last hour', () => {
    const t = setup({ kickAfter: 3 });
    t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor');
    t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor');
    t.advance(61 * 60_000);
    expect(t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor')).toBe('warned');
    t.enforcer.handleFiltered('afg', 'AFG', ghost, 'block');
    expect(t.enforcer.handleFiltered('afg', 'AFG', ghost, 'block')).toBe('kicked');
    expect(t.sent).toEqual([
      { serverId: 'afg', cmd: { action: 'kick', targetUcid: 'abc', reason: 'Kicked by the chat filter. Please keep chat clean.' } },
    ]);
    expect(t.infractions.at(-1)?.detail).toBe('Message hidden (3 in the last hour, 5 today): kicked');
    expect(t.alerts).toHaveLength(1);
  });

  it('temp-bans after the daily limit and starts counting again', () => {
    const t = setup({ kickAfter: 0, banAfter: 2, banHours: 12 });
    t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor');
    expect(t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor')).toBe('banned');
    expect(t.bans).toEqual([['abc', 'Ghost', 'Chat filter: 2 filtered messages in a day', 12]]);
    expect(t.broadcasts).toEqual([{ action: 'ban_ucid', ucid: 'abc', expiresAt: expect.any(Number), reason: 'Chat filter: 2 filtered messages in a day' }]);
    expect(t.enforcer.handleFiltered('afg', 'AFG', ghost, 'censor')).toBe('warned');
  });

  it('never bans without a UCID', () => {
    const t = setup({ banAfter: 1 });
    expect(t.enforcer.handleFiltered('afg', 'AFG', { name: 'Ghost' }, 'censor')).toBe('warned');
    expect(t.bans).toEqual([]);
  });
});

describe('filtered chat from the hook', () => {
  it('passes the filter mark on, and ignores made-up values', () => {
    const state = new WorldStateManager();
    const got: unknown[] = [];
    state.setHooks({ onChat: (c) => got.push(c.filtered) });
    state.ingestPacket({ v: 2, serverId: 'afg', type: 'chat', author: 'A', message: '****', filtered: 'block' } as never);
    state.ingestPacket({ v: 2, serverId: 'afg', type: 'chat', author: 'A', message: 'hi', filtered: 'nuke' } as never);
    expect(got).toEqual(['block', undefined]);
  });
});
