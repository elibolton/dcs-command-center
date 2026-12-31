import { expect, it, vi } from 'vitest';
import { altitude, displayDefaults, readDisplay, speed, unitName } from './display';

it('uses familiar names without dropping unknown types', () => {
  expect(unitName('FA-18C_hornet')).toEqual(unitName('FA_18C_hornet'));
  expect(unitName('Mod_A')).toBe('Mod A');
  expect(unitName()).toBe('Unknown');
});

it('converts both flight instruments together', () => {
  expect([altitude(1000,false),speed(100,false)]).toEqual(['3281 ft','194 kt']);
  expect([altitude(1000,true),speed(100,true)]).toEqual(['1000 m','360 km/h']);
});

it('bounds stored display settings and recovers from damaged preferences', () => {
  const getItem = vi.fn().mockReturnValueOnce('{').mockReturnValueOnce('{"iconScale":-1,"density":2,"metric":true}');
  vi.stubGlobal('localStorage', {getItem});
  try {
    expect(readDisplay()).toEqual(displayDefaults);
    expect(readDisplay()).toEqual({...displayDefaults, density:2, metric:true});
  } finally { vi.unstubAllGlobals(); }
});
