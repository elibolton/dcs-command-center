import { describe, expect, it } from 'vitest';
import { hasFramesAt, mergeFrames, ReplayFrame, trailsAt, worldAt } from './replay';

const info = {
  jet: { name: 'Viper 1-1', type: 'F-16C_50', coalition: 'blue' as const, cat: 'plane' as const, player: 'Mav' },
  tank: { name: 'T-72', type: 'T-72B', coalition: 'red' as const, cat: 'ground' as const },
};
const frames: ReplayFrame[] = [
  { t: 0, ground: true, units: [['jet', 42, 42, 5000, 350, 200], ['tank', 43, 43, 100, 0, 0]], weapons: [] },
  { t: 2000, ground: false, units: [['jet', 42.02, 42, 6000, 10, 220]], weapons: [['w1', 'AIM-120C', 'blue', 42.1, 42, 7000, 0, 900, 'tank']] },
  { t: 4000, ground: false, units: [['jet', 42.04, 42, 7000, 10, 220]], weapons: [['w1', 'AIM-120C', 'blue', 42.2, 42, 6000, 0, 900, 'tank']] },
];

describe('worldAt', () => {
  it('interpolates aircraft and weapons and keeps ground units from the last ground frame', () => {
    const w = worldAt(frames, info, 3000, 99);
    const jet = w.units.get('jet')!;
    expect(jet.lat).toBeCloseTo(42.03, 6);
    expect(jet.alt).toBeCloseTo(6500, 6);
    expect(jet).toMatchObject({ name: 'Viper 1-1', player: 'Mav', updatedAt: 99 });
    expect(w.units.get('tank')).toMatchObject({ lat: 43, coalition: 'red' });
    expect(w.weapons[0]).toMatchObject({ id: 'w1', tgt: 'tank' });
    expect(w.weapons[0].lat).toBeCloseTo(42.15, 6);
  });

  it('turns the short way across north', () => {
    const w = worldAt(frames, info, 1000, 0);
    expect(w.units.get('jet')!.hdg).toBeCloseTo(0, 6); // 350 -> 10 through 0
  });

  it('drops aircraft once their frames stop', () => {
    expect(worldAt(frames, info, 20_000, 0).units.has('jet')).toBe(false);
    expect(worldAt(frames, info, 20_000, 0).units.has('tank')).toBe(true);
  });

  it('is empty before the first frame', () => {
    expect(worldAt(frames, info, -1, 0).units.size).toBe(0);
  });
});

describe('trailsAt', () => {
  it('builds trails from the frames before t', () => {
    const tr = trailsAt(frames, 4000, 60_000);
    expect(tr.get('jet')).toEqual([[42, 42, 5000], [42, 42.02, 6000], [42, 42.04, 7000]]);
    expect(tr.has('tank')).toBe(false);
  });
});

describe('frames', () => {
  it('merges and sorts', () => {
    const m = mergeFrames([frames[2]], [frames[0], frames[1], frames[2]]);
    expect(m.map((f) => f.t)).toEqual([0, 2000, 4000]);
  });
  it('knows when the frames around a time are loaded', () => {
    expect(hasFramesAt(frames, 3000)).toBe(true);
    expect(hasFramesAt(frames, 60_000)).toBe(false);
    expect(hasFramesAt(frames, -5)).toBe(false);
  });
});

it('uses only the playhead after pausing, reversing and changing speed', () => {
  const at = (t: number) => worldAt(frames, info, t, t);
  const paused = at(3000);
  for (const t of [3100, 3200, 3600, 4000, 1000, 0]) at(t);
  expect(at(3000)).toEqual(paused);
  expect(paused.weapons[0].updatedAt).toBe(3000);
});