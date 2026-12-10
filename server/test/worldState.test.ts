import { describe, expect, it } from 'vitest';
import { UdpIngestServer } from '../src/udpIngest.js';
import { WorldStateManager } from '../src/worldState.js';

describe('WorldStateManager & UdpIngestServer', () => {
  it('reassembles multi-packet unit batches and prunes vanished units in scope', () => {
    const state = new WorldStateManager();

    state.ingestPacket({
      v: 1,
      serverId: 'srv-1',
      serverName: 'Syria Ops',
      theatre: 'Syria',
      missionName: 'Test Ops',
      missionTime: 100,
      startTime: 28800,
      type: 'meta',
      seq: 1,
      players: [{ id: 1, name: 'Ghost', coalition: 'blue' }],
    });

    // Send 2-chunk air batch
    state.ingestPacket({
      v: 1,
      serverId: 'srv-1',
      type: 'units',
      scope: 'air',
      seq: 2,
      batchId: 10,
      batchIndex: 1,
      batchTotal: 2,
      items: [
        {
          id: 'u1', name: 'Viper 1-1', group: 'Viper 1', type: 'F-16C_50', player: 'Ghost',
          coalition: 'blue', cat: 'plane', lat: 35.1, lon: 36.1, alt: 5000, hdg: 90, spd: 250,
          vs: 0, fuel: 0.8, life: 1, radar: true,
        },
      ],
    });

    // Before chunk 2 arrives, units should not yet be applied
    expect(state.getSnapshot('srv-1')?.units).toHaveLength(0);

    state.ingestPacket({
      v: 1,
      serverId: 'srv-1',
      type: 'units',
      scope: 'air',
      seq: 3,
      batchId: 10,
      batchIndex: 2,
      batchTotal: 2,
      items: [
        {
          id: 'u2', name: 'Enfield 1-1', group: 'Red CAP', type: 'Su-27', player: '',
          coalition: 'red', cat: 'plane', lat: 35.4, lon: 37.2, alt: 6000, hdg: 270, spd: 260,
          vs: 0, fuel: 0.9, life: 1, radar: true,
        },
      ],
    });

    const snap = state.getSnapshot('srv-1');
    expect(snap?.units).toHaveLength(2);
    expect(snap?.summary.airCount).toBe(2);

    // Flush initial delta
    const d1 = state.flushDelta('srv-1');
    expect(d1?.unitsUpserted).toHaveLength(2);

    // Next air tick omits u2 (shot down) -> u2 should be removed
    state.ingestPacket({
      v: 1,
      serverId: 'srv-1',
      type: 'units',
      scope: 'air',
      seq: 4,
      batchId: 11,
      batchIndex: 1,
      batchTotal: 1,
      items: [
        {
          id: 'u1', name: 'Viper 1-1', group: 'Viper 1', type: 'F-16C_50', player: 'Ghost',
          coalition: 'blue', cat: 'plane', lat: 35.15, lon: 36.15, alt: 5000, hdg: 90, spd: 250,
          vs: 0, fuel: 0.79, life: 1, radar: true,
        },
      ],
    });

    const d2 = state.flushDelta('srv-1');
    expect(d2?.unitsRemoved).toEqual(['u2']);
    expect(state.getSnapshot('srv-1')?.units).toHaveLength(1);
  });

  it('computes Foothold zone defenders, frontline flags, and watchdog alerts', () => {
    const state = new WorldStateManager();
    state.ingestPacket({
      v: 1,
      serverId: 'fh-1',
      type: 'foothold_meta',
      seq: 1,
      blueCredits: 3200,
      redCredits: 1500,
      connections: [
        { from: 'Hatay', to: 'Idlib' },
        { from: 'Idlib', to: 'Bassel' },
      ],
      csars: [{ id: 'c1', pilotName: 'Viper 1-3', freq: '251.5 MHz', lat: 35.9, lon: 36.5 }],
    });
    state.ingestPacket({
      v: 1,
      serverId: 'fh-1',
      type: 'foothold_zones',
      seq: 2,
      items: [
        { name: 'Hatay', lat: 36.36, lon: 36.28, altM: 80, radiusM: 4000, side: 'blue', level: 4, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2 },
        { name: 'Idlib', lat: 35.93, lon: 36.63, altM: 440, radiusM: 4000, side: 'neutral', level: 0, maxLevel: 4, active: true, criticalAlive: 0, criticalTotal: 0 },
        { name: 'Bassel', lat: 35.40, lon: 35.95, altM: 48, radiusM: 4000, side: 'red', level: 1, maxLevel: 4, active: true, criticalAlive: 1, criticalTotal: 2 },
      ],
    });
    state.ingestPacket({
      v: 1,
      serverId: 'fh-1',
      type: 'units',
      scope: 'ground',
      seq: 3,
      items: [
        {
          id: 'g-bassel', name: 'Shilka #1', group: 'Bassel Def', type: 'ZSU-23-4 Shilka', player: '',
          coalition: 'red', cat: 'ground', lat: 35.402, lon: 35.951, alt: 48, hdg: 0, spd: 0,
          vs: 0, fuel: -1, life: 1, radar: true,
        },
      ],
    });

    const snap = state.getSnapshot('fh-1');
    const fh = snap?.foothold;
    expect(fh?.active).toBe(true);
    expect(fh?.blueCredits).toBe(3200);
    const bassel = fh?.zones.find((z) => z.name === 'Bassel');
    expect(bassel?.isFrontline).toBe(true);
    expect(bassel?.defenders.sam).toBe(1);
    expect(fh?.alerts.some((a) => a.kind === 'neutral_capture')).toBe(true);
    expect(fh?.alerts.some((a) => a.kind === 'lone_defender')).toBe(true);
    expect(fh?.alerts.some((a) => a.kind === 'critical_damaged')).toBe(true);
    expect(fh?.alerts.some((a) => a.kind === 'csar_active')).toBe(true);
  });

  it('rejects UDP packets with invalid token when INGEST_TOKEN is set', () => {
    const state = new WorldStateManager();
    const ingest = new UdpIngestServer(state, { port: 0, token: 'secret123' });

    const bad = Buffer.from(
      JSON.stringify({ v: 1, serverId: 's1', token: 'wrong', type: 'meta', seq: 1 })
    );
    const good = Buffer.from(
      JSON.stringify({ v: 1, serverId: 's1', token: 'secret123', type: 'meta', seq: 2, serverName: 'Auth OK' })
    );

    expect(ingest.handleRawMessage(bad)).toBe(false);
    expect(ingest.handleRawMessage(good)).toBe(true);
    expect(state.getSummary('s1')?.serverName).toBe('Auth OK');
    expect(ingest.getStats().droppedAuth).toBe(1);
  });

  it('resets world units on mission_reset', () => {
    const state = new WorldStateManager();
    state.ingestPacket({
      v: 1,
      serverId: 's1',
      type: 'units',
      scope: 'ground',
      seq: 1,
      items: [
        {
          id: 'g1', name: 'SA-10', group: 'SAM', type: 'S-300PS 40B6M tr', player: '',
          coalition: 'red', cat: 'ground', lat: 33.6, lon: 36.5, alt: 600, hdg: 0, spd: 0,
          vs: 0, fuel: -1, life: 1, radar: true,
        },
      ],
    });
    expect(state.getSnapshot('s1')?.units).toHaveLength(1);

    state.ingestPacket({
      v: 1,
      serverId: 's1',
      type: 'mission_reset',
      missionName: 'Next Mission',
      seq: 2,
    });

    expect(state.getSnapshot('s1')?.units).toHaveLength(0);
    expect(state.getSummary('s1')?.missionName).toBe('Next Mission');
  });

  it('normalizes empty {} from DCS net.lua2json into empty arrays and preserves paused server units', () => {
    const state = new WorldStateManager();
    state.ingestPacket({
      v: 1,
      serverId: 's-lua',
      type: 'meta',
      seq: 1,
      players: [{ id: 1, ucid: 'u1', name: 'Ghost', coalition: 'blue' }],
    });
    state.ingestPacket({
      v: 1,
      serverId: 's-lua',
      type: 'foothold_meta',
      seq: 2,
      csars: [{ id: 'c1', pilotName: 'Downed', freq: '251.5', lat: 32.1, lon: 65.1 }],
    });
    state.ingestPacket({
      v: 1,
      serverId: 's-lua',
      type: 'units',
      scope: 'air',
      seq: 3,
      items: [
        {
          id: 'a1', name: 'Viper 1', group: 'V1', type: 'F-16C_50', player: 'Ghost',
          coalition: 'blue', cat: 'plane', lat: 32.1, lon: 65.1, alt: 5000, hdg: 0, spd: 200,
          vs: 0, fuel: 0.8, life: 1, radar: true,
        },
      ],
    });
    expect(state.getSnapshot('s-lua')?.players).toHaveLength(1);
    expect(state.getSnapshot('s-lua')?.foothold?.csars).toHaveLength(1);

    // Simulate DCS net.lua2json sending `{}` for empty players & csars when server pauses empty
    state.ingestPacket({
      v: 1,
      serverId: 's-lua',
      type: 'meta',
      seq: 4,
      paused: true,
      players: {} as unknown as [],
    });
    state.ingestPacket({
      v: 1,
      serverId: 's-lua',
      type: 'foothold_meta',
      seq: 5,
      csars: {} as unknown as [],
    });

    expect(state.getSnapshot('s-lua')?.players).toHaveLength(0);
    expect(state.getSnapshot('s-lua')?.foothold?.csars).toHaveLength(0);
    expect(state.getSummary('s-lua')?.paused).toBe(true);

    // Paused server units must NOT be pruned even after >12s
    state.pruneStale(Date.now() + 60_000);
    expect(state.getSnapshot('s-lua')?.units).toHaveLength(1);
  });
});
