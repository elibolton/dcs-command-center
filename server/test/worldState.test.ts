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

  it('keeps radar locks, weapon targets and predicted impacts from newer hooks, and drops bad values', () => {
    const state = new WorldStateManager();
    state.ingestPacket({ v: 1, serverId: 's', serverName: 'S', theatre: 'Caucasus', missionName: 'm', missionTime: 1, startTime: 0, type: 'meta', seq: 1, players: [] });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'units', scope: 'air', seq: 2,
      items: [{ id: '10', name: 'Viper', group: '', type: 'F-16C_50', player: '', coalition: 'blue', cat: 'plane', lat: 42, lon: 42, alt: 5000, hdg: 0, spd: 200, vs: 0, fuel: 1, life: 1, radar: true, tgt: '20' }],
    });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'weapons', seq: 3,
      items: [
        { id: 'w1', type: 'AIM-120C', coalition: 'blue', launcher: 'Viper', lat: 42, lon: 42, alt: 5000, hdg: 0, spd: 900, cat: 1, vs: 12, tgt: '20', tgtName: 'Bandit' },
        { id: 'w2', type: 'Mk-82', coalition: 'blue', launcher: 'Viper', lat: 42, lon: 42, alt: 3000, hdg: 0, spd: 200, cat: 3, vs: -40, ilat: 42.05, ilon: 42.02 },
        { id: 'w3', type: 'Mk-82', coalition: 'blue', launcher: 'Viper', lat: 42, lon: 42, alt: 3000, hdg: 0, spd: 200, cat: 'x', ilat: 'nope', ilon: 500 },
      ],
    });
    const snap = state.getSnapshot('s')!;
    expect(snap.units[0].tgt).toBe('20');
    const byId = Object.fromEntries(snap.weapons.map((w) => [w.id, w]));
    expect(byId.w1).toMatchObject({ cat: 1, vs: 12, tgt: '20', tgtName: 'Bandit' });
    expect(byId.w1.impact).toBeUndefined();
    expect(byId.w2.impact).toEqual({ lat: 42.05, lon: 42.02 });
    expect(byId.w3.cat).toBeUndefined();
    expect(byId.w3.impact).toBeUndefined();
  });

  it('keeps laser spots and the fall prediction, and clears them on a mission reset', () => {
    const state = new WorldStateManager();
    state.ingestPacket({ v: 1, serverId: 's', serverName: 'S', theatre: 'Caucasus', missionName: 'm', missionTime: 1, startTime: 0, type: 'meta', seq: 1, players: [] });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'lasers', seq: 2,
      items: [
        { id: 'L1', code: '1688', ir: false, coalition: 'blue', src: 'Reaper 1-1', srcType: 'MQ-9 Reaper', lat: 42.1, lon: 42.2, alt: 150, slat: 42.05, slon: 42.15, salt: 4500 },
        { id: 'bad', lat: 'x', lon: 42 },
      ],
    });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'weapons', seq: 3,
      items: [
        { id: 'g1', type: 'GBU_12', coalition: 'blue', launcher: 'Hog', lat: 42, lon: 42, alt: 4000, hdg: 0, spd: 200, cat: 3, guid: 'laser', laser: 'L1', lcode: '1688', ilat: 42.1, ilon: 42.2, itt: 31.5 },
        { id: 'm1', type: 'Mk_82', coalition: 'blue', launcher: 'Hog', lat: 42, lon: 42, alt: 4000, hdg: 0, spd: 200, cat: 3, clu: 1, guid: 'bogus', ilat: 42.05, ilon: 42.0, itt: 20, ipath: [[42, 42.02, 3000], [42, 42.04, 'x'], [42, 42.05, 200]] },
      ],
    });
    const snap = state.getSnapshot('s')!;
    expect(snap.lasers).toEqual([
      expect.objectContaining({ id: 'L1', code: '1688', coalition: 'blue', src: 'Reaper 1-1', srcLat: 42.05, srcAlt: 4500 }),
    ]);
    const byId = Object.fromEntries(snap.weapons.map((w) => [w.id, w]));
    expect(byId.g1).toMatchObject({ guid: 'laser', laser: 'L1', laserCode: '1688', itt: 31.5 });
    expect(byId.m1.guid).toBeUndefined();
    expect(byId.m1.cluster).toBe(true);
    expect(byId.m1.ipath).toEqual([[42, 42.02, 3000], [42, 42.05, 200]]);
    expect(state.flushDelta('s')?.lasers).toHaveLength(1);

    state.ingestPacket({ v: 1, serverId: 's', type: 'mission_reset', seq: 4 });
    expect(state.getSnapshot('s')!.lasers).toEqual([]);
  });

  it('keeps drawings, the wind grid and detections, and sends each when it changes', () => {
    const state = new WorldStateManager();
    state.ingestPacket({ v: 1, serverId: 's', serverName: 'S', theatre: 'Caucasus', missionName: 'm', missionTime: 1, startTime: 0, type: 'meta', seq: 1, players: [] });
    state.flushDelta('s');
    state.ingestPacket({
      v: 1, serverId: 's', type: 'drawings', seq: 2,
      items: [
        { id: 'd1', layer: 'Blue', kind: 'line', pts: [[42, 42], [42.1, 'x'], [42.2, 42.2]], closed: false, color: '0x0000ffff', fill: '', width: 4, style: 'dash', text: 'FLOT', size: 12 },
        { id: 'bad', layer: 'Blue', kind: 'sphere', pts: [[42, 42]] },
      ],
    });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'weather_grid', seq: 3,
      items: [{ levelsFt: [0, 10000], grid: [[42, 42, 0, 250, 12], [42, 'x', 1, 0, 0]], fields: [{ name: 'Senaki', lat: 42, lon: 42, qnhHpa: 1013 }], cloudBaseFt: 4500, fog: true }],
    });
    state.ingestPacket({
      v: 1, serverId: 's', type: 'detections', seq: 4,
      items: [{ side: 'red', tgt: '10', m: 'rdr<x>', by: 'SA-10' }, { side: 'neutral', tgt: '11', m: 'r' }],
    });
    const delta = state.flushDelta('s')!;
    expect(delta.drawings).toEqual([expect.objectContaining({ id: 'd1', kind: 'line', pts: [[42, 42], [42.2, 42.2]], style: 'dash' })]);
    expect(delta.weatherGrid).toMatchObject({ grid: [[42, 42, 0, 250, 12]], fields: [expect.objectContaining({ name: 'Senaki', qnhHpa: 1013 })], fog: true });
    expect(delta.detections).toEqual([{ side: 'red', tgt: '10', m: 'rd', by: 'SA-10' }]);
    // Nothing changed since: not sent again
    const next = state.flushDelta('s');
    expect(next?.drawings).toBeUndefined();
    expect(next?.weatherGrid).toBeUndefined();
    expect(state.getSnapshot('s')!.drawings).toHaveLength(1);
  });
});

describe('unit updates and batches', () => {
  const tank = (over: Record<string, unknown> = {}) => ({
    id: 'g1', name: 'T-72', group: 'Armor', type: 'T-72B', coalition: 'red', cat: 'ground', lat: 43, lon: 41, alt: 100, hdg: 0, spd: 0, life: 1, ...over,
  });
  const ground = (state: WorldStateManager, seq: number, items: unknown[]) =>
    state.ingestPacket({ v: 1, serverId: 's', type: 'units', scope: 'ground', seq, items });

  it('only re-sends ground units that changed', () => {
    const state = new WorldStateManager();
    ground(state, 1, [tank()]);
    expect(state.flushDelta('s')?.unitsUpserted).toHaveLength(1);
    ground(state, 2, [tank()]);
    expect(state.flushDelta('s')?.unitsUpserted ?? []).toHaveLength(0);
    ground(state, 3, [tank({ life: 0.5 })]);
    expect(state.flushDelta('s')?.unitsUpserted).toHaveLength(1);
  });

  it('ignores nonsense batch numbers and late parts of an older batch', () => {
    const state = new WorldStateManager();
    const part = (batchId: number, batchIndex: number, batchTotal: number, id: string) =>
      state.ingestPacket({ v: 1, serverId: 's', type: 'units', scope: 'ground', seq: batchId, batchId, batchIndex, batchTotal, items: [tank({ id })] });
    part(5, 7, 2, 'bad'); // index beyond total
    part(6, 1, 1e9, 'huge'); // absurd total
    part(10, 1, 2, 'a');
    part(9, 2, 2, 'late'); // older batch: must not reset the one being built
    part(10, 2, 2, 'b');
    const ids = (state.getSnapshot('s')?.units ?? []).map((u) => u.id).sort();
    expect(ids).toEqual(['a', 'b']);
  });

  it('refuses unbounded numbers of made-up servers', () => {
    const state = new WorldStateManager();
    for (let i = 0; i < 100; i++) state.ingestPacket({ v: 1, serverId: `fake-${i}`, type: 'meta', seq: 1 });
    state.ingestPacket({ v: 1, serverId: 'x'.repeat(200), type: 'meta', seq: 1 });
    expect(state.getAllSummaries().length).toBeLessThanOrEqual(32);
  });
});
