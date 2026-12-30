import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { describe, expect, it, vi } from 'vitest';
import { WorldStateManager } from '../src/worldState.js';
import { WsBroadcastHub } from '../src/wsHub.js';
import { ReplayRecorder } from '../src/replay.js';
import { isPublicDcsChat } from '../src/chatPrefix.js';
import { missionEventLine } from '../src/missionLog.js';
import { CommandDatabase } from '../src/database.js';
import { FogOfWar } from '../src/fogOfWar.js';

describe('public data boundaries', () => {
  it.each(['actorType', 'ucid'])('keeps join identity private with %s packets', (field) => {
    const state = new WorldStateManager();
    const secret = 'private-pilot-id';
    const lookup = vi.fn();
    state.setHooks({ onMissionEvent: (_, __, ev, find) => lookup(find(ev.actor)) });
    state.ingestPacket({ v: 2, serverId: 's', seq: 1, type: 'events',
      items: ['777', 'Ghost'].map(actor => ({ kind: 'player_join', actor, [field]: secret })) });
    const snap = state.getSnapshot('s')!;
    const delta = state.flushDelta('s')!;
    expect(lookup.mock.calls).toEqual([[secret], [secret]]);
    expect(snap.events.map(e => e.actor)).toEqual(['777', 'Ghost']);
    const log = snap.events.map(missionEventLine);
    expect(log[0]?.text).toContain('777');
    const replay = new ReplayRecorder();
    replay.record('s', { missionName: 'A', units: [], weapons: [], newEvents: delta.newEvents });
    expect(JSON.stringify([snap, delta, log, replay.index('s', false)])).not.toContain(secret);
  });

  it('shares only explicitly global non-command chat with either prefix', () => {
    const state = new WorldStateManager();
    const db = new CommandDatabase(':memory:');
    const sent: string[] = [];
    state.setHooks({ onChat: (chat) => {
      if (!isPublicDcsChat(chat, '!')) return;
      const saved = db.addChatMessage(chat);
      if (saved.all) sent.push(saved.message);
    } });
    const packet = { v: 2, serverId: 's', seq: 1, type: 'chat', message: 'private' } as const;
    state.ingestPacket(packet);
    state.ingestPacket({ ...packet, all: false });
    state.ingestPacket({ ...packet, all: true, isCommand: true });
    for (const message of ['!911 help', ' -linkme CODE', '!linkme CODE', '-yes', '!vote time dawn', 'hello']) {
      state.ingestPacket({ ...packet, message, all: true });
    }
    expect(sent).toEqual(['hello']);
    expect(db.getRecentChat().map(c => c.message)).toEqual(['hello']);
    expect(isPublicDcsChat({ all: true, message: '!LINKME code' }, '-')).toBe(false);
    expect(isPublicDcsChat({ all: true, message: '??911 help' }, '??')).toBe(false);
    db.close();
  });

  it('filters enemy decks and helipads from snapshots and incremental updates', () => {
    const state = new WorldStateManager();
    const fog = new FogOfWar();
    state.ingestPacket({ v: 2, serverId: 's', seq: 1, type: 'airbases',
      items: ['ship', 'helipad', 'airdrome'].flatMap(cat => ['red', 'blue'].map(coalition => ({
        cat, coalition, id: coalition + cat, lat: 10, lon: 10,
      }))) });
    const inputs = state.getFogInputs('s')!;
    const snap = state.getSnapshot('s')!;
    const delta = state.flushDelta('s')!;
    for (const side of ['red', 'blue'] as const) {
      const mode = side === 'red' ? 'hide_red' : 'hide_blue';
      const update = fog.update('s', mode, inputs, new Set());
      const bases = fog.filterSnapshot(snap, mode, inputs).airbases;
      expect(bases).toHaveLength(4);
      expect(bases.filter(b => b.coalition === side).map(b => b.cat)).toEqual(['airdrome']);
      expect(fog.filterDelta(delta, mode, inputs, update).airbases).toEqual(bases);
    }
    expect(snap.airbases).toHaveLength(6);
  });

  it('expires cached open snapshots before viewers reconnect during a load', async () => {
    const state = new WorldStateManager();
    const server = createServer();
    const hub = new WsBroadcastHub(server, state);
    state.setHooks({ onMissionReset: id => hub.forgetServer(id) });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const snapshot = () => new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('error', reject);
      ws.on('message', raw => {
        if (JSON.parse(String(raw)).type === 'snapshot') {
          ws.close();
          resolve(String(raw));
        }
      });
    });
    const base = { v: 2, serverId: 's', seq: 1 };
    const tank = { id: 'enemy-tank', cat: 'ground', coalition: 'red', lat: 42, lon: 42 };
    try {
      state.ingestPacket({ ...base, type: 'meta', missionTime: 40, missionSession: 100, isFoothold: false });
      state.ingestPacket({ ...base, type: 'units', missionSession: 100, scope: 'ground', items: [tank] });
      expect(await snapshot()).toContain('enemy-tank');
      state.ingestPacket({ ...base, type: 'mission_reset', missionSession: 101 });
      state.ingestPacket({ ...base, type: 'units', missionSession: 101, scope: 'ground', items: [tank] });
      state.ingestPacket({ ...base, type: 'events', missionSession: 101,
        items: [{ kind: 'player_join', actor: '123', actorType: 'private-id' }] });
      const duringLoad = await snapshot();
      expect(duringLoad).toContain('hide_red');
      expect(duringLoad).not.toContain('enemy-tank');
      expect(duringLoad).not.toContain('private-id');
      state.ingestPacket({ ...base, type: 'foothold_meta', missionSession: 101 });
      expect(hub.publicSnapshot('s')!.units).toEqual([]);
    } finally {
      hub.close();
      server.close();
    }
  });

  it('resets automatic visibility even when the reset datagram is lost on a same-file restart', () => {
    vi.useFakeTimers();
    const server = createServer();
    const state = new WorldStateManager();
    const recorder = new ReplayRecorder();
    const hub = new WsBroadcastHub(server, state, { recorder });
    state.setHooks({ onMissionReset: id => { hub.forgetServer(id); recorder.clear(id); } });
    const meta = { v: 2, serverId: 's', seq: 1, missionName: 'A', type: 'meta', missionSession: 1,
      isFoothold: false, missionTime: 35 } as const;
    const units = { v: 2, serverId: 's', seq: 2, type: 'units', scope: 'ground',
      items: [{ id: 'private-tank', type: 'Tank', coalition: 'red', cat: 'ground', lat: 42, lon: 42 }] } as const;
    try {
      state.ingestPacket(meta);
      state.ingestPacket({ ...units, items: [...units.items], missionSession: 1 });
      expect(hub.publicSnapshot('s')!.units).toHaveLength(1);
      vi.advanceTimersByTime(500);
      state.ingestPacket({ ...units, items: [...units.items], missionSession: 2 });
      state.ingestPacket(meta); // delayed packet from A
      state.ingestPacket({ ...meta, missionSession: 2, missionTime: 1 });
      vi.advanceTimersByTime(35000);
      expect(hub.publicSummaries()[0].fogOfWar).toBe('hide_red');
      state.ingestPacket({ ...meta, missionSession: 2, isFoothold: true });
      state.ingestPacket({ ...meta, missionSession: 2 });
      expect(hub.publicSnapshot('s')!.units).toEqual([]);
      const start = recorder.index('s', false).start!;
      expect(start).toBeTypeOf('number');
      expect(JSON.stringify(recorder.frames('s', start, start + 60000, false))).not.toContain('private-tank');
      expect(JSON.stringify(recorder.frames('s', start, start + 60000, true))).toContain('private-tank');
      state.ingestPacket({ ...meta, missionSession: 3, type: 'mission_reset' });
      expect(recorder.index('s', false).start).toBeNull();
      expect(hub.publicSnapshot('s')!.summary.fogOfWar).toBe('hide_red');
    } finally {
      hub.close();
      server.close();
      vi.useRealTimers();
    }
  });
});
