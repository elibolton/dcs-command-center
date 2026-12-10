import { describe, expect, it } from 'vitest';
import { buildAltitudeFeatures, metersPerPixel, squareRing, TERRAIN_EXAGGERATION } from './view3d';

describe('3D view geometry', () => {
  it('metres per pixel halves with each zoom level', () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(78271.5, 0);
    expect(metersPerPixel(42, 10) / metersPerPixel(42, 11)).toBeCloseTo(2, 9);
  });

  it('builds a closed square of the requested size', () => {
    const ring = squareRing(42, 42, 1000);
    expect(ring[0]).toEqual(ring[4]);
    const widthM = (ring[1][0] - ring[0][0]) * 111_320 * Math.cos((42 * Math.PI) / 180);
    expect(widthM).toBeCloseTo(1000, 0);
  });

  it('runs the stalk from the ground up to the exaggerated altitude', () => {
    const ground = 1000 * TERRAIN_EXAGGERATION; // 1,000 m terrain, as MapLibre reports it (exaggerated)
    const [stalk] = buildAltitudeFeatures(
      [{ id: 'a', lon: 42, lat: 42, altM: 4000, coalition: 'blue', kind: 'air' }],
      50,
      () => ground
    );
    expect(stalk.properties!.base).toBe(0);
    expect(stalk.properties!.height).toBeCloseTo(4000 * TERRAIN_EXAGGERATION - ground, 6); // 3,000 m AGL, exaggerated
    expect(stalk.properties!.color).toBe('#38bdf8');
  });

  it('keeps a stalk for aircraft at or below the sampled ground', () => {
    const [stalk] = buildAltitudeFeatures(
      [{ id: 'h', lon: 42, lat: 42, altM: 100, coalition: 'red', kind: 'air' }],
      10,
      () => 5000
    );
    expect(stalk.properties!.height).toBeGreaterThan(0);
  });

  it('draws weapons yellow and highlights the selected aircraft', () => {
    const f = buildAltitudeFeatures(
      [
        { id: 'w', lon: 42, lat: 42, altM: 3000, coalition: 'red', kind: 'weapon' },
        { id: 's', lon: 42, lat: 42, altM: 3000, coalition: 'blue', kind: 'air', selected: true },
      ],
      10,
      () => 0
    );
    expect(f).toHaveLength(2);
    expect(f[0].properties!.color).toBe('#facc15');
    expect(f[1].properties!.color).toBe('#fde047');
  });
});
