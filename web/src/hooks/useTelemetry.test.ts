import { describe, expect, it } from 'vitest';
import type { TrailPoint, UnitState } from '../types';
import { applyUnitDelta, isAtRest } from './useTelemetry';

const unit = (over: Partial<UnitState>): UnitState => ({
  id: 'u', name: 'u', group: '', type: 'F-16C_50', player: '', coalition: 'blue', cat: 'plane',
  lat: 0, lon: 0, alt: 0, hdg: 0, spd: 200, vs: 0, fuel: 1, life: 1, radar: false, updatedAt: 1000, ...over,
});

describe('applyUnitDelta', () => {
  it('upserts with the clock offset, removes units with their trails, and caps trails', () => {
    const units = new Map<string, UnitState>([['gone', unit({ id: 'gone' })]]);
    const trails = new Map<string, TrailPoint[]>([['gone', [[1, 1]]]]);
    applyUnitDelta(units, trails, {
      unitsUpserted: [unit({ id: 'jet', updatedAt: 1000 })],
      unitsRemoved: ['gone'],
      trailAppends: { jet: [1, 2] },
    }, 250, 2);
    expect(units.get('jet')?.updatedAt).toBe(1250);
    expect(units.has('gone')).toBe(false);
    expect(trails.has('gone')).toBe(false);
    applyUnitDelta(units, trails, { unitsUpserted: [], unitsRemoved: [], trailAppends: { jet: [1, 3] } }, 0, 2);
    applyUnitDelta(units, trails, { unitsUpserted: [], unitsRemoved: [], trailAppends: { jet: [1, 4] } }, 0, 2);
    expect(trails.get('jet')).toEqual([[1, 3], [1, 4]]);
  });

  it('reports changes to units at rest only (the map rebuilds its static layer on those)', () => {
    const units = new Map<string, UnitState>();
    const trails = new Map<string, TrailPoint[]>();
    expect(applyUnitDelta(units, trails, { unitsUpserted: [unit({ id: 'jet' })], unitsRemoved: [], trailAppends: {} }, 0)).toBe(false);
    const tank = unit({ id: 'tank', cat: 'ground', spd: 0 });
    expect(applyUnitDelta(units, trails, { unitsUpserted: [tank], unitsRemoved: [], trailAppends: {} }, 0)).toBe(true);
    // A tank that starts driving leaves the static layer: that's a change too
    expect(applyUnitDelta(units, trails, { unitsUpserted: [{ ...tank, spd: 10 }], unitsRemoved: [], trailAppends: {} }, 0)).toBe(true);
    expect(applyUnitDelta(units, trails, { unitsUpserted: [], unitsRemoved: ['jet'], trailAppends: {} }, 0)).toBe(false);
  });
});

describe('isAtRest', () => {
  it('treats aircraft as moving, slow ground units and fog-stale units as at rest', () => {
    expect(isAtRest(unit({ spd: 0 }))).toBe(false);
    expect(isAtRest(unit({ cat: 'ship', spd: 1 }))).toBe(true);
    expect(isAtRest(unit({ cat: 'ground', spd: 5 }))).toBe(false);
    expect(isAtRest(unit({ spd: 300, fogStale: true }))).toBe(true);
  });
});
