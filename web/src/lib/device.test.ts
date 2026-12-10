import { describe, expect, it } from 'vitest';
import { nearestToPoint } from './device';

const pt = (id: string, x: number, y: number) => ({ id, geometry: { type: 'Point', coordinates: [x, y] } });

describe('nearestToPoint', () => {
  it('picks the symbol drawn closest to the tap', () => {
    const project = ([x, y]: [number, number]) => ({ x, y });
    const hit = nearestToPoint([pt('far', 20, 0), pt('near', 3, 4), pt('mid', 10, 0)], { x: 0, y: 0 }, project);
    expect(hit?.id).toBe('near');
  });
  it('still returns something for non-point features, and nothing for none', () => {
    const line = { id: 'line', geometry: { type: 'LineString', coordinates: [] } };
    expect(nearestToPoint([line], { x: 0, y: 0 }, () => ({ x: 0, y: 0 }))?.id).toBe('line');
    expect(nearestToPoint([], { x: 0, y: 0 }, () => ({ x: 0, y: 0 }))).toBeUndefined();
  });
});
