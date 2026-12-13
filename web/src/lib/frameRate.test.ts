import { describe, expect, it } from 'vitest';
import { drawIntervalMs } from './frameRate';

const desktop = { softwareGl: false, touch: false };

describe('drawIntervalMs', () => {
  it('stops redrawing when nothing moves', () => {
    expect(drawIntervalMs({ pxPerSec: null, ...desktop })).toBeNull();
  });

  it('redraws once a second when movement is under a pixel a second (zoomed out)', () => {
    expect(drawIntervalMs({ pxPerSec: 0.25, ...desktop })).toBe(1000);
    expect(drawIntervalMs({ pxPerSec: 0, ...desktop })).toBe(1000);
  });

  it('redraws about as often as the fastest unit crosses a pixel', () => {
    expect(drawIntervalMs({ pxPerSec: 7.5, ...desktop })).toBe(100);
  });

  it('holds battery saver at twice a second however fast things move', () => {
    expect(drawIntervalMs({ pxPerSec: 500, softwareGl: false, touch: true, batterySaver: true })).toBe(500);
    expect(drawIntervalMs({ pxPerSec: 0.25, softwareGl: false, touch: true, batterySaver: true })).toBe(1000);
    expect(drawIntervalMs({ pxPerSec: null, softwareGl: false, touch: true, batterySaver: true })).toBeNull();
  });

  it('caps the rate for fast movement: ~30 fps desktop, 20 on touch, 4 without a GPU', () => {
    expect(drawIntervalMs({ pxPerSec: 500, ...desktop })).toBe(33);
    expect(drawIntervalMs({ pxPerSec: 500, softwareGl: false, touch: true })).toBe(50);
    expect(drawIntervalMs({ pxPerSec: 500, softwareGl: true, touch: false })).toBe(250);
  });
});
