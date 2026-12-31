import { DcsCommandBridge } from '../src/commandBridge.js';
import { ingestHost } from '../src/ingestToken.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MissionManager } from '../src/missionManager.js';
import { ManagedServerConfig } from '../src/types.js';
import { UdpIngestServer } from '../src/udpIngest.js';
import { WorldStateManager } from '../src/worldState.js';

describe('UdpIngestServer hardening', () => {
  it.each(['change-me-example', ' ChangeMe ', ''])('limits unset tokens to loopback (%s)', token => {
    expect(ingestHost(token, '0.0.0.0')).toBe('127.0.0.1');
    const ingest = new UdpIngestServer(new WorldStateManager(), { port: 0, token });
    expect(ingest.handleRawMessage(Buffer.from('{"serverId":"s1","type":"meta"}'))).toBe(true);
    const bridge = new DcsCommandBridge(token);
    bridge.registerTarget({ serverId: 's1', serverName: 'S', commandHost: '192.0.2.1', commandPort: 41235 });
    expect(bridge.sendCommand('s1', { action: 'set_pause' }).detail).toContain('INGEST_TOKEN');
  });

  it('drops non-object JSON (null, numbers, arrays) instead of throwing when a token is set', () => {
    const ingest = new UdpIngestServer(new WorldStateManager(), { port: 0, token: 'secret123' });
    for (const raw of ['null', '42', '"x"', '[]', 'true']) {
      expect(() => ingest.handleRawMessage(Buffer.from(raw))).not.toThrow();
      expect(ingest.handleRawMessage(Buffer.from(raw))).toBe(false);
    }
    expect(ingest.getStats().droppedMalformed).toBe(10);
  });

  it('rejects non-string tokens without throwing', () => {
    const ingest = new UdpIngestServer(new WorldStateManager(), { port: 0, token: 'secret123' });
    const pkt = Buffer.from(JSON.stringify({ serverId: 's1', type: 'meta', token: { a: 1 } }));
    expect(ingest.handleRawMessage(pkt)).toBe(false);
    expect(ingest.getStats().droppedAuth).toBe(1);
  });

  it('contains exceptions thrown by world-state hooks', () => {
    const state = new WorldStateManager();
    state.setHooks({
      onChat: () => {
        throw new Error('SQLITE_BUSY');
      },
    });
    const ingest = new UdpIngestServer(state, { port: 0 });
    const pkt = Buffer.from(JSON.stringify({ serverId: 's1', type: 'chat', message: 'hi', author: 'Ghost' }));
    expect(() => ingest.handleRawMessage(pkt)).not.toThrow();
    expect(ingest.getStats().droppedErrors).toBe(1);
  });
});

describe('MissionManager upload hardening', () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-missions-'));
    tmpDirs.push(root);
    const missionsDir = path.join(root, 'srv1-missions');
    const configs: ManagedServerConfig[] = [
      { serverId: 'srv1', serverName: 'Srv 1', commandHost: '127.0.0.1', commandPort: 41235, missionsDir },
    ];
    return { root, missionsDir, mm: new MissionManager(path.join(root, 'fallback'), () => configs) };
  }

  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32)]);

  it('refuses server ids that are not configured (path traversal)', () => {
    const { root, mm } = setup();
    expect(() => mm.saveUploadedMission('../../escape', 'x.miz', zip)).toThrow(/Unknown server/);
    expect(() => mm.listMissions('..\\..\\escape')).toThrow(/Unknown server/);
    expect(fs.existsSync(path.join(root, 'escape'))).toBe(false);
  });

  it('saves a valid .miz but never overwrites an existing one', () => {
    const { missionsDir, mm } = setup();
    const info = mm.saveUploadedMission('srv1', 'Foothold_AF.miz', zip);
    expect(info.fullPath).toBe(path.join(missionsDir, 'Foothold_AF.miz'));
    expect(() => mm.saveUploadedMission('srv1', 'Foothold_AF.miz', zip)).toThrow(/already exists/);
  });

  it('rejects files that are not zip archives', () => {
    const { mm } = setup();
    expect(() => mm.saveUploadedMission('srv1', 'evil.miz', Buffer.from('not a zip'))).toThrow(/not a valid/);
  });
});

describe('WorldStateManager onServerOnline', () => {
  it('fires on first contact, after going offline, and on mission reload — not on every packet', () => {
    const state = new WorldStateManager();
    const seen: string[] = [];
    state.setHooks({ onServerOnline: (id) => seen.push(id) });
    const meta = { v: 1, serverId: 's1', type: 'meta', seq: 1 } as const;
    state.ingestPacket({ ...meta });
    state.ingestPacket({ ...meta });
    expect(seen).toEqual(['s1']);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'server_offline', seq: 2 });
    state.ingestPacket({ ...meta });
    expect(seen).toEqual(['s1', 's1']);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'mission_reset', seq: 3 });
    expect(seen).toEqual(['s1', 's1', 's1']);
  });
});
