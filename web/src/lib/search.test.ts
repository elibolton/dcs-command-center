import { describe, expect, it } from 'vitest';
import type { FootholdZone, UnitState } from '../types';
import { moveActive, searchMap } from './search';

const unit = (id: string, over: Partial<UnitState> = {}): UnitState => ({
  id, name: id, group: 'G', type: 'T-72B', player: '', coalition: 'red', cat: 'ground',
  lat: 0, lon: 0, alt: 0, hdg: 0, spd: 0, vs: 0, fuel: -1, life: 1, radar: false, updatedAt: 0, ...over,
});
const zone = (name: string) => ({ name, side: 'red', level: 1, maxLevel: 3 }) as FootholdZone;

describe('searchMap', () => {
  it('matches player, name, type and group, case-insensitively, zones first', () => {
    const units = [unit('a', { player: 'Maverick' }), unit('b', { type: 'SA-11 Buk' }), unit('c')];
    const r = searchMap('  MAV ', units, [zone('Maykop'), zone('Sochi')]);
    expect(r.map((x) => x.id)).toEqual(['a']);
    expect(searchMap('buk', units, []).map((x) => x.id)).toEqual(['b']);
    expect(searchMap('soc', units, [zone('Sochi')])[0]).toMatchObject({ kind: 'zone', id: 'zone:Sochi' });
  });

  it('caps zones at 4 and results at 10, and ignores blank queries', () => {
    const zones = Array.from({ length: 6 }, (_, i) => zone(`Zone ${i}`));
    const units = Array.from({ length: 20 }, (_, i) => unit(`u${i}`, { group: 'Zone group' }));
    const r = searchMap('zone', units, zones);
    expect(r.filter((x) => x.kind === 'zone')).toHaveLength(4);
    expect(r).toHaveLength(10);
    expect(searchMap('   ', units, zones)).toEqual([]);
  });
});

describe('moveActive', () => {
  it('wraps in both directions', () => {
    expect(moveActive('ArrowDown', 2, 3)).toBe(0);
    expect(moveActive('ArrowUp', 0, 3)).toBe(2);
    expect(moveActive('ArrowDown', 0, 0)).toBe(0);
  });
});

it('keeps exact zone matches ahead of the four-result cutoff', () => {
  const names = ['East 1', 'East 2', 'East 3', 'East 4', 'East'];
  expect(searchMap('east', [], names.map(zone))[0].id).toBe('zone:East');
});