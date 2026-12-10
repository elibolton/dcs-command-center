import { describe, expect, it } from 'vitest';
import { buildTargeting, segmentsToLines, TargetingInput } from './targeting';

const units: TargetingInput['units'] = new Map([
  ['viper', { lon: 42, lat: 42, altM: 6000, coalition: 'blue' as const }],
  ['bandit', { lon: 42.3, lat: 42.2, altM: 8000, coalition: 'red' as const }],
  ['sa11', { lon: 42.5, lat: 41.9, altM: 300, coalition: 'red' as const }],
]);

describe('buildTargeting', () => {
  it('draws radar locks between drawn units only', () => {
    const { segments } = buildTargeting({
      units,
      locks: [
        { id: 'viper', tgt: 'bandit' },
        { id: 'sa11', tgt: 'viper' },
        { id: 'viper', tgt: 'not-drawn' }, // e.g. hidden by fog of war or a filter
      ],
      weapons: [],
    });
    expect(segments.map((s) => [s.kind, s.coalition])).toEqual([
      ['lock', 'blue'],
      ['lock', 'red'],
    ]);
    expect(segments[0].points[1]).toEqual([42.3, 42.2, 8000]);
  });

  it('draws a missile guiding on its target', () => {
    const { segments, impacts } = buildTargeting({
      units,
      locks: [],
      weapons: [{ id: 'w1', type: 'AIM-120C', lon: 42.1, lat: 42.05, altM: 7000, spd: 900, coalition: 'blue', tgt: 'bandit' }],
    });
    expect(segments).toEqual([{ kind: 'guide', coalition: 'blue', points: [[42.1, 42.05, 7000], [42.3, 42.2, 8000]] }]);
    expect(impacts).toHaveLength(0);
  });

  it('marks a dumb bomb impact point with its time to impact', () => {
    const { segments, impacts } = buildTargeting({
      units,
      locks: [],
      // ~1 nm short of the impact point at 200 m/s: about 9 s
      weapons: [{ id: 'b1', type: 'Mk-82', lon: 42.5, lat: 41.9 - 1852 / 110_574, altM: 2000, spd: 200, coalition: 'blue', impact: { lat: 41.9, lon: 42.5 } }],
    });
    expect(segments).toEqual([{ kind: 'impact', coalition: 'blue', points: [[42.5, 41.9 - 1852 / 110_574, 2000], [42.5, 41.9, null]] }]);
    expect(impacts[0].geometry.coordinates).toEqual([42.5, 41.9]);
    expect(impacts[0].properties!.label).toBe('Mk-82 · 9s');
  });

  it('a guided bomb shows its target line, not a separate impact line, but still marks the impact', () => {
    const { segments, impacts } = buildTargeting({
      units,
      locks: [],
      weapons: [{ id: 'g1', type: 'GBU-12', lon: 42.45, lat: 41.85, altM: 3000, spd: 220, coalition: 'blue', tgt: 'sa11', impact: { lat: 41.9, lon: 42.5 } }],
    });
    expect(segments.map((s) => s.kind)).toEqual(['guide']);
    expect(impacts).toHaveLength(1);
  });

  it('turns segments into flat 2D lines', () => {
    const lines = segmentsToLines([{ kind: 'lock', coalition: 'red', points: [[1, 2, 300], [3, 4, 5000]] }]);
    expect(lines[0].geometry.coordinates).toEqual([[1, 2], [3, 4]]);
    expect(lines[0].properties).toEqual({ kind: 'lock', coalition: 'red' });
  });

  it('follows the predicted fall path, dropping the part the bomb has already passed', () => {
    const { segments, impacts } = buildTargeting({
      units,
      locks: [],
      weapons: [{
        id: 'b2', type: 'Mk-82', lon: 42.0, lat: 42.0, altM: 3000, spd: 220, coalition: 'blue', itt: 17.6, cluster: true,
        impact: { lat: 42.03, lon: 42.0 },
        ipath: [[42.0, 42.005, 3100], [42.0, 42.015, 2200], [42.0, 42.025, 900]],
      }],
    });
    expect(segments[0].points).toEqual([[42.0, 42.0, 3000], [42.0, 42.015, 2200], [42.0, 42.025, 900], [42.0, 42.03, null]]);
    expect(impacts[0].properties!.label).toBe('Mk-82 (cluster) · 18s');
  });

  it('draws laser beams and spots, and a laser-guided bomb riding the spot', () => {
    const { segments, spots } = buildTargeting({
      units,
      locks: [],
      lasers: [{ id: 'L1', code: '1688', ir: false, coalition: 'blue', src: 'Reaper 1-1', lon: 42.5, lat: 41.9, altM: 300, srcPos: [42.45, 41.85, 4500] }],
      weapons: [{ id: 'g2', type: 'GBU-12', lon: 42.4, lat: 41.8, altM: 4000, spd: 200, coalition: 'blue', laser: 'L1', impact: { lat: 41.9, lon: 42.5 }, itt: 30 }],
    });
    expect(segments.map((s) => s.kind)).toEqual(['laser', 'guide']);
    expect(segments[1].points[1]).toEqual([42.5, 41.9, 300]);
    expect(spots[0].properties!.label).toBe('LASER 1688 · Reaper 1-1');
  });
});
