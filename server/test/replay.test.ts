import { describe, expect, it } from 'vitest';
import { REPLAY_RETENTION_MS, ReplayRecorder } from '../src/replay.js';
import { MissionEvent, UnitState, WeaponState } from '../src/types.js';

const unit = (id: string, cat: UnitState['cat'], lat: number, coalition: UnitState['coalition'] = 'blue'): UnitState => ({
  id, name: `Unit ${id}`, group: '', type: cat === 'plane' ? 'F-16C_50' : 'T-72B', player: '', coalition, cat,
  lat, lon: 42, alt: 5000, hdg: 90, spd: 200, vs: 0, fuel: 1, life: 1, radar: false, updatedAt: 0,
});
const weapon = (id: string, tgt?: string): WeaponState => ({
  id, type: 'AIM-120C', coalition: 'blue', launcher: 'Viper', lat: 42, lon: 42.1, alt: 6000, hdg: 0, spd: 900, tgt, updatedAt: 0,
});
const ev = (id: number): MissionEvent => ({ id, t: id, kind: 'shot', actor: 'Viper', actorType: '', actorCoalition: 'blue', target: '', targetType: '', targetCoalition: 'neutral', weapon: 'AIM-120C', lat: 43, lon: 43 } as MissionEvent);

describe('ReplayRecorder', () => {
  it('records aircraft every 2 s and ground units every 30 s', () => {
    const rec = new ReplayRecorder();
    const units = [unit('jet', 'plane', 42), unit('tank', 'ground', 42.5)];
    for (let t = 0; t <= 40_000; t += 500) rec.record('s', { missionName: 'm', units, weapons: [], newEvents: [] }, 1_000_000 + t);
    const { frames, info } = rec.frames('s', 1_000_000, 1_040_000, true);
    expect(frames).toHaveLength(21);
    expect(frames.filter((f) => f.ground).map((f) => f.t)).toEqual([1_000_000, 1_030_000]);
    expect(frames[1].units.map((u) => u[0])).toEqual(['jet']);
    expect(frames[0].units.map((u) => u[0]).sort()).toEqual(['jet', 'tank']);
    expect(info.jet).toMatchObject({ name: 'Unit jet', coalition: 'blue', cat: 'plane' });
  });

  it('starts a span with the last ground frame before it', () => {
    const rec = new ReplayRecorder();
    const units = [unit('jet', 'plane', 42), unit('tank', 'ground', 42.5)];
    for (let t = 0; t <= 20_000; t += 2_000) rec.record('s', { missionName: 'm', units, weapons: [], newEvents: [] }, t);
    const { frames } = rec.frames('s', 9_000, 13_000, true);
    expect(frames.map((f) => f.t)).toEqual([0, 10_000, 12_000]);
    expect(frames[0].ground).toBe(true);
  });

  it('gives the public only what the public map showed, admins everything', () => {
    const rec = new ReplayRecorder();
    const units = [unit('jet', 'plane', 42), unit('bandit', 'plane', 43, 'red')];
    rec.record('s', {
      missionName: 'm',
      units,
      weapons: [weapon('w1', 'bandit'), { ...weapon('w2'), coalition: 'red' }],
      newEvents: [ev(1)],
      publicUnit: (id) => id === 'jet',
      publicWeapon: (id) => id === 'w1',
      publicEvent: (e) => ({ ...e, lat: undefined, lon: undefined }) as MissionEvent,
    }, 0);
    const pub = rec.frames('s', 0, 1, false);
    expect(pub.frames[0].units.map((u) => u[0])).toEqual(['jet']);
    expect(pub.frames[0].weapons.map((w) => w[0])).toEqual(['w1']);
    expect(JSON.stringify(pub)).not.toContain('bandit');
    expect(rec.trackBytes('s')).toBeGreaterThan(0);
    expect(pub.frames[0].hidden).toBeUndefined();
    expect(Object.keys(pub.info)).toEqual(['jet']);
    const adm = rec.frames('s', 0, 1, true);
    expect(adm.frames[0].weapons[0][8]).toBe('bandit');
    expect(adm.frames[0].units).toHaveLength(2);
    expect(rec.index('s', false).events[0].event.lat).toBeUndefined();
    expect(rec.index('s', true).events[0].event.lat).toBe(43);
  });

  it('keeps an hour, and starts over on a new mission', () => {
    const rec = new ReplayRecorder();
    const units = [unit('jet', 'plane', 42)];
    rec.record('s', { missionName: 'm', units, weapons: [], newEvents: [ev(1)] }, 0);
    rec.record('s', { missionName: 'm', units, weapons: [], newEvents: [] }, REPLAY_RETENTION_MS + 5_000);
    expect(rec.index('s', true)).toMatchObject({ start: REPLAY_RETENTION_MS + 5_000, events: [] });
    rec.record('s', { missionName: 'm2', units, weapons: [], newEvents: [] }, REPLAY_RETENTION_MS + 10_000);
    expect(rec.index('s', true)).toMatchObject({ missionName: 'm2', start: REPLAY_RETENTION_MS + 10_000 });
  });
});

it('keeps historical pilot versions and isolates same-name mission reloads', () => {
  const rec = new ReplayRecorder();
  const sample = (t: number, player: string, missionSession = 1) => rec.record('s', {
    missionName: 'training', missionSession, units: [{ ...unit('jet', 'plane', 42), player }], weapons: [], newEvents: [],
  }, t);
  sample(0, 'Old');
  sample(2000, 'New');
  const chunk = rec.frames('s', 0, 2000, false);
  expect(chunk.frames.map(f => chunk.info[f.units[0][6] ?? 'jet'].player)).toEqual(['Old', 'New']);
  sample(4000, 'Other', 2);
  expect(rec.index('s', false).start).toBe(4000);
});