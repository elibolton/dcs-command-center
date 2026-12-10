import { describe, expect, it } from 'vitest';
import type { AirbaseState, FootholdZone, LayerFilters, UnitState } from '../types';
import { bullseyeCall, listAirbases, listUnits, listZones } from './mapList';

const unit = (id: string, over: Partial<UnitState> = {}): UnitState => ({
  id, name: id, group: 'G', type: 'T-72B', player: '', coalition: 'red', cat: 'ground',
  lat: 42, lon: 42, alt: 0, hdg: 0, spd: 0, vs: 0, fuel: -1, life: 1, radar: false, updatedAt: 0, ...over,
});
const ALL = { blue: true, red: true, neutral: true, plane: true, heli: true, ground: true, ship: true } as LayerFilters;

describe('listUnits', () => {
  const units = [
    unit('tank'),
    unit('awacs', { cat: 'plane', coalition: 'blue', type: 'E-3A', alt: 9144, spd: 200 }),
    unit('viper', { cat: 'plane', coalition: 'blue', type: 'F-16C_50', player: 'Maverick' }),
  ];

  it('puts players first, then aircraft, and reads out altitude, speed and bullseye', () => {
    const rows = listUnits(units, ALL, '', { lat: 42, lon: 41 });
    expect(rows.map((r) => r.id)).toEqual(['viper', 'awacs', 'tank']);
    expect(rows[0].label).toBe('Maverick');
    expect(rows[1].detail).toMatch(/^E-3A, 30000 ft, 389 kt, bullseye 090\/\d+$/);
    expect(rows[2].detail).not.toMatch(/ft/);
  });

  it('follows the map filters and the search text', () => {
    expect(listUnits(units, { ...ALL, red: false }).map((r) => r.id)).toEqual(['viper', 'awacs']);
    expect(listUnits(units, { ...ALL, plane: false }).map((r) => r.id)).toEqual(['tank']);
    expect(listUnits(units, ALL, 'e-3').map((r) => r.id)).toEqual(['awacs']);
  });
});

describe('zones and airbases', () => {
  it('lists frontline zones first with owner and level', () => {
    const z = (name: string, isFrontline: boolean) =>
      ({ name, isFrontline, side: 'red', level: 2, maxLevel: 3, lat: 0, lon: 0, defenders: { total: 4 } }) as FootholdZone;
    const rows = listZones([z('Alpha', false), z('Bravo', true)]);
    expect(rows.map((r) => r.label)).toEqual(['Bravo', 'Alpha']);
    expect(rows[0].detail).toBe('red zone, level 2 of 3, frontline, 4 defenders');
  });

  it('names the kind of airbase', () => {
    const ab = { id: '1', name: 'Kutaisi', coalition: 'blue', cat: 'airdrome', lat: 42, lon: 42, alt: 0 } as AirbaseState;
    expect(listAirbases([ab])[0].detail).toBe('blue airfield');
    expect(bullseyeCall(42, 42)).toBe('');
  });
});
